use super::*;

const PTY_READ_BUFFER: usize = 32 * 1024;
const PTY_COALESCE_CAP: usize = 128 * 1024;

#[cfg(unix)]
pub(super) type PtyReader = std::fs::File;
#[cfg(not(unix))]
pub(super) type PtyReader = Box<dyn Read + Send>;

pub(super) fn spawn_read_thread(
    session: Arc<Session>,
    mut reader: PtyReader,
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
                    wait_for_output(&reader);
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

pub(super) fn spawn_wait_thread(session: Arc<Session>) -> thread::JoinHandle<()> {
    thread::spawn(move || {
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
    })
}

#[cfg(unix)]
fn wait_for_output(reader: &std::fs::File) {
    use std::os::fd::AsRawFd;
    let mut descriptor = libc::pollfd {
        fd: reader.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    unsafe {
        libc::poll(&mut descriptor, 1, 4);
    }
}

#[cfg(unix)]
pub(super) fn interruptible_reader(master: &dyn MasterPty) -> Result<std::fs::File, String> {
    use std::os::fd::FromRawFd;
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
