//! Per-task progress/cancellation context and staged terminal path injection.

use super::{
    manager::manager,
    scan::shell_escape_paths,
    types::{PromptDecision, TransferPrompt},
};
use crate::core_client::{
    client_for_session, session_client, timeout::INTERACTIVE_RPC_TIMEOUT,
};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};
use termlevel_protocol::pb::{
    DragDropRequest, InputCommand, PasteCommand, PasteKind,
    input_command::Payload as InputPayload,
};
use tokio::sync::oneshot;

#[derive(Clone)]
pub(crate) struct TaskContext {
    pub(super) id: String,
    pub(super) cancel: Arc<AtomicBool>,
}

impl TaskContext {
    pub(crate) fn id(&self) -> &str {
        &self.id
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::Acquire)
    }

    pub(crate) fn check_cancelled(&self) -> Result<(), String> {
        if self.is_cancelled() {
            Err("Cancelled.".into())
        } else {
            Ok(())
        }
    }

    pub(crate) fn set_totals(&self, files_total: u32, bytes_total: u64) {
        manager().update(&self.id, true, |task| {
            task.snapshot.files_total = files_total;
            task.snapshot.bytes_total = bytes_total;
        });
    }

    pub(crate) fn set_running(&self) {
        manager().update(&self.id, true, |task| {
            task.snapshot.status = "running".into();
            task.snapshot.pending_prompt = None;
            task.started_at = Instant::now();
        });
    }

    pub(crate) fn set_current_file(&self, name: &str) {
        manager().update(&self.id, false, |task| {
            task.snapshot.current_file = Some(name.to_owned());
        });
    }

    pub(crate) fn add_bytes_done(&self, delta: u64) {
        manager().update(&self.id, false, |task| {
            task.snapshot.bytes_done = task.snapshot.bytes_done.saturating_add(delta);
            let elapsed = task.started_at.elapsed().as_secs_f64();
            if elapsed >= 0.1 {
                task.snapshot.bytes_per_sec = (task.snapshot.bytes_done as f64 / elapsed) as u64;
            }
        });
    }

    pub(crate) fn inc_files_done(&self) {
        manager().update(&self.id, true, |task| {
            task.snapshot.files_done = task.snapshot.files_done.saturating_add(1);
        });
    }

    pub(crate) fn inc_files_skipped(&self, skipped_bytes: u64) {
        manager().update(&self.id, true, |task| {
            task.snapshot.files_skipped = task.snapshot.files_skipped.saturating_add(1);
            task.snapshot.bytes_done = task.snapshot.bytes_done.saturating_add(skipped_bytes);
        });
    }

    pub(crate) async fn await_prompt(
        &self,
        prompt: TransferPrompt,
    ) -> Result<PromptDecision, String> {
        self.check_cancelled()?;
        let (tx, rx) = oneshot::channel();
        manager().update(&self.id, true, |task| {
            task.snapshot.status = "awaiting_confirm".into();
            task.snapshot.pending_prompt = Some(prompt);
            task.prompt_tx = Some(tx);
        });
        match rx.await {
            Ok(decision) => {
                manager().update(&self.id, true, |task| {
                    task.snapshot.pending_prompt = None;
                });
                Ok(decision)
            }
            Err(_) => Err("Cancelled.".into()),
        }
    }
}

pub(crate) async fn inject_staged_paths(session_id: &str, staged_paths: &[String]) {
    if staged_paths.is_empty() {
        return;
    }
    let Ok((client, raw_id)) = client_for_session(session_id) else {
        return;
    };
    let uris: Vec<String> = staged_paths
        .iter()
        .filter_map(|p| url::Url::from_file_path(p).ok().map(|u| u.to_string()))
        .collect();
    if uris.len() == staged_paths.len()
        && let Ok((ch, _)) = client.workspace_channel_async().await
    {
        let req = DragDropRequest {
            session_id: raw_id.clone(),
            uris,
        };
        let accepted = tokio::time::timeout(INTERACTIVE_RPC_TIMEOUT, async move {
            session_client(ch)
                .drag_drop(req)
                .await
                .is_ok_and(|r| r.into_inner().value)
        })
        .await
        .unwrap_or(false);
        if accepted {
            return;
        }
    }
    let escaped = shell_escape_paths(staged_paths);
    client.send_input_live(InputCommand {
        session_id: raw_id,
        payload: Some(InputPayload::Paste(PasteCommand {
            text: escaped,
            kind: PasteKind::Text as i32,
        })),
    });
}
