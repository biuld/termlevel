use super::*;

mod workers;
#[cfg(unix)]
use workers::make_wake_pipe;
#[cfg(unix)]
pub(super) use workers::signal_wake;
use workers::{interruptible_reader, spawn_read_thread, spawn_wait_thread, spawn_write_thread};

fn env_nonempty(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .filter(|value| !value.trim().is_empty())
}

fn locale_is_full_utf8(value: &str) -> bool {
    let base = value.trim().split('@').next().unwrap_or("");
    let lower = base.to_ascii_lowercase();
    (lower.ends_with(".utf-8") || lower.ends_with(".utf8")) && !lower.starts_with('.')
}

pub(crate) fn utf8_locale_env(
    lc_all: Option<String>,
    lc_ctype: Option<String>,
    lang: Option<String>,
) -> Vec<(&'static str, String)> {
    let preferred = lang
        .as_deref()
        .filter(|value| locale_is_full_utf8(value))
        .unwrap_or("en_US.UTF-8");
    let effective = lc_all
        .as_deref()
        .or(lc_ctype.as_deref())
        .or(lang.as_deref());
    // macOS GUI apps commonly inherit bare `LC_CTYPE=UTF-8` with `LANG` unset,
    // which breaks Linux hosts when forwarded over SSH. Require a full locale
    // (e.g. `zh_CN.UTF-8` or `en_US.UTF-8`) before leaving the environment as-is.
    if effective.is_some_and(locale_is_full_utf8)
        && lang.as_deref().is_some_and(locale_is_full_utf8)
    {
        return Vec::new();
    }
    let mut assigned = Vec::new();
    if let Some(val) = lc_all.as_deref()
        && !locale_is_full_utf8(val)
    {
        assigned.push(("LC_ALL", preferred.to_owned()));
    }
    if let Some(val) = lc_ctype.as_deref()
        && !locale_is_full_utf8(val)
    {
        assigned.push(("LC_CTYPE", preferred.to_owned()));
    }
    if !lang.as_deref().is_some_and(locale_is_full_utf8) {
        assigned.push(("LANG", preferred.to_owned()));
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
    #[allow(clippy::too_many_arguments)]
    #[cfg(test)]
    pub(super) fn start(
        id: String,
        cwd: String,
        command: CommandBuilder,
        colors: (Option<&str>, Option<&str>),
        scrollback: usize,
        identity: Option<&str>,
        notifications: Arc<NotificationStore>,
        clipboard: Arc<ClipboardRouter>,
        events_tx: broadcast::Sender<SessionEvent>,
    ) -> Result<Arc<Self>, String> {
        Self::start_with_env(
            id,
            cwd,
            command,
            &[],
            None,
            colors,
            scrollback,
            identity,
            notifications,
            clipboard,
            events_tx,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn start_with_env(
        id: String,
        cwd: String,
        mut command: CommandBuilder,
        user_env: &[(String, String)],
        integration_env: Option<&shell_integration::IntegrationEnvPlan>,
        colors: (Option<&str>, Option<&str>),
        scrollback: usize,
        identity: Option<&str>,
        notifications: Arc<NotificationStore>,
        clipboard: Arc<ClipboardRouter>,
        events_tx: broadcast::Sender<SessionEvent>,
    ) -> Result<Arc<Self>, String> {
        command.cwd(&cwd);
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        for (key, value) in utf8_locale_env(
            env_nonempty("LC_ALL"),
            env_nonempty("LC_CTYPE"),
            env_nonempty("LANG"),
        ) {
            command.env(key, value);
        }
        if identity == Some("ghostty") {
            command.env("TERM_PROGRAM", "ghostty");
            command.env_remove("TERM_PROGRAM_VERSION");
        } else {
            command.env("TERM_PROGRAM", "termlevel");
            command.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
        }
        shell_integration::apply_user_env(&mut command, user_env);
        if let Some(plan) = integration_env {
            plan.apply(&mut command, user_env);
        }
        let emulator = GhosttyEmulator::try_new(TerminalSize::default(), scrollback, clipboard)?;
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
        #[cfg(unix)]
        let (read_wake_rx, read_wake_tx) = make_wake_pipe()?;
        #[cfg(unix)]
        let (wait_wake_rx, wait_wake_tx) = make_wake_pipe()?;
        let session = Arc::new(Self {
            emulator: Mutex::new(emulator),
            revision: AtomicU64::new(1),
            bells: AtomicU64::new(0),
            input_epoch: AtomicU64::new(0),
            check_images: AtomicBool::new(false),
            last_graphics_gen: AtomicU64::new(0),
            last_render_held: AtomicBool::new(false),
            last_mouse_enabled: AtomicBool::new(false),
            last_mouse_shift_capture: AtomicBool::new(false),
            notify: Arc::new(Notify::new()),
            events_tx,
            has_agent: AtomicBool::new(false),
            input_wait_ns: AtomicU64::new(0),
            input_total_ns: AtomicU64::new(0),
            input_count: AtomicU64::new(0),
            input: InputQueue::default(),
            osc: Mutex::new(Default::default()),
            dnd: Mutex::new(Default::default()),
            info: Mutex::new(status::new_session_info(id, cwd.clone(), "running", pid)),
            launch: Mutex::new(manager::LaunchConfig {
                cwd,
                env: user_env.to_vec(),
                foreground: colors.0.map(str::to_owned),
                background: colors.1.map(str::to_owned),
                identity: identity.map(str::to_owned),
                ..manager::LaunchConfig::default()
            }),
            status: Mutex::new(StatusState::default()),
            control: Mutex::new(Control {
                master: Some(pair.master),
                child,
            }),
            notifications,
            closed: AtomicBool::new(false),
            close_wake: (Mutex::new(false), Condvar::new()),
            #[cfg(unix)]
            read_wake_tx: Mutex::new(Some(read_wake_tx)),
            #[cfg(unix)]
            wait_wake_tx: Mutex::new(Some(wait_wake_tx)),
            workers: Mutex::new(Vec::new()),
        });

        session.set_colors(colors.0, colors.1);
        #[cfg(unix)]
        let read_thread = spawn_read_thread(session.clone(), reader, read_wake_rx);
        #[cfg(not(unix))]
        let read_thread = spawn_read_thread(session.clone(), reader);
        let write_thread = spawn_write_thread(session.clone(), writer);
        #[cfg(unix)]
        let wait_thread = spawn_wait_thread(session.clone(), wait_wake_rx);
        #[cfg(not(unix))]
        let wait_thread = spawn_wait_thread(session.clone());
        session
            .workers
            .lock()
            .unwrap()
            .extend([read_thread, write_thread, wait_thread]);
        Ok(session)
    }

    pub(super) fn check_agent_foreground(&self, control: &Control) {
        let mut status = self.status.lock().unwrap();
        if let Some(group) = status.agent.as_ref().and_then(|agent| agent.foreground)
            && control
                .foreground_group()
                .is_some_and(|current| current != group)
        {
            status.agent = None;
            self.has_agent.store(false, Ordering::Release);
            if let Some(s) = self.info.lock().unwrap().status.as_mut() {
                s.agent_app = None;
            }
            drop(status);
            self.bump_revision();
        }
    }

    pub fn resize_grid(&self, size: TerminalSize, cw: u32, lh: u32) {
        if self.closed.load(Ordering::Acquire) {
            return;
        }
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
        if self.handle_events(events) {
            self.bump_revision();
        } else {
            self.bump_screen();
        }
    }

    pub fn fail(&self, error: String) {
        if self.closed.load(Ordering::Acquire) {
            return;
        }
        let mut status_state = self.status.lock().unwrap();
        status_state.records.clear();
        status_state.agent = None;
        self.has_agent.store(false, Ordering::Release);
        let mut info = self.info.lock().unwrap();
        let id = info.id.clone();
        let source_title = info.title.clone();
        let changed = info.error.as_ref() != Some(&error);
        info.state = "error".into();
        info.error = Some(error.clone());
        status::clear_transient(&mut info);
        drop(info);
        drop(status_state);
        if changed {
            self.notifications.record(
                "app",
                "error",
                Some(&id),
                "Terminal error",
                &error,
                &source_title,
            );
        }
        self.bump_revision();
    }

    pub fn close(&self) {
        self.close_inner(true);
    }

    /// Shuts down an exited or failed session before replacing it in place under
    /// the same session ID, without broadcasting `removed: true`.
    pub fn close_for_retry(&self) {
        self.close_inner(false);
    }

    fn close_inner(&self, emit_removed: bool) {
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
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            if let Some(shell) = shell {
                job_control::hang_up_background(shell, foreground);
            }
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
        let mut status_state = self.status.lock().unwrap();
        status_state.records.clear();
        status_state.agent = None;
        self.has_agent.store(false, Ordering::Release);
        let session_id = {
            let mut info = self.info.lock().unwrap();
            info.state = "closed".into();
            info.current_cwd = None;
            status::clear_transient(&mut info);
            info.id.clone()
        };
        drop(status_state);
        drop(control);
        {
            let (lock, cvar) = &self.close_wake;
            *lock.lock().unwrap() = true;
            cvar.notify_all();
        }
        #[cfg(unix)]
        {
            signal_wake(&self.read_wake_tx, true);
            signal_wake(&self.wait_wake_tx, true);
        }
        self.notifications.clear_session_external(&session_id);
        let revision = self.revision.fetch_add(1, Ordering::AcqRel) + 1;
        self.notify.notify_waiters();
        if emit_removed {
            let _ = self.events_tx.send(SessionEvent {
                session_id,
                revision,
                bells: self.bells.load(Ordering::Acquire),
                input_epoch: self.input_epoch.load(Ordering::Acquire),
                check_images: false,
                render_held: false,
                mouse_enabled: false,
                mouse_shift_capture: false,
                removed: true,
                info: None,
            });
        }
    }
}
