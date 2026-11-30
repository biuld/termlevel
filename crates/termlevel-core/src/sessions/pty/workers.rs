use super::*;
#[cfg(unix)]
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};

const PTY_READ_BUFFER: usize = 32 * 1024;
const PTY_COALESCE_CAP: usize = 128 * 1024;

#[cfg(unix)]
pub(super) type PtyReader = std::fs::File;
#[cfg(not(unix))]
pub(super) type PtyReader = Box<dyn Read + Send>;

#[cfg(unix)]
pub(super) fn make_wake_pipe() -> Result<(OwnedFd, OwnedFd), String> {
    let mut fds = [0 as libc::c_int; 2];
    unsafe {
        if libc::pipe(fds.as_mut_ptr()) != 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let rx = OwnedFd::from_raw_fd(fds[0]);
        let tx = OwnedFd::from_raw_fd(fds[1]);
        for fd in [rx.as_raw_fd(), tx.as_raw_fd()] {
            let fl = libc::fcntl(fd, libc::F_GETFL);
            if fl >= 0 {
                let _ = libc::fcntl(fd, libc::F_SETFL, fl | libc::O_NONBLOCK);
            }
            let fd_flags = libc::fcntl(fd, libc::F_GETFD);
            if fd_flags >= 0 {
                let _ = libc::fcntl(fd, libc::F_SETFD, fd_flags | libc::FD_CLOEXEC);
            }
        }
        Ok((rx, tx))
    }
}

#[cfg(unix)]
pub(in crate::sessions) fn signal_wake(slot: &Mutex<Option<OwnedFd>>, close_end: bool) {
    let mut guard = slot.lock().unwrap();
    if close_end {
        guard.take();
    } else if let Some(fd) = guard.as_ref() {
        let byte: u8 = 1;
        unsafe {
            let _ = libc::write(fd.as_raw_fd(), (&byte as *const u8).cast(), 1);
        }
    }
}

#[cfg(unix)]
fn drain_wake(fd: RawFd) {
    let mut buf = [0u8; 64];
    loop {
        let n = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), buf.len()) };
        if n <= 0 {
            break;
        }
    }
}

pub(super) fn spawn_read_thread(
    session: Arc<Session>,
    mut reader: PtyReader,
    #[cfg(unix)] wake_rx: OwnedFd,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut buffer = vec![0u8; PTY_COALESCE_CAP];
        while !session.closed.load(Ordering::Acquire) {
            match reader.read(&mut buffer[..PTY_READ_BUFFER]) {
                Ok(0) => break,
                Ok(mut total) => {
                    let mut eof = false;
                    let mut fail_err: Option<std::io::Error> = None;
                    while total < PTY_COALESCE_CAP && !session.closed.load(Ordering::Acquire) {
                        let end = (total + PTY_READ_BUFFER).min(PTY_COALESCE_CAP);
                        match reader.read(&mut buffer[total..end]) {
                            Ok(0) => {
                                eof = true;
                                break;
                            }
                            Ok(count) => total += count,
                            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                            Err(e) if cfg!(unix) && e.raw_os_error() == Some(libc::EIO) => {
                                eof = true;
                                break;
                            }
                            Err(e) => {
                                fail_err = Some(e);
                                break;
                            }
                        }
                    }
                    session.output(&buffer[..total]);
                    if let Some(e) = fail_err {
                        session.fail(format!("Reading terminal: {e}"));
                        break;
                    }
                    if eof {
                        break;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    session.flush_output(false);
                    #[cfg(unix)]
                    {
                        let timeout_ms = session
                            .emulator
                            .lock()
                            .unwrap()
                            .sync_deadline()
                            .map_or(-1, |deadline| {
                                deadline
                                    .saturating_duration_since(Instant::now())
                                    .as_millis()
                                    .clamp(1, i32::MAX as u128)
                                    as libc::c_int
                            });
                        wait_for_output(&reader, &wake_rx, timeout_ms);
                    }
                    #[cfg(not(unix))]
                    thread::sleep(Duration::from_millis(4));
                }
                Err(e) if cfg!(unix) && e.raw_os_error() == Some(libc::EIO) => break,
                Err(e) => {
                    session.fail(format!("Reading terminal: {e}"));
                    break;
                }
            }
        }
        if !session.closed.load(Ordering::Acquire) {
            session.flush_output(true);
        }
    })
}

pub(super) fn spawn_write_thread(
    session: Arc<Session>,
    mut writer: Box<dyn Write + Send>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        while !session.closed.load(Ordering::Acquire) {
            let Some(batch) = session.input.next() else {
                break;
            };
            let mut remaining = batch.bytes.as_slice();
            while !remaining.is_empty() && !session.closed.load(Ordering::Acquire) {
                match writer.write(remaining) {
                    Ok(0) => {
                        session.fail("Terminal input closed".into());
                        return;
                    }
                    Ok(count) => remaining = &remaining[count..],
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(1));
                    }
                    Err(e) => {
                        session.fail(format!("Writing terminal: {e}"));
                        return;
                    }
                }
            }
            if remaining.is_empty() && session.input.delivered(&batch) {
                session.bump_revision();
            }
        }
    })
}

#[cfg(target_os = "macos")]
struct ExitWaiter {
    kq: Option<OwnedFd>,
    wake_rx: OwnedFd,
}

#[cfg(target_os = "macos")]
impl ExitWaiter {
    fn new(pid: Option<u32>, wake_rx: OwnedFd) -> Self {
        let kq = unsafe {
            let fd = libc::kqueue();
            if fd < 0 {
                None
            } else {
                let flags = libc::fcntl(fd, libc::F_GETFD);
                if flags >= 0 {
                    let _ = libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC);
                }
                Some(OwnedFd::from_raw_fd(fd))
            }
        };
        if let Some(kq_fd) = kq.as_ref() {
            let wake_ev = libc::kevent {
                ident: wake_rx.as_raw_fd() as usize,
                filter: libc::EVFILT_READ,
                flags: libc::EV_ADD,
                fflags: 0,
                data: 0,
                udata: std::ptr::null_mut(),
            };
            unsafe {
                let _ = libc::kevent(
                    kq_fd.as_raw_fd(),
                    &wake_ev,
                    1,
                    std::ptr::null_mut(),
                    0,
                    std::ptr::null(),
                );
            }
            if let Some(pid) = pid {
                let proc_ev = libc::kevent {
                    ident: pid as usize,
                    filter: libc::EVFILT_PROC,
                    flags: libc::EV_ADD | libc::EV_ONESHOT,
                    fflags: libc::NOTE_EXIT,
                    data: 0,
                    udata: std::ptr::null_mut(),
                };
                unsafe {
                    let _ = libc::kevent(
                        kq_fd.as_raw_fd(),
                        &proc_ev,
                        1,
                        std::ptr::null_mut(),
                        0,
                        std::ptr::null(),
                    );
                }
            }
        }
        Self { kq, wake_rx }
    }

    fn wait(&self, timeout: Option<Duration>) {
        if let Some(kq_fd) = self.kq.as_ref() {
            let ts = timeout.map(|d| libc::timespec {
                tv_sec: d.as_secs() as libc::time_t,
                tv_nsec: d.subsec_nanos() as libc::c_long,
            });
            let ts_ptr = ts.as_ref().map_or(std::ptr::null(), |t| t as *const _);
            let mut out = [libc::kevent {
                ident: 0,
                filter: 0,
                flags: 0,
                fflags: 0,
                data: 0,
                udata: std::ptr::null_mut(),
            }; 2];
            unsafe {
                let _ = libc::kevent(
                    kq_fd.as_raw_fd(),
                    std::ptr::null(),
                    0,
                    out.as_mut_ptr(),
                    out.len() as libc::c_int,
                    ts_ptr,
                );
            }
            drain_wake(self.wake_rx.as_raw_fd());
        } else {
            thread::sleep(timeout.unwrap_or(Duration::from_millis(25)));
        }
    }
}

pub(super) fn spawn_wait_thread(
    session: Arc<Session>,
    #[cfg(unix)] wake_rx: OwnedFd,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        #[cfg(target_os = "macos")]
        let waiter = ExitWaiter::new(session.info.lock().unwrap().pid, wake_rx);
        #[cfg(all(unix, not(target_os = "macos")))]
        let _wake_rx = wake_rx;
        let mut closing_since = None;
        loop {
            let mut control = session.control.lock().unwrap();
            match control.child.try_wait() {
                Ok(Some(exit_status)) => {
                    let mut programs = session.status.lock().unwrap();
                    programs
                        .records
                        .retain(|_, record| result_state(record.state));
                    programs.agent = None;
                    session.has_agent.store(false, Ordering::Release);
                    let mut info = session.info.lock().unwrap();
                    info.exit_code = Some(exit_status.exit_code());
                    status::clear_transient(&mut info);
                    info.activity = aggregate(&programs.records);
                    let exit_notice = if !session.closed.load(Ordering::Acquire) {
                        info.state = "exited".into();
                        (exit_status.exit_code() != 0)
                            .then(|| (info.id.clone(), info.title.clone(), exit_status.exit_code()))
                    } else {
                        None
                    };
                    drop(info);
                    drop(programs);
                    drop(control);
                    if let Some((id, source_title, code)) = exit_notice {
                        session.notifications.record(
                            "app",
                            "warning",
                            Some(&id),
                            "Terminal exited",
                            &format!("Process exited with code {code}."),
                            &source_title,
                        );
                    }
                    session.input.close();
                    session.bump_revision();
                    break;
                }
                Ok(None) => {
                    if session.has_agent.load(Ordering::Acquire) {
                        session.check_agent_foreground(&control);
                    }
                }
                Err(e) => {
                    drop(control);
                    session.fail(format!("Waiting for shell: {e}"));
                    break;
                }
            }
            let closing = session.closed.load(Ordering::Acquire);
            if closing {
                let since = closing_since.get_or_insert_with(Instant::now);
                if since.elapsed() >= Duration::from_millis(50) {
                    #[cfg(unix)]
                    if let Some(pid) = control.child.process_id() {
                        unsafe {
                            libc::killpg(pid as libc::pid_t, libc::SIGKILL);
                        }
                    }
                    let _ = control.child.kill();
                }
            }
            drop(control);
            #[cfg(target_os = "macos")]
            {
                let timeout = if closing {
                    Some(Duration::from_millis(10))
                } else if session.has_agent.load(Ordering::Acquire) {
                    Some(Duration::from_millis(25))
                } else {
                    None
                };
                waiter.wait(timeout);
            }
            #[cfg(not(target_os = "macos"))]
            {
                let wait = if closing || session.has_agent.load(Ordering::Acquire) {
                    Duration::from_millis(10)
                } else {
                    Duration::from_millis(25)
                };
                let (lock, cvar) = &session.close_wake;
                let guard = lock.lock().unwrap();
                if !*guard {
                    let _ = cvar.wait_timeout(guard, wait).unwrap();
                } else if closing {
                    drop(guard);
                    thread::sleep(wait);
                }
            }
        }
    })
}

#[cfg(unix)]
fn wait_for_output(reader: &std::fs::File, wake_rx: &OwnedFd, timeout_ms: libc::c_int) {
    let mut descriptors = [
        libc::pollfd {
            fd: reader.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        },
        libc::pollfd {
            fd: wake_rx.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        },
    ];
    unsafe {
        libc::poll(descriptors.as_mut_ptr(), 2, timeout_ms);
    }
    if descriptors[1].revents & libc::POLLIN != 0 {
        drain_wake(wake_rx.as_raw_fd());
    }
}

#[cfg(unix)]
pub(super) fn interruptible_reader(master: &dyn MasterPty) -> Result<std::fs::File, String> {
    let fd = master
        .as_raw_fd()
        .ok_or("PTY has no native file descriptor")?;
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFL);
        if flags < 0 || libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) < 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let copy = libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 0);
        if copy < 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(std::fs::File::from_raw_fd(copy))
    }
}
