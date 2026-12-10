//! RAII raw-mode and alternate-screen guard for the attaching host TTY.

use std::io::{self, Write};

/// Terminal grid dimensions in cells.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TtySize {
    pub cols: u16,
    pub rows: u16,
}

#[cfg(unix)]
mod unix {
    use super::*;
    use std::os::unix::io::RawFd;

    pub fn is_tty(fd: RawFd) -> bool {
        unsafe { libc::isatty(fd) == 1 }
    }

    pub fn query_size(fd: RawFd) -> TtySize {
        let mut ws: libc::winsize = unsafe { std::mem::zeroed() };
        let ok = unsafe { libc::ioctl(fd, libc::TIOCGWINSZ, &mut ws) == 0 };
        if ok && ws.ws_col > 0 && ws.ws_row > 0 {
            TtySize {
                cols: ws.ws_col,
                rows: ws.ws_row,
            }
        } else {
            TtySize { cols: 80, rows: 24 }
        }
    }

    /// Restores the original `termios` and terminal modes on drop, even on
    /// early error returns.
    pub struct TtyGuard {
        stdin_fd: RawFd,
        original: libc::termios,
        entered_alt: bool,
    }

    impl TtyGuard {
        pub fn enter() -> Result<Self, String> {
            let stdin_fd = libc::STDIN_FILENO;
            let stdout_fd = libc::STDOUT_FILENO;
            if !is_tty(stdin_fd) || !is_tty(stdout_fd) {
                return Err("termleveld attach requires an interactive TTY".into());
            }

            let mut original: libc::termios = unsafe { std::mem::zeroed() };
            if unsafe { libc::tcgetattr(stdin_fd, &mut original) } != 0 {
                return Err(format!(
                    "failed to read terminal attributes: {}",
                    io::Error::last_os_error()
                ));
            }

            let mut raw = original;
            unsafe { libc::cfmakeraw(&mut raw) };
            // Keep VMIN=1, VTIME=0 so reads return as soon as any byte arrives.
            raw.c_cc[libc::VMIN] = 1;
            raw.c_cc[libc::VTIME] = 0;

            if unsafe { libc::tcsetattr(stdin_fd, libc::TCSANOW, &raw) } != 0 {
                return Err(format!(
                    "failed to enter raw terminal mode: {}",
                    io::Error::last_os_error()
                ));
            }

            let mut guard = Self {
                stdin_fd,
                original,
                entered_alt: false,
            };

            let mut out = io::stdout().lock();
            // Enter alternate screen, clear it, home cursor, hide cursor until first frame.
            out.write_all(b"\x1b[?1049h\x1b[2J\x1b[H\x1b[?25l")
                .and_then(|_| out.flush())
                .map_err(|e| format!("failed to initialize terminal screen: {e}"))?;
            guard.entered_alt = true;

            Ok(guard)
        }

        pub fn size(&self) -> TtySize {
            query_size(libc::STDOUT_FILENO)
        }
    }

    impl Drop for TtyGuard {
        fn drop(&mut self) {
            if self.entered_alt {
                let mut out = io::stdout().lock();
                // Reset SGR, close any active OSC 8 hyperlink, restore cursor shape/visibility,
                // leave alternate screen.
                let _ = out.write_all(b"\x1b]8;;\x1b\\\x1b[0m\x1b[0 q\x1b[?25h\x1b[?1049l");
                let _ = out.flush();
            }
            unsafe {
                let _ = libc::tcsetattr(self.stdin_fd, libc::TCSANOW, &self.original);
            }
        }
    }
    /// Interruptible blocking stdin reader using `poll(2)` + a self-pipe so
    /// shutting down `attach` never leaves a leaked `spawn_blocking` read
    /// thread holding the Tokio runtime open.
    pub struct StdinReader {
        wake_tx: RawFd,
        handle: Option<std::thread::JoinHandle<()>>,
    }

    impl StdinReader {
        pub fn spawn(tx: tokio::sync::mpsc::UnboundedSender<Vec<u8>>) -> Result<Self, String> {
            let mut fds = [0 as libc::c_int; 2];
            if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
                return Err(format!(
                    "failed to create stdin wake pipe: {}",
                    io::Error::last_os_error()
                ));
            }
            let wake_rx = fds[0];
            let wake_tx = fds[1];
            let handle = std::thread::Builder::new()
                .name("termleveld-attach-stdin".into())
                .spawn(move || {
                    let mut buf = [0u8; 4096];
                    loop {
                        let mut pollfds = [
                            libc::pollfd {
                                fd: libc::STDIN_FILENO,
                                events: libc::POLLIN,
                                revents: 0,
                            },
                            libc::pollfd {
                                fd: wake_rx,
                                events: libc::POLLIN,
                                revents: 0,
                            },
                        ];
                        let rc = unsafe { libc::poll(pollfds.as_mut_ptr(), 2, -1) };
                        if rc < 0 {
                            let err = io::Error::last_os_error();
                            if err.kind() == io::ErrorKind::Interrupted {
                                continue;
                            }
                            break;
                        }
                        if pollfds[1].revents != 0 {
                            break;
                        }
                        if pollfds[0].revents & (libc::POLLIN | libc::POLLHUP | libc::POLLERR) != 0
                        {
                            let n = unsafe {
                                libc::read(libc::STDIN_FILENO, buf.as_mut_ptr().cast(), buf.len())
                            };
                            if n <= 0 {
                                break;
                            }
                            if tx.send(buf[..n as usize].to_vec()).is_err() {
                                break;
                            }
                        }
                    }
                    unsafe {
                        libc::close(wake_rx);
                    }
                })
                .map_err(|e| format!("failed to spawn stdin reader: {e}"))?;
            Ok(Self {
                wake_tx,
                handle: Some(handle),
            })
        }
    }

    impl Drop for StdinReader {
        fn drop(&mut self) {
            unsafe {
                let byte: u8 = 1;
                let _ = libc::write(self.wake_tx, (&byte as *const u8).cast(), 1);
                libc::close(self.wake_tx);
            }
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
    }
}

#[cfg(not(unix))]
mod fallback {
    use super::*;

    pub struct TtyGuard;
    pub struct StdinReader;

    impl TtyGuard {
        pub fn enter() -> Result<Self, String> {
            Err("termleveld attach is currently supported on Unix terminals only".into())
        }

        pub fn size(&self) -> TtySize {
            TtySize { cols: 80, rows: 24 }
        }
    }

    impl StdinReader {
        pub fn spawn(_tx: tokio::sync::mpsc::UnboundedSender<Vec<u8>>) -> Result<Self, String> {
            Err("termleveld attach is currently supported on Unix terminals only".into())
        }
    }
}

#[cfg(unix)]
pub use unix::{StdinReader, TtyGuard, query_size};

#[cfg(not(unix))]
pub use fallback::{StdinReader, TtyGuard};
