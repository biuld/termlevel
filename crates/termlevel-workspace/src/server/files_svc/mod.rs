//! `FilesService` gRPC implementation, delegating stream lifecycles to `streams`.

mod streams;

use super::WorkspaceHost;
use crate::files::{self, Files};
use std::{pin::Pin, sync::Arc};
use termlevel_protocol::pb::{
    AbsoluteBytesRequest, AbsolutePathRequest, AbsoluteRangeRequest, DirWatchCommand,
    DirWatchEvent, DirectoryListing, Empty, FileBytes, FileBytesChunk, FileEntry, FileRangeText,
    FileStat, FileText, FileWatchCommand, FileWatchEvent, FilesBytesRequest, FilesCreateRequest,
    FilesDeleteRequest, FilesListRequest, FilesPathRequest, FilesRangeRequest,
    FilesRelativeRequest, FilesRenameRequest, FilesSaveAbsoluteRequest, FilesSaveRequest,
    ProbeLinkPathsReply, ProbeLinkPathsRequest, StringValue, WatchNote,
    files_service_server::FilesService,
};
use tokio_stream::Stream;
use tonic::{Request, Response, Status, Streaming};

pub(super) struct FilesSvc(pub(super) Arc<WorkspaceHost>);

pub(super) fn to_status(error: String) -> Status {
    Status::failed_precondition(error)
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

fn to_pb_stat(stat: files::FileStat) -> FileStat {
    FileStat {
        exists: stat.exists,
        kind: stat.kind,
        bytes: stat.bytes,
        modified_ms: stat.modified_ms,
        readonly: stat.readonly,
    }
}

fn to_pb_range(range: files::FileRangeText) -> FileRangeText {
    FileRangeText {
        text: range.text,
        offset: range.offset,
        next_offset: range.next_offset,
        total_bytes: range.total_bytes,
        modified_ms: range.modified_ms,
        binary: range.binary,
        eof: range.eof,
    }
}

pub(super) fn to_pb_note(note: files::WatchNote) -> WatchNote {
    WatchNote {
        directory: note.directory,
        message: note.message,
    }
}

#[tonic::async_trait]
impl FilesService for FilesSvc {
    async fn home_dir(&self, _req: Request<Empty>) -> Result<Response<StringValue>, Status> {
        let value = Files::home_dir().await.map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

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

    async fn list_absolute(
        &self,
        req: Request<AbsolutePathRequest>,
    ) -> Result<Response<DirectoryListing>, Status> {
        let listing = Files::list_absolute(req.into_inner().path)
            .await
            .map_err(to_status)?;
        Ok(Response::new(to_pb_listing(listing)))
    }

    async fn stat(&self, req: Request<FilesPathRequest>) -> Result<Response<FileStat>, Status> {
        let req = req.into_inner();
        let stat = Files::stat(req.root, req.path).await.map_err(to_status)?;
        Ok(Response::new(to_pb_stat(stat)))
    }

    async fn stat_absolute(
        &self,
        req: Request<AbsolutePathRequest>,
    ) -> Result<Response<FileStat>, Status> {
        let stat = Files::stat_absolute(req.into_inner().path)
            .await
            .map_err(to_status)?;
        Ok(Response::new(to_pb_stat(stat)))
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

    async fn read_range(
        &self,
        req: Request<FilesRangeRequest>,
    ) -> Result<Response<FileRangeText>, Status> {
        let req = req.into_inner();
        let chunk = Files::read_range(req.root, req.path, req.offset, req.max_bytes)
            .await
            .map_err(to_status)?;
        Ok(Response::new(to_pb_range(chunk)))
    }

    async fn read_range_absolute(
        &self,
        req: Request<AbsoluteRangeRequest>,
    ) -> Result<Response<FileRangeText>, Status> {
        let req = req.into_inner();
        let chunk = Files::read_range_absolute(req.path, req.offset, req.max_bytes)
            .await
            .map_err(to_status)?;
        Ok(Response::new(to_pb_range(chunk)))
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

    type ReadBytesStreamStream = Pin<Box<dyn Stream<Item = Result<FileBytesChunk, Status>> + Send>>;

    async fn read_bytes_stream(
        &self,
        req: Request<FilesBytesRequest>,
    ) -> Result<Response<Self::ReadBytesStreamStream>, Status> {
        let req = req.into_inner();
        Ok(Response::new(streams::pipe_bytes_stream(
            Files::read_bytes_stream(req.root, req.path, req.max_bytes),
        )))
    }

    type ReadBytesAbsoluteStreamStream =
        Pin<Box<dyn Stream<Item = Result<FileBytesChunk, Status>> + Send>>;

    async fn read_bytes_absolute_stream(
        &self,
        req: Request<AbsoluteBytesRequest>,
    ) -> Result<Response<Self::ReadBytesAbsoluteStreamStream>, Status> {
        let req = req.into_inner();
        Ok(Response::new(streams::pipe_bytes_stream(
            Files::read_bytes_absolute_stream(req.path, req.max_bytes),
        )))
    }

    async fn save(&self, req: Request<FilesSaveRequest>) -> Result<Response<FileText>, Status> {
        let req = req.into_inner();
        let mut saved = Files::save(req.root, req.path, req.text, req.modified_ms, req.bytes)
            .await
            .map_err(to_status)?;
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

    async fn create_file(
        &self,
        req: Request<FilesCreateRequest>,
    ) -> Result<Response<FileText>, Status> {
        let req = req.into_inner();
        let mut created = Files::create_file(req.root, req.path, req.text)
            .await
            .map_err(to_status)?;
        created.text.clear();
        Ok(Response::new(to_pb_file_text(created)))
    }

    async fn create_dir(&self, req: Request<FilesPathRequest>) -> Result<Response<Empty>, Status> {
        let req = req.into_inner();
        Files::create_dir(req.root, req.path)
            .await
            .map_err(to_status)?;
        Ok(Response::new(Empty {}))
    }

    async fn rename(
        &self,
        req: Request<FilesRenameRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = Files::rename(req.root, req.from, req.to)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn delete(&self, req: Request<FilesDeleteRequest>) -> Result<Response<Empty>, Status> {
        let req = req.into_inner();
        Files::delete(req.root, req.path, req.recursive)
            .await
            .map_err(to_status)?;
        Ok(Response::new(Empty {}))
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

    async fn probe_link_paths(
        &self,
        req: Request<ProbeLinkPathsRequest>,
    ) -> Result<Response<ProbeLinkPathsReply>, Status> {
        let req = req.into_inner();
        let found = Files::probe_link_paths(req.cwd, req.candidates)
            .await
            .map_err(to_status)?;
        let reply = match found {
            Some(hit) => ProbeLinkPathsReply {
                found: true,
                matched_index: hit.matched_index,
                resolved_path: hit.resolved_path,
                is_dir: hit.is_dir,
            },
            None => ProbeLinkPathsReply {
                found: false,
                matched_index: 0,
                resolved_path: String::new(),
                is_dir: false,
            },
        };
        Ok(Response::new(reply))
    }

    type WatchDirsStream = Pin<Box<dyn Stream<Item = Result<DirWatchEvent, Status>> + Send>>;

    async fn watch_dirs(
        &self,
        req: Request<Streaming<DirWatchCommand>>,
    ) -> Result<Response<Self::WatchDirsStream>, Status> {
        Ok(Response::new(streams::watch_dirs(
            self.0.clone(),
            req.into_inner(),
        )))
    }

    type WatchFilesStream = Pin<Box<dyn Stream<Item = Result<FileWatchEvent, Status>> + Send>>;

    async fn watch_files(
        &self,
        req: Request<Streaming<FileWatchCommand>>,
    ) -> Result<Response<Self::WatchFilesStream>, Status> {
        Ok(Response::new(streams::watch_files(
            self.0.clone(),
            req.into_inner(),
        )))
    }
}
