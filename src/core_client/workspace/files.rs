//! Unary `FilesService` gRPC calls.

use super::{preview_cache, run_async_on};
use crate::{
    core_client::transport::files_client,
    files::{DirectoryListing, FileEntry, FileText},
};
use termlevel_protocol::pb::{
    AbsoluteBytesRequest, AbsolutePathRequest, FilesBytesRequest, FilesListRequest,
    FilesPathRequest, FilesRelativeRequest, FilesSaveAbsoluteRequest, FilesSaveRequest,
};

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

/// Fetch bounded media bytes from a remote daemon and cache them in a local
/// temp directory so NSH's native `Image`/`Video` view can load a `file://` URL.
pub(crate) async fn preview_remote(
    host_id: String,
    root: String,
    path: String,
) -> Result<String, String> {
    let cache_host = host_id.clone();
    let cache_path = format!("{root}/{path}");
    let resp = run_async_on(Some(host_id), move |ch, _| async move {
        files_client(ch)
            .read_bytes(FilesBytesRequest {
                root,
                path,
                max_bytes: 0,
            })
            .await
            .map(|r| r.into_inner())
            .map_err(|e| e.message().to_owned())
    })
    .await?;
    preview_cache::store_and_url(
        &cache_host,
        &cache_path,
        &resp.mime,
        resp.modified_ms,
        resp.bytes,
        &resp.data,
    )
}

/// Fetch bounded media bytes by absolute remote path and return a local `file://` URL.
pub(crate) async fn preview_remote_absolute(
    host_id: String,
    path: String,
) -> Result<String, String> {
    let cache_host = host_id.clone();
    let cache_path = path.clone();
    let resp = run_async_on(Some(host_id), move |ch, _| async move {
        files_client(ch)
            .read_bytes_absolute(AbsoluteBytesRequest { path, max_bytes: 0 })
            .await
            .map(|r| r.into_inner())
            .map_err(|e| e.message().to_owned())
    })
    .await?;
    preview_cache::store_and_url(
        &cache_host,
        &cache_path,
        &resp.mime,
        resp.modified_ms,
        resp.bytes,
        &resp.data,
    )
}
