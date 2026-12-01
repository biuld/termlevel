//! Bidirectional gRPC `WatchDirs` and `WatchFiles` resources built on top of
//! `watch::BidiWatchRegistry`.
//!
//! Dropping or closing a subscription tears down its gRPC stream, causing
//! `termleveld` to drop the underlying OS watcher immediately.

use super::{BidiResource, BidiWatchRegistry, SetBuffer, WatchQueue, lock};
use crate::{
    core_client::{RpcChannel, transport::files_client},
    files::WatchNote,
};
use std::{
    collections::HashMap,
    future::Future,
    pin::Pin,
    sync::{Arc, Mutex, OnceLock},
};
use termlevel_protocol::pb::{
    DirWatchCommand, FileWatchCommand, dir_watch_event::Payload as DirPayload,
    file_watch_event::Payload as FilePayload,
};
use tokio::{
    sync::{mpsc, oneshot},
    task::JoinHandle,
};
use tokio_stream::{StreamExt, wrappers::UnboundedReceiverStream};

struct DirWatchResource;

impl BidiResource for DirWatchResource {
    type Spec = (String, Vec<String>);
    type Command = DirWatchCommand;
    type Ack = Vec<WatchNote>;
    type Buffer = SetBuffer;

    const LABEL: &'static str = "Directory watch";

    fn build_command(request_id: u64, (root, directories): Self::Spec) -> Self::Command {
        DirWatchCommand {
            request_id,
            root,
            directories,
        }
    }

    fn open_stream(
        channel: RpcChannel,
        cmd_rx: mpsc::UnboundedReceiver<Self::Command>,
        pending_acks: Arc<Mutex<HashMap<u64, oneshot::Sender<Self::Ack>>>>,
        queue: Arc<WatchQueue<Self::Buffer>>,
    ) -> Pin<Box<dyn Future<Output = Result<JoinHandle<()>, String>> + Send>> {
        Box::pin(async move {
            let resp = files_client(channel)
                .watch_dirs(UnboundedReceiverStream::new(cmd_rx))
                .await
                .map_err(|e| e.message().to_owned())?;
            let mut inbound = resp.into_inner();
            Ok(tokio::spawn(async move {
                while let Some(Ok(event)) = inbound.next().await {
                    match event.payload {
                        Some(DirPayload::Ack(ack)) => {
                            let notes = ack
                                .notes
                                .into_iter()
                                .map(|n| WatchNote {
                                    directory: n.directory,
                                    message: n.message,
                                })
                                .collect();
                            if let Some(tx) = lock(&pending_acks).remove(&ack.request_id) {
                                let _ = tx.send(notes);
                            }
                        }
                        Some(DirPayload::Changed(list)) if !list.values.is_empty() => {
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

struct FileWatchResource;

impl BidiResource for FileWatchResource {
    type Spec = (String, Vec<String>);
    type Command = FileWatchCommand;
    type Ack = ();
    type Buffer = SetBuffer;

    const LABEL: &'static str = "File watch";

    fn build_command(request_id: u64, (root, paths): Self::Spec) -> Self::Command {
        FileWatchCommand {
            request_id,
            root,
            paths,
        }
    }

    fn open_stream(
        channel: RpcChannel,
        cmd_rx: mpsc::UnboundedReceiver<Self::Command>,
        pending_acks: Arc<Mutex<HashMap<u64, oneshot::Sender<Self::Ack>>>>,
        queue: Arc<WatchQueue<Self::Buffer>>,
    ) -> Pin<Box<dyn Future<Output = Result<JoinHandle<()>, String>> + Send>> {
        Box::pin(async move {
            let resp = files_client(channel)
                .watch_files(UnboundedReceiverStream::new(cmd_rx))
                .await
                .map_err(|e| e.message().to_owned())?;
            let mut inbound = resp.into_inner();
            Ok(tokio::spawn(async move {
                while let Some(Ok(event)) = inbound.next().await {
                    match event.payload {
                        Some(FilePayload::AckRequestId(ack_id)) => {
                            if let Some(tx) = lock(&pending_acks).remove(&ack_id) {
                                let _ = tx.send(());
                            }
                        }
                        Some(FilePayload::Changed(list)) if !list.values.is_empty() => {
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

static DIR_WATCHES: OnceLock<BidiWatchRegistry<DirWatchResource>> = OnceLock::new();
static FILE_WATCHES: OnceLock<BidiWatchRegistry<FileWatchResource>> = OnceLock::new();

fn dirs() -> &'static BidiWatchRegistry<DirWatchResource> {
    DIR_WATCHES.get_or_init(BidiWatchRegistry::default)
}

fn files() -> &'static BidiWatchRegistry<FileWatchResource> {
    FILE_WATCHES.get_or_init(BidiWatchRegistry::default)
}

pub(crate) fn dir_open(host_id: Option<String>) -> u32 {
    dirs().open(host_id)
}

pub(crate) fn dir_close(id: u32) {
    dirs().close(id);
}

pub(crate) async fn dir_set(
    id: u32,
    root: String,
    directories: Vec<String>,
) -> Result<Vec<WatchNote>, String> {
    dirs().set(id, (root, directories)).await
}

pub(crate) async fn dir_next(id: u32) -> Result<Vec<String>, String> {
    dirs().next(id).await
}

pub(crate) fn file_open(host_id: Option<String>) -> u32 {
    files().open(host_id)
}

pub(crate) fn file_close(id: u32) {
    files().close(id);
}

pub(crate) async fn file_set(id: u32, root: String, paths: Vec<String>) -> Result<(), String> {
    files().set(id, (root, paths)).await
}

pub(crate) async fn file_next(id: u32) -> Result<Vec<String>, String> {
    files().next(id).await
}
