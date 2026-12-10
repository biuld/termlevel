//! Global transfer task registry, cancellation/prompt coordination, and watch
//! fan-out to TSX.

use super::{
    context::{TaskContext, inject_staged_paths},
    download::run_download,
    scan::normalize_local_inputs,
    staging::{run_stage_bytes_upload, run_terminal_drop_upload},
    types::{PromptDecision, RetrySpec, TransferTaskSnapshot},
    upload::run_workspace_upload,
};
use crate::core_client::{normalize_host_id, shared_runtime};
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::{Notify, oneshot};

const MAX_RETAINED_TASKS: usize = 24;
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(100);

static NEXT_TASK_ID: AtomicU64 = AtomicU64::new(1);
static NEXT_WATCH_ID: AtomicU32 = AtomicU32::new(1);

pub(super) struct ManagedTask {
    pub(super) snapshot: TransferTaskSnapshot,
    cancel: Arc<AtomicBool>,
    pub(super) prompt_tx: Option<oneshot::Sender<PromptDecision>>,
    retry: Option<RetrySpec>,
    pub(super) started_at: Instant,
    last_emit: Instant,
}

struct WatcherSlot {
    notify: Arc<Notify>,
    dirty: AtomicBool,
    closed: AtomicBool,
}

pub(crate) struct TransferManager {
    tasks: Mutex<Vec<ManagedTask>>,
    watchers: Mutex<HashMap<u32, Arc<WatcherSlot>>>,
}

pub(crate) fn manager() -> &'static TransferManager {
    static MANAGER: OnceLock<TransferManager> = OnceLock::new();
    MANAGER.get_or_init(|| TransferManager {
        tasks: Mutex::new(Vec::new()),
        watchers: Mutex::new(HashMap::new()),
    })
}

impl TransferManager {
    pub(crate) fn snapshots(&self) -> Vec<TransferTaskSnapshot> {
        self.tasks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .map(|t| t.snapshot.clone())
            .collect()
    }

    pub(crate) fn watch_open(&self) -> u32 {
        let id = NEXT_WATCH_ID.fetch_add(1, Ordering::Relaxed);
        let slot = Arc::new(WatcherSlot {
            notify: Arc::new(Notify::new()),
            dirty: AtomicBool::new(true),
            closed: AtomicBool::new(false),
        });
        self.watchers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, slot);
        id
    }

    pub(crate) async fn watch_next(&self, id: u32) -> Result<Vec<TransferTaskSnapshot>, String> {
        let slot = self
            .watchers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&id)
            .cloned();
        let Some(slot) = slot else {
            return Ok(Vec::new());
        };
        loop {
            if slot.closed.load(Ordering::Acquire) {
                return Ok(Vec::new());
            }
            if slot.dirty.swap(false, Ordering::AcqRel) {
                return Ok(self.snapshots());
            }
            slot.notify.notified().await;
        }
    }

    pub(crate) fn watch_close(&self, id: u32) {
        if let Some(slot) = self
            .watchers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id)
        {
            slot.closed.store(true, Ordering::Release);
            slot.notify.notify_waiters();
        }
    }

    fn notify_watchers(&self) {
        let watchers: Vec<Arc<WatcherSlot>> = self
            .watchers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .cloned()
            .collect();
        for slot in watchers {
            slot.dirty.store(true, Ordering::Release);
            slot.notify.notify_waiters();
        }
    }

    pub(super) fn update(&self, id: &str, force_emit: bool, f: impl FnOnce(&mut ManagedTask)) {
        let should_emit = {
            let mut tasks = self.tasks.lock().unwrap_or_else(|e| e.into_inner());
            let Some(task) = tasks.iter_mut().find(|t| t.snapshot.id == id) else {
                return;
            };
            f(task);
            let now = Instant::now();
            if force_emit || now.duration_since(task.last_emit) >= PROGRESS_EMIT_INTERVAL {
                task.last_emit = now;
                true
            } else {
                false
            }
        };
        if should_emit {
            self.notify_watchers();
        }
    }

    fn register_task(
        &self,
        direction: &str,
        kind: &str,
        host_id: &str,
        label: String,
        target_label: String,
        retry: Option<RetrySpec>,
    ) -> TaskContext {
        let id = format!("xfer-{}", NEXT_TASK_ID.fetch_add(1, Ordering::Relaxed));
        let cancel = Arc::new(AtomicBool::new(false));
        let now = Instant::now();
        let created_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let can_retry = retry.is_some();
        let entry = ManagedTask {
            snapshot: TransferTaskSnapshot {
                id: id.clone(),
                direction: direction.to_owned(),
                kind: kind.to_owned(),
                host_id: host_id.to_owned(),
                label,
                target_label,
                status: "scanning".into(),
                files_total: 0,
                files_done: 0,
                files_skipped: 0,
                bytes_total: 0,
                bytes_done: 0,
                bytes_per_sec: 0,
                current_file: None,
                error: None,
                local_reveal_path: None,
                staged_remote_paths: Vec::new(),
                pending_prompt: None,
                can_retry,
                created_at,
            },
            cancel: cancel.clone(),
            prompt_tx: None,
            retry,
            started_at: now,
            last_emit: now,
        };
        {
            let mut tasks = self.tasks.lock().unwrap_or_else(|e| e.into_inner());
            tasks.insert(0, entry);
            prune_finished(&mut tasks);
        }
        self.notify_watchers();
        TaskContext { id, cancel }
    }

    fn finish_ok(
        &self,
        id: &str,
        local_reveal_path: Option<String>,
        staged_remote_paths: Vec<String>,
    ) {
        self.update(id, true, |task| {
            task.snapshot.status = "completed".into();
            task.snapshot.bytes_done = task.snapshot.bytes_total.max(task.snapshot.bytes_done);
            task.snapshot.bytes_per_sec = 0;
            task.snapshot.current_file = None;
            task.snapshot.pending_prompt = None;
            task.snapshot.local_reveal_path = local_reveal_path;
            task.snapshot.staged_remote_paths = staged_remote_paths;
            task.prompt_tx = None;
        });
    }

    fn finish_err(&self, id: &str, cancelled: bool, err: String) {
        self.update(id, true, |task| {
            task.snapshot.status = if cancelled { "cancelled" } else { "failed" }.into();
            task.snapshot.bytes_per_sec = 0;
            task.snapshot.current_file = None;
            task.snapshot.pending_prompt = None;
            task.snapshot.error = if cancelled { None } else { Some(err) };
            task.prompt_tx = None;
        });
    }

    pub(crate) fn start_workspace_upload(
        &self,
        host_id: Option<String>,
        root: String,
        target_dir: String,
        local_paths: Vec<String>,
    ) -> Result<String, String> {
        let host = normalize_host_id(host_id.as_deref()).to_owned();
        let normalized = normalize_local_inputs(&local_paths)?;
        let label = summarize_local_paths(&normalized);
        let target_label = if target_dir.is_empty() {
            root.rsplit('/').next().unwrap_or(&root).to_owned()
        } else {
            target_dir.clone()
        };
        let retry = Some(RetrySpec::WorkspaceUpload {
            host_id: host.clone(),
            root: root.clone(),
            target_dir: target_dir.clone(),
            local_paths: local_paths.clone(),
        });
        let ctx = self.register_task("upload", "workspace", &host, label, target_label, retry);
        let task_id = ctx.id().to_owned();
        shared_runtime().spawn(async move {
            let res = run_workspace_upload(ctx.clone(), host, root, target_dir, local_paths).await;
            match res {
                Ok(()) => manager().finish_ok(ctx.id(), None, Vec::new()),
                Err(err) => {
                    manager().finish_err(ctx.id(), ctx.is_cancelled() || err == "Cancelled.", err)
                }
            }
        });
        Ok(task_id)
    }

    pub(crate) fn start_terminal_drop(
        &self,
        host_id: Option<String>,
        session_id: String,
        local_paths: Vec<String>,
    ) -> Result<String, String> {
        let host = normalize_host_id(host_id.as_deref()).to_owned();
        let normalized = normalize_local_inputs(&local_paths)?;
        let label = summarize_local_paths(&normalized);
        let retry = Some(RetrySpec::TerminalDrop {
            host_id: host.clone(),
            session_id: session_id.clone(),
            local_paths: local_paths.clone(),
        });
        let ctx = self.register_task(
            "upload",
            "terminal_drop",
            &host,
            label,
            "Temporary uploads".into(),
            retry,
        );
        let task_id = ctx.id().to_owned();
        shared_runtime().spawn(async move {
            let res = run_terminal_drop_upload(ctx.clone(), host, local_paths).await;
            match res {
                Ok(staged) => {
                    inject_staged_paths(&session_id, &staged).await;
                    manager().finish_ok(ctx.id(), None, staged);
                }
                Err(err) => {
                    manager().finish_err(ctx.id(), ctx.is_cancelled() || err == "Cancelled.", err)
                }
            }
        });
        Ok(task_id)
    }

    pub(crate) fn start_clipboard_image_paste(
        &self,
        host_id: String,
        session_id: String,
        png_bytes: Vec<u8>,
    ) -> String {
        let host_id = normalize_host_id(Some(&host_id)).to_owned();
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let filename = format!("clipboard-{ts}.png");
        let ctx = self.register_task(
            "upload",
            "terminal_paste",
            &host_id,
            filename.clone(),
            "Temporary uploads".into(),
            None,
        );
        let task_id = ctx.id().to_owned();
        shared_runtime().spawn(async move {
            let res = run_stage_bytes_upload(ctx.clone(), host_id, filename, png_bytes).await;
            match res {
                Ok(staged_path) => {
                    let paths = vec![staged_path];
                    inject_staged_paths(&session_id, &paths).await;
                    manager().finish_ok(ctx.id(), None, paths);
                }
                Err(err) => manager().finish_err(ctx.id(), ctx.is_cancelled(), err),
            }
        });
        task_id
    }

    pub(crate) fn start_download(
        &self,
        host_id: Option<String>,
        root: String,
        remote_path: String,
        local_dest: String,
        is_dir: bool,
    ) -> Result<String, String> {
        let host = normalize_host_id(host_id.as_deref()).to_owned();
        let label = remote_path
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("download")
            .to_owned();
        let target_label = local_dest
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .unwrap_or(&local_dest)
            .to_owned();
        let retry = Some(RetrySpec::Download {
            host_id: host.clone(),
            root: root.clone(),
            remote_path: remote_path.clone(),
            local_dest: local_dest.clone(),
            is_dir,
        });
        let ctx = self.register_task("download", "workspace", &host, label, target_label, retry);
        let task_id = ctx.id().to_owned();
        shared_runtime().spawn(async move {
            let res = run_download(ctx.clone(), host, root, remote_path, local_dest, is_dir).await;
            match res {
                Ok(local_path) => manager().finish_ok(ctx.id(), Some(local_path), Vec::new()),
                Err(err) => {
                    manager().finish_err(ctx.id(), ctx.is_cancelled() || err == "Cancelled.", err)
                }
            }
        });
        Ok(task_id)
    }

    pub(crate) fn resolve_prompt(
        &self,
        task_id: &str,
        decision: PromptDecision,
    ) -> Result<(), String> {
        let sender = {
            let mut tasks = self.tasks.lock().unwrap_or_else(|e| e.into_inner());
            let task = tasks
                .iter_mut()
                .find(|t| t.snapshot.id == task_id)
                .ok_or_else(|| "Transfer task not found.".to_owned())?;
            if decision == PromptDecision::Cancel {
                task.cancel.store(true, Ordering::Release);
            }
            task.prompt_tx.take()
        };
        if let Some(tx) = sender {
            let _ = tx.send(decision);
        }
        self.notify_watchers();
        Ok(())
    }

    pub(crate) fn cancel(&self, task_id: &str) {
        let sender = {
            let mut tasks = self.tasks.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(task) = tasks.iter_mut().find(|t| t.snapshot.id == task_id) {
                task.cancel.store(true, Ordering::Release);
                task.prompt_tx.take()
            } else {
                None
            }
        };
        if let Some(tx) = sender {
            let _ = tx.send(PromptDecision::Cancel);
        }
        self.notify_watchers();
    }

    pub(crate) fn retry(&self, task_id: &str) -> Result<String, String> {
        let spec = {
            let tasks = self.tasks.lock().unwrap_or_else(|e| e.into_inner());
            tasks
                .iter()
                .find(|t| t.snapshot.id == task_id)
                .and_then(|t| t.retry.clone())
                .ok_or_else(|| "This transfer cannot be retried.".to_owned())?
        };
        self.dismiss(task_id);
        match spec {
            RetrySpec::WorkspaceUpload {
                host_id,
                root,
                target_dir,
                local_paths,
            } => self.start_workspace_upload(Some(host_id), root, target_dir, local_paths),
            RetrySpec::TerminalDrop {
                host_id,
                session_id,
                local_paths,
            } => self.start_terminal_drop(Some(host_id), session_id, local_paths),
            RetrySpec::Download {
                host_id,
                root,
                remote_path,
                local_dest,
                is_dir,
            } => self.start_download(Some(host_id), root, remote_path, local_dest, is_dir),
        }
    }

    pub(crate) fn dismiss(&self, task_id: &str) {
        {
            let mut tasks = self.tasks.lock().unwrap_or_else(|e| e.into_inner());
            tasks.retain(|t| t.snapshot.id != task_id || is_active(&t.snapshot.status));
        }
        self.notify_watchers();
    }

    pub(crate) fn clear_finished(&self) {
        {
            let mut tasks = self.tasks.lock().unwrap_or_else(|e| e.into_inner());
            tasks.retain(|t| is_active(&t.snapshot.status));
        }
        self.notify_watchers();
    }
}

fn is_active(status: &str) -> bool {
    matches!(status, "scanning" | "awaiting_confirm" | "running")
}

fn prune_finished(tasks: &mut Vec<ManagedTask>) {
    while tasks.len() > MAX_RETAINED_TASKS {
        if let Some(pos) = tasks.iter().rposition(|t| !is_active(&t.snapshot.status)) {
            tasks.remove(pos);
        } else {
            break;
        }
    }
}

fn summarize_local_paths(paths: &[std::path::PathBuf]) -> String {
    let first = paths
        .first()
        .and_then(|p| p.file_name())
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "files".to_owned());
    if paths.len() <= 1 {
        first
    } else {
        format!("{first} + {} more", paths.len() - 1)
    }
}
