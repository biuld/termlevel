//! Bidirectional gRPC `WatchWorktrees` resource built on `watch::BidiWatchRegistry`.
//!
//! Closing a subscription tears down its gRPC stream, releasing the server-side
//! `.git/worktrees` watcher immediately.

use super::{BidiResource, BidiWatchRegistry, SetBuffer, WatchQueue, lock};
use crate::core_client::{RpcChannel, transport::git_client};
use std::{
    collections::HashMap,
    future::Future,
    pin::Pin,
    sync::{Arc, Mutex, OnceLock},
};
use termlevel_protocol::pb::{
    WorktreeWatchCommand, worktree_watch_event::Payload as WorktreeWatchPayload,
};
use tokio::{
    sync::{mpsc, oneshot},
    task::JoinHandle,
};
use tokio_stream::{StreamExt, wrappers::UnboundedReceiverStream};

struct WorktreeWatchResource;

impl BidiResource for WorktreeWatchResource {
    type Spec = String;
    type Command = WorktreeWatchCommand;
    type Ack = ();
    type Buffer = SetBuffer;

    const LABEL: &'static str = "Worktree watch";

    fn build_command(request_id: u64, root: Self::Spec) -> Self::Command {
        WorktreeWatchCommand { request_id, root }
    }

    fn open_stream(
        channel: RpcChannel,
        cmd_rx: mpsc::UnboundedReceiver<Self::Command>,
        pending_acks: Arc<Mutex<HashMap<u64, oneshot::Sender<Self::Ack>>>>,
        queue: Arc<WatchQueue<Self::Buffer>>,
    ) -> Pin<Box<dyn Future<Output = Result<JoinHandle<()>, String>> + Send>> {
        Box::pin(async move {
            let resp = git_client(channel)
                .watch_worktrees(UnboundedReceiverStream::new(cmd_rx))
                .await
                .map_err(|e| e.message().to_owned())?;
            let mut inbound = resp.into_inner();
            Ok(tokio::spawn(async move {
                while let Some(Ok(event)) = inbound.next().await {
                    match event.payload {
                        Some(WorktreeWatchPayload::AckRequestId(ack_id)) => {
                            if let Some(tx) = lock(&pending_acks).remove(&ack_id) {
                                let _ = tx.send(());
                            }
                        }
                        Some(WorktreeWatchPayload::Changed(list)) if !list.values.is_empty() => {
                            queue.update(|buf| buf.extend(list.values));
                        }
                        _ => {}
                    }
                }
                lock(&pending_acks).clear();
                queue.close();
            }))
        })
    }
}

static WORKTREE_WATCHES: OnceLock<BidiWatchRegistry<WorktreeWatchResource>> = OnceLock::new();

fn registry() -> &'static BidiWatchRegistry<WorktreeWatchResource> {
    WORKTREE_WATCHES.get_or_init(BidiWatchRegistry::default)
}

pub(crate) fn open(host_id: Option<String>) -> u32 {
    registry().open(host_id)
}

pub(crate) fn close(id: u32) {
    registry().close(id);
}

pub(crate) async fn set(id: u32, root: String) -> Result<(), String> {
    registry().set(id, root).await
}

pub(crate) async fn next(id: u32) -> Result<Vec<String>, String> {
    registry().next(id).await
}
