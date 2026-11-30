//! Unary and streaming `FilesService` gRPC calls.

use super::{preview_cache, run_async_on};
use crate::{
    core_client::transport::files_client,
    files::{DirectoryListing, FileEntry, FileRangeText, FileStat, FileText},
};
use termlevel_protocol::pb::{
    AbsoluteBytesRequest, AbsolutePathRequest, AbsoluteRangeRequest, Empty, FilesBytesRequest,
    FilesCreateRequest, FilesDeleteRequest, FilesListRequest, FilesPathRequest, FilesRangeRequest,
    FilesRelativeRequest, FilesRenameRequest, FilesSaveAbsoluteRequest, FilesSaveRequest,
};
use tokio_stream::StreamExt;

fn from_pb_listing(pb: termlevel_protocol::pb::DirectoryListing) -> DirectoryListing {
    DirectoryListing {
        entries: pb
            .entries
            .into_iter()
            .map(|e| FileEntry {
                name: e.name,
                kind: e.kind,
                hidden: e.hidden,
            })
            .collect(),
        truncated: pb.truncated,
        unreadable: pb.unreadable,
    }
}

fn from_pb_file_text(pb: termlevel_protocol::pb::FileText) -> FileText {
    FileText {
        text: pb.text,
        binary: pb.binary,
        truncated: pb.truncated,
        lossy: pb.lossy,
        bytes: pb.bytes,
        modified_ms: pb.modified_ms,
    }
}

fn from_pb_stat(pb: termlevel_protocol::pb::FileStat) -> FileStat {
    FileStat {
        exists: pb.exists,
        kind: pb.kind,
        bytes: pb.bytes,
        modified_ms: pb.modified_ms,
        readonly: pb.readonly,
    }
}

fn from_pb_range(pb: termlevel_protocol::pb::FileRangeText) -> FileRangeText {
    FileRangeText {
        text: pb.text,
        offset: pb.offset,
        next_offset: pb.next_offset,
        total_bytes: pb.total_bytes,
        modified_ms: pb.modified_ms,
        binary: pb.binary,
        eof: pb.eof,
    }
}

pub(crate) async fn home_dir(host_id: Option<String>) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .home_dir(Empty {})
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn list(
    root: String,
    directory: String,
    host_id: Option<String>,
) -> Result<DirectoryListing, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .list(FilesListRequest { root, directory })
            .await
            .map(|r| from_pb_listing(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn list_absolute(
    path: String,
    host_id: Option<String>,
) -> Result<DirectoryListing, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .list_absolute(AbsolutePathRequest { path })
            .await
            .map(|r| from_pb_listing(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn stat(
    root: String,
    path: String,
    host_id: Option<String>,
) -> Result<FileStat, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .stat(FilesPathRequest { root, path })
            .await
            .map(|r| from_pb_stat(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn stat_absolute(
    path: String,
    host_id: Option<String>,
) -> Result<FileStat, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .stat_absolute(AbsolutePathRequest { path })
            .await
            .map(|r| from_pb_stat(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn read(
    root: String,
    path: String,
    host_id: Option<String>,
) -> Result<FileText, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .read(FilesPathRequest { root, path })
            .await
            .map(|r| from_pb_file_text(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn read_absolute(
    path: String,
    host_id: Option<String>,
) -> Result<FileText, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .read_absolute(AbsolutePathRequest { path })
            .await
            .map(|r| from_pb_file_text(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn save(
    root: String,
    path: String,
    text: String,
    modified_ms: u64,
    bytes: u64,
    host_id: Option<String>,
) -> Result<FileText, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .save(FilesSaveRequest {
                root,
                path,
                text,
                modified_ms,
                bytes,
            })
            .await
            .map(|r| from_pb_file_text(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn save_absolute(
    path: String,
    text: String,
    modified_ms: u64,
    bytes: u64,
    host_id: Option<String>,
) -> Result<FileText, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .save_absolute(FilesSaveAbsoluteRequest {
                path,
                text,
                modified_ms,
                bytes,
            })
            .await
            .map(|r| from_pb_file_text(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn absolute(
    root: String,
    path: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .absolute(FilesPathRequest { root, path })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn relative(
    root: String,
    absolute: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .relative(FilesRelativeRequest { root, absolute })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn resolve_regular_file(
    root: String,
    path: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .resolve_regular_file(FilesPathRequest { root, path })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn resolve_absolute_file(
    path: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .resolve_absolute_file(AbsolutePathRequest { path })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn terminal_directory(
    root: String,
    path: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .terminal_directory(FilesPathRequest { root, path })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn read_range(
    root: String,
    path: String,
    offset: u64,
    max_bytes: u64,
    host_id: Option<String>,
) -> Result<FileRangeText, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .read_range(FilesRangeRequest {
                root,
                path,
                offset,
                max_bytes,
            })
            .await
            .map(|r| from_pb_range(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn read_range_absolute(
    path: String,
    offset: u64,
    max_bytes: u64,
    host_id: Option<String>,
) -> Result<FileRangeText, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .read_range_absolute(AbsoluteRangeRequest {
                path,
                offset,
                max_bytes,
            })
            .await
            .map(|r| from_pb_range(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn create_file(
    root: String,
    path: String,
    text: String,
    host_id: Option<String>,
) -> Result<FileText, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .create_file(FilesCreateRequest { root, path, text })
            .await
            .map(|r| from_pb_file_text(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn create_dir(
    root: String,
    path: String,
    host_id: Option<String>,
) -> Result<(), String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .create_dir(FilesPathRequest { root, path })
            .await
            .map(|_| ())
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn rename(
    root: String,
    from: String,
    to: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .rename(FilesRenameRequest { root, from, to })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn delete(
    root: String,
    path: String,
    recursive: bool,
    host_id: Option<String>,
) -> Result<(), String> {
    run_async_on(host_id, move |ch, _| async move {
        files_client(ch)
            .delete(FilesDeleteRequest {
                root,
                path,
                recursive,
            })
            .await
            .map(|_| ())
            .map_err(|e| e.message().to_owned())
    })
    .await
}

/// Stream bounded media bytes from a remote daemon in 256 KiB chunks and cache
/// them in a local temp directory so NSH's `Image`/`Video` view can load a `file://` URL.
/// Checks `Stat` against the local preview cache first so unchanged remote media avoids
/// re-streaming bytes over SSH.
pub(crate) async fn preview_remote(
    host_id: String,
    root: String,
    path: String,
) -> Result<String, String> {
    let cache_host = host_id.clone();
    let cache_path = format!("{root}/{path}");
    if let Ok(meta) = stat(root.clone(), path.clone(), Some(host_id.clone())).await
        && meta.exists
        && meta.kind == "file"
        && let Some(url) =
            preview_cache::lookup_url(&cache_host, &cache_path, meta.modified_ms, meta.bytes)
    {
        return Ok(url);
    }
    let (mime, modified_ms, total_bytes, pending) =
        run_async_on(Some(host_id), move |ch, _| async move {
            let mut stream = files_client(ch)
                .read_bytes_stream(FilesBytesRequest {
                    root,
                    path,
                    max_bytes: 0,
                })
                .await
                .map_err(|e| e.message().to_owned())?
                .into_inner();
            collect_bytes_stream_to_file(&mut stream).await
        })
        .await?;
    pending.commit(&cache_host, &cache_path, &mime, modified_ms, total_bytes)
}

/// Stream bounded media bytes by absolute remote path and return a local `file://` URL.
/// Checks `StatAbsolute` against the local preview cache first to skip unchanged transfers.
pub(crate) async fn preview_remote_absolute(
    host_id: String,
    path: String,
) -> Result<String, String> {
    let cache_host = host_id.clone();
    let cache_path = path.clone();
    if let Ok(meta) = stat_absolute(path.clone(), Some(host_id.clone())).await
        && meta.exists
        && meta.kind == "file"
        && let Some(url) =
            preview_cache::lookup_url(&cache_host, &cache_path, meta.modified_ms, meta.bytes)
    {
        return Ok(url);
    }
    let (mime, modified_ms, total_bytes, pending) =
        run_async_on(Some(host_id), move |ch, _| async move {
            let mut stream = files_client(ch)
                .read_bytes_absolute_stream(AbsoluteBytesRequest { path, max_bytes: 0 })
                .await
                .map_err(|e| e.message().to_owned())?
                .into_inner();
            collect_bytes_stream_to_file(&mut stream).await
        })
        .await?;
    pending.commit(&cache_host, &cache_path, &mime, modified_ms, total_bytes)
}

async fn collect_bytes_stream_to_file(
    stream: &mut tonic::Streaming<termlevel_protocol::pb::FileBytesChunk>,
) -> Result<(String, u64, u64, preview_cache::PendingPreviewFile), String> {
    let mut mime = String::new();
    let mut modified_ms = 0u64;
    let mut total_bytes = 0u64;
    let mut written_bytes = 0u64;
    let mut pending = preview_cache::PendingPreviewFile::create()?;
    while let Some(item) = stream.next().await {
        let chunk = item.map_err(|e| e.message().to_owned())?;
        if mime.is_empty() && !chunk.mime.is_empty() {
            mime = chunk.mime;
        }
        if chunk.modified_ms > 0 {
            modified_ms = chunk.modified_ms;
        }
        if chunk.total_bytes > 0 {
            total_bytes = chunk.total_bytes;
        }
        if !chunk.data.is_empty() {
            pending.write_chunk(&chunk.data)?;
            written_bytes = written_bytes.saturating_add(chunk.data.len() as u64);
        }
        if chunk.eof {
            break;
        }
    }
    if total_bytes == 0 {
        total_bytes = written_bytes;
    }
    Ok((mime, modified_ms, total_bytes, pending))
}
