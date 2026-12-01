//! Strictly non-recursive native macOS `kqueue` (`EVFILT_VNODE`) backend.
//!
//! Each watched path opens exactly one `O_EVTONLY | O_CLOEXEC` file descriptor
//! and registers `EVFILT_VNODE` on a single `kqueue`. Directories are NEVER
//! scanned or walked recursively, avoiding `notify::KqueueWatcher`'s recursive
//! `WalkDir` crawl, FD exhaustion, and misattributed child-path events.

use std::collections::HashMap;
use std::ffi::CString;
use std::os::fd::RawFd;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::thread::{self, JoinHandle};

use super::{WatchEvent, WatchEventKind};

const WAKE_IDENT: libc::uintptr_t = 1;

enum Command {
    Watch(PathBuf, mpsc::Sender<Result<(), String>>),
    Unwatch(PathBuf, mpsc::Sender<()>),
    Shutdown,
}

struct WatchEntry {
    path: PathBuf,
    is_dir: bool,
}

pub(super) struct OsBackend {
    kq: RawFd,
    tx: mpsc::Sender<Command>,
    thread: Option<JoinHandle<()>>,
}

impl OsBackend {
    pub(super) fn new<F>(on_event: F) -> Result<Self, String>
    where
        F: Fn(WatchEvent) + Send + Sync + 'static,
    {
        // SAFETY: `kqueue()` takes no pointers and returns a new fd or -1.
        let kq = unsafe { libc::kqueue() };
        if kq < 0 {
            return Err(format_io_error(&std::io::Error::last_os_error()));
        }
        // SAFETY: `kq` is a valid open file descriptor.
        let _ = unsafe { libc::fcntl(kq, libc::F_SETFD, libc::FD_CLOEXEC) };

        let wake_event = libc::kevent {
            ident: WAKE_IDENT,
            filter: libc::EVFILT_USER,
            flags: libc::EV_ADD | libc::EV_CLEAR,
            fflags: 0,
            data: 0,
            udata: std::ptr::null_mut(),
        };
        // SAFETY: `wake_event` is a valid `kevent` struct passed for registration.
        let rc = unsafe {
            libc::kevent(
                kq,
                &wake_event,
                1,
                std::ptr::null_mut(),
                0,
                std::ptr::null(),
            )
        };
        if rc < 0 {
            let err = std::io::Error::last_os_error();
            // SAFETY: `kq` is valid and owned here.
            unsafe { libc::close(kq) };
            return Err(format_io_error(&err));
        }

        let (tx, rx) = mpsc::channel::<Command>();
        let thread = thread::Builder::new()
            .name("termlevel-kqueue".into())
            .spawn(move || run_loop(kq, rx, on_event))
            .map_err(|err| {
                // SAFETY: `kq` is valid and the thread failed to spawn.
                unsafe { libc::close(kq) };
                format_io_error(&err)
            })?;

        Ok(Self {
            kq,
            tx,
            thread: Some(thread),
        })
    }

    pub(super) fn watch(&mut self, path: &Path) -> Result<(), String> {
        let (reply_tx, reply_rx) = mpsc::channel();
        self.tx
            .send(Command::Watch(path.to_path_buf(), reply_tx))
            .map_err(|_| "Filesystem watcher stopped.".to_owned())?;
        trigger_wake(self.kq);
        reply_rx
            .recv()
            .unwrap_or_else(|_| Err("Filesystem watcher stopped.".to_owned()))
    }

    pub(super) fn unwatch(&mut self, path: &Path) {
        let (reply_tx, reply_rx) = mpsc::channel();
        if self
            .tx
            .send(Command::Unwatch(path.to_path_buf(), reply_tx))
            .is_ok()
        {
            trigger_wake(self.kq);
            let _ = reply_rx.recv();
        }
    }
}

impl Drop for OsBackend {
    fn drop(&mut self) {
        let _ = self.tx.send(Command::Shutdown);
        trigger_wake(self.kq);
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }
}

fn trigger_wake(kq: RawFd) {
    let trigger = libc::kevent {
        ident: WAKE_IDENT,
        filter: libc::EVFILT_USER,
        flags: 0,
        fflags: libc::NOTE_TRIGGER,
        data: 0,
        udata: std::ptr::null_mut(),
    };
    // SAFETY: `kq` remains open until the worker thread exits and is joined in `Drop`.
    unsafe {
        libc::kevent(kq, &trigger, 1, std::ptr::null_mut(), 0, std::ptr::null());
    }
}

fn format_io_error(error: &std::io::Error) -> String {
    match error.raw_os_error() {
        Some(libc::EMFILE | libc::ENFILE) => {
            "Too many open file descriptors for watching. Use Refresh.".into()
        }
        _ => {
            let msg = error.to_string();
            if msg.to_ascii_lowercase().contains("too many open files") {
                "Too many open file descriptors for watching. Use Refresh.".into()
            } else {
                msg
            }
        }
    }
}

fn run_loop<F>(kq: RawFd, rx: mpsc::Receiver<Command>, on_event: F)
where
    F: Fn(WatchEvent),
{
    let mut fd_to_entry: HashMap<RawFd, WatchEntry> = HashMap::new();
    let mut path_to_fd: HashMap<PathBuf, RawFd> = HashMap::new();
    let mut events = vec![
        libc::kevent {
            ident: 0,
            filter: 0,
            flags: 0,
            fflags: 0,
            data: 0,
            udata: std::ptr::null_mut(),
        };
        64
    ];

    let mut running = true;
    while running {
        // SAFETY: `kq` is open and `events` points to valid writable storage.
        let count = unsafe {
            libc::kevent(
                kq,
                std::ptr::null(),
                0,
                events.as_mut_ptr(),
                events.len() as libc::c_int,
                std::ptr::null(),
            )
        };
        if count < 0 {
            let err = std::io::Error::last_os_error();
            if err.kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            on_event(WatchEvent {
                kind: WatchEventKind::Error(format_io_error(&err)),
                paths: Vec::new(),
                watch_retired: false,
            });
            break;
        }

        let mut outgoing = Vec::new();
        for ev in &events[..count as usize] {
            if ev.filter == libc::EVFILT_USER && ev.ident == WAKE_IDENT {
                continue;
            }
            if ev.filter != libc::EVFILT_VNODE {
                continue;
            }
            let fd = ev.ident as RawFd;
            let fflags = ev.fflags;
            let retired =
                (fflags & (libc::NOTE_DELETE | libc::NOTE_RENAME | libc::NOTE_REVOKE)) != 0;
            let Some((path, is_dir)) = (if retired {
                fd_to_entry.remove(&fd).map(|entry| {
                    if path_to_fd.get(&entry.path).copied() == Some(fd) {
                        path_to_fd.remove(&entry.path);
                    }
                    // SAFETY: `fd` was owned exclusively by `fd_to_entry`.
                    unsafe { libc::close(fd) };
                    (entry.path, entry.is_dir)
                })
            } else {
                fd_to_entry
                    .get(&fd)
                    .map(|entry| (entry.path.clone(), entry.is_dir))
            }) else {
                continue;
            };

            let kind = if (fflags & (libc::NOTE_DELETE | libc::NOTE_REVOKE)) != 0 {
                WatchEventKind::Remove { is_dir }
            } else if (fflags & libc::NOTE_RENAME) != 0 {
                WatchEventKind::Rename
            } else if (fflags & (libc::NOTE_WRITE | libc::NOTE_EXTEND | libc::NOTE_LINK)) != 0 {
                WatchEventKind::Modified
            } else if (fflags & libc::NOTE_ATTRIB) != 0 {
                WatchEventKind::Metadata
            } else {
                continue;
            };

            outgoing.push(WatchEvent {
                kind,
                paths: vec![path],
                watch_retired: retired,
            });
        }

        for event in outgoing {
            on_event(event);
        }

        while let Ok(cmd) = rx.try_recv() {
            match cmd {
                Command::Watch(path, reply) => {
                    let res = add_watch(kq, &mut fd_to_entry, &mut path_to_fd, path);
                    let _ = reply.send(res);
                }
                Command::Unwatch(path, reply) => {
                    remove_watch(&mut fd_to_entry, &mut path_to_fd, &path);
                    let _ = reply.send(());
                }
                Command::Shutdown => {
                    running = false;
                    break;
                }
            }
        }
    }

    for fd in fd_to_entry.into_keys() {
        // SAFETY: closing all owned vnode fds before exiting.
        unsafe { libc::close(fd) };
    }
    // SAFETY: closing the kqueue fd before thread exit.
    unsafe { libc::close(kq) };
}

fn add_watch(
    kq: RawFd,
    fd_to_entry: &mut HashMap<RawFd, WatchEntry>,
    path_to_fd: &mut HashMap<PathBuf, RawFd>,
    path: PathBuf,
) -> Result<(), String> {
    // Detach any prior descriptor for this path before re-opening.
    remove_watch(fd_to_entry, path_to_fd, &path);

    let c_path = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| "The path contains an invalid NUL byte.".to_owned())?;
    // SAFETY: `c_path` is a valid NUL-terminated path string.
    let fd = unsafe { libc::open(c_path.as_ptr(), libc::O_EVTONLY | libc::O_CLOEXEC) };
    if fd < 0 {
        return Err(format_io_error(&std::io::Error::last_os_error()));
    }

    let mut stat: libc::stat = unsafe { std::mem::zeroed() };
    // SAFETY: `fd` is valid and `stat` is writable.
    let is_dir = unsafe { libc::fstat(fd, &mut stat) } == 0
        && (stat.st_mode & libc::S_IFMT) == libc::S_IFDIR;

    let mut fflags = libc::NOTE_WRITE
        | libc::NOTE_EXTEND
        | libc::NOTE_DELETE
        | libc::NOTE_RENAME
        | libc::NOTE_REVOKE
        | libc::NOTE_LINK;
    if !is_dir {
        // Include NOTE_ATTRIB for regular files so zero-byte O_TRUNC updates are observed;
        // `file_watch` filters metadata-only churn via `(identity, len, modified_ns)`.
        fflags |= libc::NOTE_ATTRIB;
    }

    let change = libc::kevent {
        ident: fd as libc::uintptr_t,
        filter: libc::EVFILT_VNODE,
        flags: libc::EV_ADD | libc::EV_CLEAR,
        fflags,
        data: 0,
        udata: std::ptr::null_mut(),
    };
    // SAFETY: `kq` and `fd` are valid open descriptors.
    let rc = unsafe { libc::kevent(kq, &change, 1, std::ptr::null_mut(), 0, std::ptr::null()) };
    if rc < 0 {
        let err = std::io::Error::last_os_error();
        // SAFETY: `fd` was just opened and not yet stored.
        unsafe { libc::close(fd) };
        return Err(format_io_error(&err));
    }

    fd_to_entry.insert(
        fd,
        WatchEntry {
            path: path.clone(),
            is_dir,
        },
    );
    path_to_fd.insert(path, fd);
    Ok(())
}

fn remove_watch(
    fd_to_entry: &mut HashMap<RawFd, WatchEntry>,
    path_to_fd: &mut HashMap<PathBuf, RawFd>,
    path: &Path,
) {
    if let Some(fd) = path_to_fd.remove(path) {
        fd_to_entry.remove(&fd);
        // Closing the vnode descriptor automatically removes its kevent filter from `kq`.
        // SAFETY: `fd` was owned exclusively by `fd_to_entry` / `path_to_fd`.
        unsafe { libc::close(fd) };
    }
}
