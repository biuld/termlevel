//! Core owns processes and terminal state, independent of any UI process or view scope.

use crate::{
    bridge::ClipboardRouter,
    notifications::NotificationStore,
    terminal::{BackendEvent, GhosttyEmulator, Rgb},
};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::{
    collections::BTreeMap,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use termlevel_ghostty_vt::{
    ProgramStatusKind, ProgramStatusReport, ProgramStatusState, ProgressReport, ProgressState,
    SemanticPromptKind, SemanticPromptPromptKind, SemanticPromptReport,
};
use termlevel_protocol::{
    TerminalSize,
    pb::{
        ActivityInfo, GroupInfo, MouseReportReply, ProgramNotice, ProgressInfo, ResolvedProgress,
        SessionEvent, SessionInfo, TerminalStatusInfo, UserVar,
    },
};
use tokio::sync::{Notify, broadcast};

mod events;
mod input;
mod input_queue;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod job_control;
pub mod manager;
mod osc;
mod program_status;
mod pty;
pub(crate) mod shell_integration;
mod status;
mod work_check;

use input_queue::InputQueue;
pub use manager::{SessionManager, default_shell, expand_home, home_directory};
use status::{
    AgentSource, STATUS_RECORD_LIMIT, StatusRecord, StatusState, aggregate, app_display_name,
    blocked_label, clean_status_text, clear_status_subtree, is_agent_app, program_notice_fallback,
    progress_name, record_activity, result_state,
};

#[derive(Default)]
struct DndState {
    enabled: bool,
    mimes: Vec<String>,
    drop: Option<Vec<String>>,
}

struct Control {
    master: Option<Box<dyn MasterPty + Send>>,
    child: Box<dyn Child + Send + Sync>,
}

pub struct Session {
    pub emulator: Mutex<GhosttyEmulator>,
    pub revision: AtomicU64,
    pub bells: AtomicU64,
    pub input_epoch: AtomicU64,
    pub check_images: AtomicBool,
    last_graphics_gen: AtomicU64,
    last_render_held: AtomicBool,
    last_mouse_enabled: AtomicBool,
    last_mouse_shift_capture: AtomicBool,
    pub notify: Arc<Notify>,
    events_tx: broadcast::Sender<SessionEvent>,
    has_agent: AtomicBool,
    input_wait_ns: AtomicU64,
    input_total_ns: AtomicU64,
    input_count: AtomicU64,
    input: InputQueue,
    osc: Mutex<osc::Scanner>,
    dnd: Mutex<DndState>,
    info: Mutex<SessionInfo>,
    launch: Mutex<manager::LaunchConfig>,
    status: Mutex<StatusState>,
    control: Mutex<Control>,
    notifications: Arc<NotificationStore>,
    closed: AtomicBool,
    close_wake: (Mutex<bool>, Condvar),
    #[cfg(unix)]
    read_wake_tx: Mutex<Option<std::os::fd::OwnedFd>>,
    #[cfg(unix)]
    wait_wake_tx: Mutex<Option<std::os::fd::OwnedFd>>,
    workers: Mutex<Vec<thread::JoinHandle<()>>>,
}

impl Session {
    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }

    pub fn launch_config(&self) -> manager::LaunchConfig {
        self.launch.lock().unwrap().clone()
    }

    pub fn set_launch_config(&self, config: manager::LaunchConfig) {
        *self.launch.lock().unwrap() = config;
    }

    pub(super) fn wake_wait_thread(&self) {
        #[cfg(unix)]
        pty::signal_wake(&self.wait_wake_tx, false);
        let (_lock, cvar) = &self.close_wake;
        cvar.notify_all();
    }

    /// Increment revision and wake `WatchViewport` streams without broadcasting
    /// a `SessionEvent` metadata update when only terminal cell content changed.
    pub fn bump_screen(&self) {
        if self.is_closed() {
            return;
        }
        self.revision.fetch_add(1, Ordering::AcqRel);
        self.notify.notify_waiters();
    }

    pub(super) fn update_mode_flags(
        &self,
        render_held: bool,
        mouse_enabled: bool,
        mouse_shift_capture: bool,
    ) -> bool {
        let held_changed = self.last_render_held.swap(render_held, Ordering::AcqRel) != render_held;
        let mouse_changed = self
            .last_mouse_enabled
            .swap(mouse_enabled, Ordering::AcqRel)
            != mouse_enabled;
        let shift_capture_changed = self
            .last_mouse_shift_capture
            .swap(mouse_shift_capture, Ordering::AcqRel)
            != mouse_shift_capture;
        held_changed || mouse_changed || shift_capture_changed
    }

    /// Increment revision, wake all `WatchViewport` streams, and broadcast metadata event.
    pub fn bump_revision(&self) {
        if self.is_closed() {
            return;
        }
        let revision = self.revision.fetch_add(1, Ordering::AcqRel) + 1;
        self.notify.notify_waiters();
        let (render_held, mouse_enabled, mouse_shift_capture) = {
            let emu = self.emulator.lock().unwrap();
            (
                emu.render_held(),
                emu.mouse_enabled(),
                emu.captures_shift_mouse(),
            )
        };
        self.last_render_held.store(render_held, Ordering::Release);
        self.last_mouse_enabled
            .store(mouse_enabled, Ordering::Release);
        self.last_mouse_shift_capture
            .store(mouse_shift_capture, Ordering::Release);
        let info = self.info();
        let _ = self.events_tx.send(SessionEvent {
            session_id: info.id.clone(),
            revision,
            bells: self.bells.load(Ordering::Acquire),
            input_epoch: self.input_epoch.load(Ordering::Acquire),
            check_images: self.check_images.load(Ordering::Acquire),
            render_held,
            mouse_enabled,
            mouse_shift_capture,
            removed: false,
            info: Some(info),
        });
    }

    /// Snapshot current session metadata and atomic counters as a `SessionEvent`
    /// (used to resync lagged `WatchSessions` subscribers).
    pub fn snapshot_event(&self) -> SessionEvent {
        let info = self.info();
        SessionEvent {
            session_id: info.id.clone(),
            revision: self.revision.load(Ordering::Acquire),
            bells: self.bells.load(Ordering::Acquire),
            input_epoch: self.input_epoch.load(Ordering::Acquire),
            check_images: self.check_images.load(Ordering::Acquire),
            render_held: self.last_render_held.load(Ordering::Acquire),
            mouse_enabled: self.last_mouse_enabled.load(Ordering::Acquire),
            mouse_shift_capture: self.last_mouse_shift_capture.load(Ordering::Acquire),
            removed: self.is_closed(),
            info: Some(info),
        }
    }

    pub fn notify_input(&self) {
        self.input_epoch.fetch_add(1, Ordering::Release);
        self.notify.notify_waiters();
    }
}

#[cfg(test)]
mod tests {
    use super::{ClipboardRouter, NotificationStore, Session, pty::utf8_locale_env};
    use portable_pty::CommandBuilder;
    use std::sync::{Arc, atomic::Ordering};
    use tokio::sync::broadcast;

    #[test]
    fn plain_output_advances_revision_without_broadcasting_session_event() {
        let (tx, mut rx) = broadcast::channel(32);
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.args(["-c", "sleep 5"]);
        let session = Session::start(
            "test-screen".into(),
            "/tmp".into(),
            cmd,
            (None, None),
            100,
            None,
            Arc::new(NotificationStore::default()),
            Arc::new(ClipboardRouter::default()),
            tx,
        )
        .expect("start session");
        while rx.try_recv().is_ok() {}
        let rev_before = session.revision.load(Ordering::Acquire);
        session.output(b"plain text output\r\n");
        assert!(session.revision.load(Ordering::Acquire) > rev_before);
        assert_eq!(
            rx.try_recv().ok(),
            None,
            "plain cell output must not broadcast SessionEvent"
        );
        session.output(b"\x1b]0;Updated Title\x07");
        let event = rx
            .try_recv()
            .expect("OSC title change must broadcast SessionEvent");
        assert_eq!(event.info.unwrap().title, "Updated Title");
        session.close();
    }

    #[test]
    fn xtshiftescape_controls_shift_mouse_reporting_and_broadcasts_session_event() {
        use termlevel_ghostty_vt::{MouseEvent, raw as ffi};

        let (tx, mut rx) = broadcast::channel(32);
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.args(["-c", "sleep 5"]);
        let session = Session::start(
            "test-xtshiftescape".into(),
            "/tmp".into(),
            cmd,
            (None, None),
            100,
            None,
            Arc::new(NotificationStore::default()),
            Arc::new(ClipboardRouter::default()),
            tx,
        )
        .expect("start session");
        while rx.try_recv().is_ok() {}

        let click = MouseEvent {
            action: ffi::GHOSTTY_MOUSE_ACTION_PRESS,
            button: Some(ffi::GHOSTTY_MOUSE_BUTTON_LEFT),
            modifiers: ffi::GHOSTTY_MODS_SHIFT as u16,
            x: 16.0,
            y: 16.0,
            any_button_pressed: true,
        };

        // Mouse tracking enabled without XTSHIFTESCAPE: Shift bypasses reporting.
        session.output(b"\x1b[?1000h\x1b[?1006h");
        let ev = rx
            .try_recv()
            .expect("mouse mode change must broadcast SessionEvent");
        assert!(ev.mouse_enabled);
        assert!(!ev.mouse_shift_capture);
        assert!(session.mouse_reports(false, &[(click, 1)], 8, 16).encoded);
        assert!(!session.mouse_reports(true, &[(click, 1)], 8, 16).encoded);

        // XTSHIFTESCAPE enabled (CSI > 1 s): Shift+mouse is captured and broadcast.
        session.output(b"\x1b[>1s");
        let ev = rx
            .try_recv()
            .expect("XTSHIFTESCAPE enable must broadcast SessionEvent");
        assert!(ev.mouse_enabled);
        assert!(ev.mouse_shift_capture);
        assert!(session.mouse_reports(true, &[(click, 1)], 8, 16).encoded);

        // XTSHIFTESCAPE disabled (CSI > 0 s): Shift bypasses reporting again.
        session.output(b"\x1b[>0s");
        let ev = rx
            .try_recv()
            .expect("XTSHIFTESCAPE disable must broadcast SessionEvent");
        assert!(ev.mouse_enabled);
        assert!(!ev.mouse_shift_capture);
        assert!(!session.mouse_reports(true, &[(click, 1)], 8, 16).encoded);

        session.close();
    }

    #[test]
    fn utf8_locale_normalizes_bare_macos_lc_ctype_and_preserves_full_locales() {
        // Explicit full UTF-8 locale is preserved untouched.
        assert!(utf8_locale_env(None, None, Some("zh_CN.UTF-8".into())).is_empty());
        assert!(
            utf8_locale_env(None, Some("zh_CN.UTF-8".into()), Some("zh_CN.UTF-8".into()))
                .is_empty()
        );
        // Bare macOS GUI `LC_CTYPE=UTF-8` with no `LANG` is normalized to full UTF-8.
        assert_eq!(
            utf8_locale_env(None, Some("UTF-8".into()), None),
            vec![
                ("LC_CTYPE", "en_US.UTF-8".into()),
                ("LANG", "en_US.UTF-8".into()),
            ]
        );
        // Bare `LC_CTYPE=UTF-8` alongside explicit `LANG=zh_CN.UTF-8` inherits `LANG`.
        assert_eq!(
            utf8_locale_env(None, Some("UTF-8".into()), Some("zh_CN.UTF-8".into())),
            vec![("LC_CTYPE", "zh_CN.UTF-8".into())]
        );
        // Legacy `C` locale is upgraded to `en_US.UTF-8`.
        assert_eq!(
            utf8_locale_env(Some("C".into()), None, Some("C".into())),
            vec![
                ("LC_ALL", "en_US.UTF-8".into()),
                ("LANG", "en_US.UTF-8".into()),
            ]
        );
    }
}
