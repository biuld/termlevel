//! `FilesService` gRPC implementation, including stream-scoped directory and
//! open-file watchers whose OS handles are released immediately on disconnect.

use super::WorkspaceHost;
use crate::files::{self, Files};
use std::{pin::Pin, sync::Arc};
use termlevel_protocol::pb::{
    AbsoluteBytesRequest, AbsolutePathRequest, DirWatchCommand, DirWatchEvent, DirWatchNotes,
    DirectoryListing, FileBytes, FileEntry, FileText, FileWatchCommand, FileWatchEvent,
    FilesBytesRequest, FilesListRequest, FilesPathRequest, FilesRelativeRequest,
    FilesSaveAbsoluteRequest, FilesSaveRequest, StringList, StringValue, WatchNote,
    dir_watch_event::Payload as DirPayload, file_watch_event::Payload as FilePayload,
    files_service_server::FilesService,
};
use tokio::sync::mpsc;
use tokio_stream::{Stream, StreamExt, wrappers::UnboundedReceiverStream};
use tonic::{Request, Response, Status, Streaming};

pub(super) struct FilesSvc(pub(super) Arc<WorkspaceHost>);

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

fn to_pb_listing(listing: files::DirectoryListing) -> DirectoryListing {
    DirectoryListing {
        entries: listing
            .entries
            .into_iter()
            .map(|e| FileEntry {
                name: e.name,
                kind: e.kind,
                hidden: e.hidden,
            })
            .collect(),
        truncated: listing.truncated,
        unreadable: listing.unreadable,
    }
}

fn to_pb_file_text(file: files::FileText) -> FileText {
    FileText {
        text: file.text,
        binary: file.binary,
        truncated: file.truncated,
        lossy: file.lossy,
        bytes: file.bytes,
        modified_ms: file.modified_ms,
    }
}

fn to_pb_note(note: files::WatchNote) -> WatchNote {
    WatchNote {
        directory: note.directory,
        message: note.message,
    }
}

fn to_status(error: String) -> Status {
    Status::failed_precondition(error)
}

#[tonic::async_trait]
impl FilesService for FilesSvc {
    async fn list(
        &self,
        req: Request<FilesListRequest>,
    ) -> Result<Response<DirectoryListing>, Status> {
        let req = req.into_inner();
        let listing = Files::list(req.root, req.directory)
            .await
            .map_err(to_status)?;
        Ok(Response::new(to_pb_listing(listing)))
    }

    async fn read(&self, req: Request<FilesPathRequest>) -> Result<Response<FileText>, Status> {
        let req = req.into_inner();
        let text = Files::read(req.root, req.path).await.map_err(to_status)?;
        Ok(Response::new(to_pb_file_text(text)))
    }

    async fn read_absolute(
        &self,
        req: Request<AbsolutePathRequest>,
    ) -> Result<Response<FileText>, Status> {
        let text = Files::read_absolute(req.into_inner().path)
            .await
            .map_err(to_status)?;
        Ok(Response::new(to_pb_file_text(text)))
    }

    async fn read_bytes(
        &self,
        req: Request<FilesBytesRequest>,
    ) -> Result<Response<FileBytes>, Status> {
        let req = req.into_inner();
        let file = Files::read_bytes(req.root, req.path, req.max_bytes)
            .await
            .map_err(to_status)?;
        Ok(Response::new(FileBytes {
            data: file.data,
            mime: file.mime,
            bytes: file.bytes,
            modified_ms: file.modified_ms,
        }))
    }

    async fn read_bytes_absolute(
        &self,
        req: Request<AbsoluteBytesRequest>,
    ) -> Result<Response<FileBytes>, Status> {
        let req = req.into_inner();
        let file = Files::read_bytes_absolute(req.path, req.max_bytes)
            .await
            .map_err(to_status)?;
        Ok(Response::new(FileBytes {
            data: file.data,
            mime: file.mime,
            bytes: file.bytes,
            modified_ms: file.modified_ms,
        }))
    }

    async fn save(&self, req: Request<FilesSaveRequest>) -> Result<Response<FileText>, Status> {
        let req = req.into_inner();
        let mut saved = Files::save(req.root, req.path, req.text, req.modified_ms, req.bytes)
            .await
            .map_err(to_status)?;
        // Avoid echoing up to 2 MiB of saved text back over the wire; callers
        // already hold the buffer and only need updated metadata.
        saved.text.clear();
        Ok(Response::new(to_pb_file_text(saved)))
    }

    async fn save_absolute(
        &self,
        req: Request<FilesSaveAbsoluteRequest>,
    ) -> Result<Response<FileText>, Status> {
        let req = req.into_inner();
        let mut saved = Files::save_absolute(req.path, req.text, req.modified_ms, req.bytes)
            .await
            .map_err(to_status)?;
        saved.text.clear();
        Ok(Response::new(to_pb_file_text(saved)))
    }

    async fn absolute(
        &self,
        req: Request<FilesPathRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = Files::absolute(req.root, req.path)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn relative(
        &self,
        req: Request<FilesRelativeRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = Files::relative(req.root, req.absolute)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn resolve_regular_file(
        &self,
        req: Request<FilesPathRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = Files::resolve_regular_file(req.root, req.path)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn resolve_absolute_file(
        &self,
        req: Request<AbsolutePathRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let value = Files::resolve_absolute_file(req.into_inner().path)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn terminal_directory(
        &self,
        req: Request<FilesPathRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = Files::terminal_directory(req.root, req.path)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    type WatchDirsStream = Pin<Box<dyn Stream<Item = Result<DirWatchEvent, Status>> + Send>>;

    async fn watch_dirs(
        &self,
        req: Request<Streaming<DirWatchCommand>>,
    ) -> Result<Response<Self::WatchDirsStream>, Status> {
        let mut inbound = req.into_inner();
        let host = self.0.clone();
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

        Ok(Response::new(Box::pin(UnboundedReceiverStream::new(rx))))
    }

    type WatchFilesStream = Pin<Box<dyn Stream<Item = Result<FileWatchEvent, Status>> + Send>>;

    async fn watch_files(
        &self,
        req: Request<Streaming<FileWatchCommand>>,
    ) -> Result<Response<Self::WatchFilesStream>, Status> {
        let mut inbound = req.into_inner();
        let host = self.0.clone();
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

        Ok(Response::new(Box::pin(UnboundedReceiverStream::new(rx))))
    }
}
