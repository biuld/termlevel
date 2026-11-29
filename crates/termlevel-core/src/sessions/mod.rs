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
    SemanticPromptKind, SemanticPromptReport,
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
#[cfg(target_os = "macos")]
mod job_control;
pub mod manager;
mod osc;
mod program_status;
mod pty;
mod status;

use input_queue::InputQueue;
pub use manager::{SessionManager, default_shell, expand_home, home_directory};
use status::{
    AgentSource, STATUS_RECORD_LIMIT, StatusRecord, StatusState, aggregate, blocked_label,
    clean_status_text, clear_status_subtree, is_agent_app, progress_name, record_activity,
    result_state,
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
    status: Mutex<StatusState>,
    control: Mutex<Control>,
    notifications: Arc<NotificationStore>,
    closed: AtomicBool,
    close_wake: (Mutex<bool>, Condvar),
    workers: Mutex<Vec<thread::JoinHandle<()>>>,
}

impl Session {
    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }

    /// Increment revision, wake all `WatchViewport` streams, and broadcast metadata event.
    pub fn bump_revision(&self) {
        if self.is_closed() {
            return;
        }
        let revision = self.revision.fetch_add(1, Ordering::AcqRel) + 1;
        self.notify.notify_waiters();
        let (render_held, mouse_enabled) = {
            let emu = self.emulator.lock().unwrap();
            (emu.render_held(), emu.mouse_enabled())
        };
        let info = self.info();
        let _ = self.events_tx.send(SessionEvent {
            session_id: info.id.clone(),
            revision,
            bells: self.bells.load(Ordering::Acquire),
            input_epoch: self.input_epoch.load(Ordering::Acquire),
            check_images: self.check_images.load(Ordering::Acquire),
            render_held,
            mouse_enabled,
            removed: false,
            info: Some(info),
        });
    }

    pub fn notify_input(&self) {
        self.input_epoch.fetch_add(1, Ordering::Release);
        self.notify.notify_waiters();
    }
}
