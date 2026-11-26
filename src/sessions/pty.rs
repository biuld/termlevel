use super::*;

const PTY_READ_BUFFER: usize = 32 * 1024;

fn env_nonempty(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .filter(|value| !value.trim().is_empty())
}

fn locale_is_utf8(value: &str) -> bool {
    let value = value.trim().to_ascii_lowercase();
    value == "utf-8" || value == "utf8" || value.ends_with(".utf-8") || value.ends_with(".utf8")
}

/// Locale assignments for a new shell. The effective charset is `LC_ALL`,
/// then `LC_CTYPE`, then `LANG`. An existing UTF-8 locale is kept.
pub(super) fn utf8_locale_env(
    lc_all: Option<String>,
    lc_ctype: Option<String>,
    lang: Option<String>,
) -> Vec<(&'static str, &'static str)> {
    let effective = lc_all
        .as_deref()
        .or(lc_ctype.as_deref())
        .or(lang.as_deref());
    if effective.is_some_and(locale_is_utf8) {
        return Vec::new();
    }
    let mut assigned = Vec::new();
    if lc_all.is_some() {
        assigned.push(("LC_ALL", "en_US.UTF-8"));
    }
    if lc_ctype.is_some() {
        assigned.push(("LC_CTYPE", "en_US.UTF-8"));
    }
    if !lang.as_deref().is_some_and(locale_is_utf8) {
        assigned.push(("LANG", "en_US.UTF-8"));
    }
    assigned
}

impl Control {
    pub(super) fn foreground_group(&self) -> Option<i32> {
        #[cfg(unix)]
        return self
            .master
            .as_ref()?
            .process_group_leader()
            .filter(|group| *group > 1);
        #[cfg(not(unix))]
        None
    }
}

impl Session {
    pub(super) fn start(
        id: String,
        cwd: String,
        mut command: CommandBuilder,
        colors: (Option<&str>, Option<&str>),
        scrollback: usize,
        identity: Option<&str>,
    ) -> Result<Arc<Self>, String> {
        command.cwd(&cwd);
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        // Grok copies with both its own pbcopy and OSC 52. pbcopy uses the
        // session locale; without a UTF-8 locale it stores MacRoman and the
        // later paste is mojibake even when OSC 52 carried UTF-8.
        for (key, value) in utf8_locale_env(
            env_nonempty("LC_ALL"),
            env_nonempty("LC_CTYPE"),
            env_nonempty("LANG"),
        ) {
            command.env(key, value);
        }
        // Identity is a compatibility hint, not a change of terminal engine.
        // Only known profiles are accepted, including at the native boundary.
        if identity == Some("ghostty") {
            command.env("TERM_PROGRAM", "ghostty");
            command.env_remove("TERM_PROGRAM_VERSION");
        } else {
            command.env("TERM_PROGRAM", "termlevel");
            command.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
        }
        let emulator = GhosttyEmulator::try_new(TerminalSize::default(), scrollback)?;
        let pair = native_pty_system()
            .openpty(PtySize::default())
            .map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        #[cfg(unix)]
        let reader = interruptible_reader(&*pair.master)?;
        #[cfg(not(unix))]
        let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|e| e.to_string())?;
        drop(pair.slave);
        let pid = child.process_id();
        let session = Arc::new(Self {
            emulator: Mutex::new(emulator),
            revision: AtomicU64::new(1),
            bells: AtomicU64::new(0),
            input_epoch: AtomicU64::new(0),
            check_images: AtomicBool::new(false),
            has_agent: AtomicBool::new(false),
            input_wait_ns: AtomicU64::new(0),
            input_total_ns: AtomicU64::new(0),
            input_count: AtomicU64::new(0),
            input: InputQueue::default(),
            osc: Mutex::new(Default::default()),
            dnd: Mutex::new(Default::default()),
            info: Mutex::new(SessionInfo::new(id, cwd, "running", pid)),
            status: Mutex::new(StatusState::default()),
            control: Mutex::new(Control {
                master: Some(pair.master),
                child,
            }),
            closed: AtomicBool::new(false),
            close_wake: (Mutex::new(false), Condvar::new()),
            workers: Mutex::new(Vec::new()),
        });

        session.set_colors(colors.0, colors.1);
        let read_thread = spawn_read_thread(session.clone(), reader);
        let write_thread = spawn_write_thread(session.clone(), writer);
        let wait_thread = spawn_wait_thread(session.clone());
        session
            .workers
            .lock()
            .unwrap()
            .extend([read_thread, write_thread, wait_thread]);
        Ok(session)
    }

    fn check_agent_foreground(&self, control: &Control) {
        let mut status = self.status.lock().unwrap();
        if let Some(group) = status.agent.as_ref().and_then(|agent| agent.foreground)
            && control
                .foreground_group()
                .is_some_and(|current| current != group)
        {
            status.agent = None;
            self.has_agent.store(false, Ordering::Release);
            self.info.lock().unwrap().status.agent_app = None;
            self.revision.fetch_add(1, Ordering::Release);
        }
    }

    #[cfg(test)]
    pub(crate) fn resize(&self, size: TerminalSize) {
        self.resize_grid(size, 0, 0);
    }

    pub(crate) fn resize_grid(&self, size: TerminalSize, cw: u32, lh: u32) {
        if self.closed.load(Ordering::Acquire) {
            return;
        }
        // Hold the parser lock across the kernel resize: SIGWINCH may cause
        // immediate output, which must see the matching grid dimensions.
        let mut emulator = self.emulator.lock().unwrap();
        let result = self.control.lock().unwrap().master.as_ref().map(|master| {
            master.resize(PtySize {
                rows: size.rows,
                cols: size.cols,
                pixel_width: 0,
                pixel_height: 0,
            })
        });
        if let Some(Err(error)) = result {
            drop(emulator);
            self.fail(format!("Resizing terminal: {error}"));
            return;
        }
        emulator.resize_cells(size, cw, lh);
        let events = emulator.backend_events();
        drop(emulator);
        self.handle_events(events);
        self.revision.fetch_add(1, Ordering::Release);
    }

    pub(crate) fn fail(&self, error: String) {
        if self.closed.load(Ordering::Acquire) {
            return;
        }
        let mut status = self.status.lock().unwrap();
        status.records.clear();
        status.agent = None;
        self.has_agent.store(false, Ordering::Release);
        let mut info = self.info.lock().unwrap();
        let id = info.id.clone();
        let source_title = info.title.clone();
        let changed = info.error.as_ref() != Some(&error);
        info.state = "error".into();
        info.error = Some(error.clone());
        info.clear_transient();
        drop(info);
        drop(status);
        if changed {
            crate::notifications::record(
                "app",
                "error",
                Some(&id),
                "Terminal error",
                &error,
                &source_title,
            );
        }
        self.revision.fetch_add(1, Ordering::Release);
    }

    pub(crate) fn close(&self) {
        if self.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        let mut control = self.control.lock().unwrap();
        let running = matches!(control.child.try_wait(), Ok(None));
        #[cfg(unix)]
        if running {
            let foreground = control
                .master
                .as_ref()
                .and_then(|master| master.process_group_leader());
            let shell = self.info.lock().unwrap().pid.map(|pid| pid as libc::pid_t);
            #[cfg(target_os = "macos")]
            if let Some(shell) = shell {
                job_control::hang_up_background(shell, foreground);
            }
            // Terminate foreground jobs immediately and let the shell
            // handle hangup before the reaper's deadline.
            for group in [foreground, shell].into_iter().flatten() {
                unsafe {
                    if group > 1 && group != libc::getpgrp() {
                        libc::killpg(group, libc::SIGHUP);
                        if Some(group) != shell {
                            libc::killpg(group, libc::SIGKILL);
                        }
                    }
                }
            }
        }
        #[cfg(not(unix))]
        if running {
            let _ = control.child.kill();
        }
        self.input.close();
        control.master.take();
        let mut status = self.status.lock().unwrap();
        status.records.clear();
        status.agent = None;
        self.has_agent.store(false, Ordering::Release);
        let session_id = {
            let mut info = self.info.lock().unwrap();
            info.state = "closed".into();
            info.current_cwd = None;
            info.clear_transient();
            info.id.clone()
        };
        drop(status);
        drop(control);
        {
            let (lock, cvar) = &self.close_wake;
            *lock.lock().unwrap() = true;
            cvar.notify_all();
        }
        crate::notifications::clear_session_external(&session_id);
        self.revision.fetch_add(1, Ordering::Release);
    }
}

#[cfg(unix)]
type PtyReader = std::fs::File;
#[cfg(not(unix))]
type PtyReader = Box<dyn Read + Send>;

fn spawn_read_thread(session: Arc<Session>, mut reader: PtyReader) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut buffer = vec![0u8; PTY_READ_BUFFER];
        while !session.closed.load(Ordering::Acquire) {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => session.output(&buffer[..count]),
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    session.flush_output(false);
                    #[cfg(unix)]
                    wait_for_output(&reader);
                    #[cfg(not(unix))]
                    thread::sleep(Duration::from_millis(4));
                }
                // A PTY master commonly returns EIO when the slave closes.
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

fn spawn_write_thread(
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
                session.revision.fetch_add(1, Ordering::Release);
            }
        }
    })
}

fn spawn_wait_thread(session: Arc<Session>) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut closing_since = None;
        loop {
            // Reaping and close serialize on the same lock. In particular,
            // close never signals a PID/group after it has been reaped and
            // possibly reused by an unrelated process.
            let mut control = session.control.lock().unwrap();
            match control.child.try_wait() {
                Ok(Some(status)) => {
                    let mut programs = session.status.lock().unwrap();
                    programs
                        .records
                        .retain(|_, record| result_state(record.state));
                    programs.agent = None;
                    session.has_agent.store(false, Ordering::Release);
                    let mut info = session.info.lock().unwrap();
                    info.exit_code = Some(status.exit_code());
                    info.clear_transient();
                    info.activity = aggregate(&programs.records);
                    let exit_notice = if !session.closed.load(Ordering::Acquire) {
                        info.state = "exited".into();
                        (status.exit_code() != 0)
                            .then(|| (info.id.clone(), info.title.clone(), status.exit_code()))
                    } else {
                        None
                    };
                    drop(info);
                    drop(programs);
                    drop(control);
                    if let Some((id, source_title, code)) = exit_notice {
                        crate::notifications::record(
                            "app",
                            "warning",
                            Some(&id),
                            "Terminal exited",
                            &format!("Process exited with code {code}."),
                            &source_title,
                        );
                    }
                    session.input.close();
                    session.revision.fetch_add(1, Ordering::Release);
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
                    // Give an interactive shell time to HUP its background
                    // jobs before forcing a shell that ignores hangup.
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

// Wake as soon as the child supplies another chunk instead of adding a
// polling sleep to every gap in a large graphics transfer. The bounded wait
// still lets the reader notice session close and commit a sync deadline.
#[cfg(unix)]
fn wait_for_output(reader: &std::fs::File) {
    use std::os::fd::AsRawFd;
    let mut descriptor = libc::pollfd {
        fd: reader.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    // SAFETY: descriptor is valid for this call and reader owns the live fd.
    unsafe {
        libc::poll(&mut descriptor, 1, 4);
    }
}

// O_NONBLOCK belongs to the shared PTY file description. Both worker loops
// handle WouldBlock and check cancellation, so close never strands a reader
// if a descendant happens to retain its end of the PTY.
#[cfg(unix)]
fn interruptible_reader(master: &dyn MasterPty) -> Result<std::fs::File, String> {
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
