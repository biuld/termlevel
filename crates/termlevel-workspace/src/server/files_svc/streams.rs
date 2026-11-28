//! Streaming RPC helpers for `FilesService` (`WatchDirs`, `WatchFiles`, and
//! chunked `ReadBytesStream`).

use super::{to_pb_note, to_status};
use crate::{
    files::{self, Files},
    server::WorkspaceHost,
};
use std::{pin::Pin, sync::Arc};
use termlevel_protocol::pb::{
    DirWatchCommand, DirWatchEvent, DirWatchNotes, FileBytesChunk, FileWatchCommand,
    FileWatchEvent, StringList, dir_watch_event::Payload as DirPayload,
    file_watch_event::Payload as FilePayload,
};
use tokio::sync::mpsc;
use tokio_stream::{Stream, StreamExt, wrappers::UnboundedReceiverStream};
use tonic::{Status, Streaming};

struct DirWatchGuard(u32);
impl Drop for DirWatchGuard {
    fn drop(&mut self) {
        files::watch::close(self.0);
    }
}

struct FileWatchGuard(u32);
impl Drop for FileWatchGuard {
    fn drop(&mut self) {
        files::file_watch::close(self.0);
    }
}

pub(super) fn pipe_bytes_stream(
    mut rx: mpsc::UnboundedReceiver<Result<files::FileBytesChunk, String>>,
) -> Pin<Box<dyn Stream<Item = Result<FileBytesChunk, Status>> + Send>> {
    let (tx, out_rx) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Some(item) = rx.recv().await {
            let mapped = match item {
                Ok(chunk) => Ok(FileBytesChunk {
                    data: chunk.data,
                    mime: chunk.mime,
                    total_bytes: chunk.total_bytes,
                    modified_ms: chunk.modified_ms,
                    eof: chunk.eof,
                }),
                Err(error) => Err(to_status(error)),
            };
            if tx.send(mapped).is_err() {
                break;
            }
        }
    });
    Box::pin(UnboundedReceiverStream::new(out_rx))
}

pub(super) fn watch_dirs(
    host: Arc<WorkspaceHost>,
    mut inbound: Streaming<DirWatchCommand>,
) -> Pin<Box<dyn Stream<Item = Result<DirWatchEvent, Status>> + Send>> {
    let watch_id = files::watch::open();
    let (tx, rx) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let _guard = DirWatchGuard(watch_id);
        loop {
            tokio::select! {
                biased;
                () = host.stopped() => break,
                () = tx.closed() => break,
                cmd = inbound.next() => {
                    match cmd {
                        Some(Ok(cmd)) => {
                            let notes = Files::watch_set(watch_id, cmd.root, cmd.directories)
                                .await
                                .unwrap_or_default()
                                .into_iter()
                                .map(to_pb_note)
                                .collect();
                            let event = DirWatchEvent {
                                payload: Some(DirPayload::Ack(DirWatchNotes {
                                    request_id: cmd.request_id,
                                    notes,
                                })),
                            };
                            if tx.send(Ok(event)).is_err() {
                                break;
                            }
                        }
                        Some(Err(_)) | None => break,
                    }
                }
                changed = files::watch::next(watch_id) => {
                    if changed.is_empty() {
                        break;
                    }
                    let event = DirWatchEvent {
                        payload: Some(DirPayload::Changed(StringList { values: changed })),
                    };
                    if tx.send(Ok(event)).is_err() {
                        break;
                    }
                }
            }
        }
    });
    Box::pin(UnboundedReceiverStream::new(rx))
}

pub(super) fn watch_files(
    host: Arc<WorkspaceHost>,
    mut inbound: Streaming<FileWatchCommand>,
) -> Pin<Box<dyn Stream<Item = Result<FileWatchEvent, Status>> + Send>> {
    let watch_id = files::file_watch::open();
    let (tx, rx) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let _guard = FileWatchGuard(watch_id);
        loop {
            tokio::select! {
                biased;
                () = host.stopped() => break,
                () = tx.closed() => break,
                cmd = inbound.next() => {
                    match cmd {
                        Some(Ok(cmd)) => {
                            let _ = Files::file_watch_set(watch_id, cmd.root, cmd.paths).await;
                            let event = FileWatchEvent {
                                payload: Some(FilePayload::AckRequestId(cmd.request_id)),
                            };
                            if tx.send(Ok(event)).is_err() {
                                break;
                            }
                        }
                        Some(Err(_)) | None => break,
                    }
                }
                changed = files::file_watch::next(watch_id) => {
                    if changed.is_empty() {
                        break;
                    }
                    let event = FileWatchEvent {
                        payload: Some(FilePayload::Changed(StringList { values: changed })),
                    };
                    if tx.send(Ok(event)).is_err() {
                        break;
                    }
                }
            }
        }
    });
    Box::pin(UnboundedReceiverStream::new(rx))
}
