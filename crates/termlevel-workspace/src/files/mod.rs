//! Group file view engine. Listings, reads and saves stay under the group
//! directory. Expanded directories and open files are watched separately from
//! Git discovery.

pub(crate) mod content;
pub mod file_watch;
pub(crate) mod list;
pub(crate) mod ops;
pub(crate) mod path;
pub(crate) mod range;
pub mod watch;

use tokio::sync::mpsc;

use crate::admission::Pool;

const INTERACTIVE_SLOTS: usize = 2;
const BACKGROUND_SLOTS: usize = 2;
const PROBE_SLOTS: usize = 2;
/// User-initiated reads, saves and file actions stay separate from bulk directory
/// listings and watch updates so restoring many expanded folders cannot head-of-line
/// block opening or saving the active file.
static INTERACTIVE_POOL: Pool = Pool::new(INTERACTIVE_SLOTS);
static BACKGROUND_POOL: Pool = Pool::new(BACKGROUND_SLOTS);
/// Dedicated lightweight metadata probe pool so terminal link hover never contends
/// with file reads, saves, or directory listings.
static PROBE_POOL: Pool = Pool::new(PROBE_SLOTS);

pub(crate) fn pool_stats() -> ((u32, u32), (u32, u32)) {
    (INTERACTIVE_POOL.stats(), BACKGROUND_POOL.stats())
}

#[derive(Clone, Debug, PartialEq)]
pub struct FileEntry {
    pub name: String,
    pub kind: String,
    pub hidden: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DirectoryListing {
    pub entries: Vec<FileEntry>,
    pub truncated: bool,
    pub unreadable: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct WatchNote {
    pub directory: String,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FileText {
    pub text: String,
    pub binary: bool,
    pub truncated: bool,
    pub lossy: bool,
    pub bytes: u64,
    pub modified_ms: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FileBytes {
    pub data: Vec<u8>,
    pub mime: String,
    pub bytes: u64,
    pub modified_ms: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FileBytesChunk {
    pub data: Vec<u8>,
    pub mime: String,
    pub total_bytes: u64,
    pub modified_ms: u64,
    pub eof: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FileStat {
    pub exists: bool,
    pub kind: String,
    pub bytes: u64,
    pub modified_ms: u64,
    pub readonly: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LinkPathProbe {
    pub matched_index: u32,
    pub resolved_path: String,
    pub is_dir: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FileRangeText {
    pub text: String,
    pub offset: u64,
    pub next_offset: u64,
    pub total_bytes: u64,
    pub modified_ms: u64,
    pub binary: bool,
    pub eof: bool,
}

async fn run_on<T: Send + 'static>(
    pool: &'static Pool,
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let permit = pool.acquire().await;
    match crate::runtime::spawn_blocking(move || {
        let _permit = permit;
        work()
    })
    .await
    {
        Ok(result) => result,
        Err(_) => Err("The file task failed.".into()),
    }
}

async fn off_thread<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    run_on(&INTERACTIVE_POOL, work).await
}

async fn background<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    run_on(&BACKGROUND_POOL, work).await
}

/// Host-side file operations. Paths are relative to the group directory unless
/// named `*_absolute`.
pub struct Files;

impl Files {
    /// Host user's home directory (`~`).
    pub async fn home_dir() -> Result<String, String> {
        Ok(ops::home_dir())
    }

    /// One directory level under `root`. `directory` is relative and may be empty.
    pub async fn list(root: String, directory: String) -> Result<DirectoryListing, String> {
        background(move || list::list_dir(&root, &directory)).await
    }

    /// One directory level at an arbitrary absolute path (for remote pickers).
    pub async fn list_absolute(path: String) -> Result<DirectoryListing, String> {
        background(move || list::list_absolute_dir(&path)).await
    }

    /// Metadata probe for an entry inside `root`.
    pub async fn stat(root: String, path: String) -> Result<FileStat, String> {
        off_thread(move || ops::stat(&root, &path)).await
    }

    /// Metadata probe for an absolute path (expanding `~`).
    pub async fn stat_absolute(path: String) -> Result<FileStat, String> {
        off_thread(move || ops::stat_absolute(&path)).await
    }

    /// Read a text file, or report that it is binary or larger than 2 MiB.
    pub async fn read(root: String, path: String) -> Result<FileText, String> {
        off_thread(move || content::read_file(&root, &path)).await
    }

    /// Read a standalone text file by absolute path, without group confinement.
    pub async fn read_absolute(path: String) -> Result<FileText, String> {
        off_thread(move || content::read_absolute(&path)).await
    }

    /// Read a bounded UTF-8 byte range inside `root` (for large read-only previews).
    pub async fn read_range(
        root: String,
        path: String,
        offset: u64,
        max_bytes: u64,
    ) -> Result<FileRangeText, String> {
        off_thread(move || range::read_range(&root, &path, offset, max_bytes)).await
    }

    /// Read a bounded UTF-8 byte range of an absolute file.
    pub async fn read_range_absolute(
        path: String,
        offset: u64,
        max_bytes: u64,
    ) -> Result<FileRangeText, String> {
        off_thread(move || range::read_range_absolute(&path, offset, max_bytes)).await
    }

    /// Read raw bounded bytes of a regular file within `root` (for remote media preview).
    pub async fn read_bytes(
        root: String,
        path: String,
        max_bytes: u64,
    ) -> Result<FileBytes, String> {
        off_thread(move || content::read_bytes(&root, &path, max_bytes)).await
    }

    /// Read raw bounded bytes of a standalone regular file by absolute path.
    pub async fn read_bytes_absolute(path: String, max_bytes: u64) -> Result<FileBytes, String> {
        off_thread(move || content::read_bytes_absolute(&path, max_bytes)).await
    }

    /// Stream bounded raw bytes of a regular file within `root` in 256 KiB chunks.
    pub fn read_bytes_stream(
        root: String,
        path: String,
        max_bytes: u64,
    ) -> mpsc::UnboundedReceiver<Result<FileBytesChunk, String>> {
        let (tx, rx) = mpsc::unbounded_channel();
        crate::runtime::runtime().spawn(async move {
            let permit = INTERACTIVE_POOL.acquire().await;
            let _ = crate::runtime::spawn_blocking(move || {
                let _permit = permit;
                match content::regular_file(&root, &path) {
                    Ok(file) => {
                        if let Err(err) = range::stream_regular_bytes(&file, max_bytes, &tx) {
                            let _ = tx.send(Err(err));
                        }
                    }
                    Err(err) => {
                        let _ = tx.send(Err(err));
                    }
                }
            })
            .await;
        });
        rx
    }

    /// Stream bounded raw bytes of an absolute regular file in 256 KiB chunks.
    pub fn read_bytes_absolute_stream(
        path: String,
        max_bytes: u64,
    ) -> mpsc::UnboundedReceiver<Result<FileBytesChunk, String>> {
        let (tx, rx) = mpsc::unbounded_channel();
        crate::runtime::runtime().spawn(async move {
            let permit = INTERACTIVE_POOL.acquire().await;
            let _ = crate::runtime::spawn_blocking(move || {
                let _permit = permit;
                match path::resolve_absolute_file(&path) {
                    Ok((file, _)) => {
                        if let Err(err) = range::stream_regular_bytes(&file, max_bytes, &tx) {
                            let _ = tx.send(Err(err));
                        }
                    }
                    Err(err) => {
                        let _ = tx.send(Err(err));
                    }
                }
            })
            .await;
        });
        rx
    }

    /// Create a new UTF-8 file strictly inside `root` without overwriting existing entries.
    pub async fn create_file(root: String, path: String, text: String) -> Result<FileText, String> {
        off_thread(move || ops::create_file(&root, &path, text)).await
    }

    /// Create a new directory strictly inside `root` without overwriting existing entries.
    pub async fn create_dir(root: String, path: String) -> Result<(), String> {
        off_thread(move || ops::create_dir(&root, &path)).await
    }

    /// Rename or move an entry strictly inside `root`.
    pub async fn rename(root: String, from: String, to: String) -> Result<String, String> {
        off_thread(move || ops::rename_entry(&root, &from, &to)).await
    }

    /// Delete a file, symlink, or directory strictly inside `root`.
    pub async fn delete(root: String, path: String, recursive: bool) -> Result<(), String> {
        off_thread(move || ops::delete_entry(&root, &path, recursive)).await
    }

    /// Replace a text file when its modification time and byte length match.
    pub async fn save(
        root: String,
        path: String,
        text: String,
        modified_ms: u64,
        bytes: u64,
    ) -> Result<FileText, String> {
        off_thread(move || content::save_file(&root, &path, text, modified_ms, bytes)).await
    }

    /// Replace a standalone text file by absolute path when unchanged on disk.
    pub async fn save_absolute(
        path: String,
        text: String,
        modified_ms: u64,
        bytes: u64,
    ) -> Result<FileText, String> {
        off_thread(move || content::save_absolute(&path, text, modified_ms, bytes)).await
    }

    /// Absolute path of a listed entry.
    pub async fn absolute(root: String, path: String) -> Result<String, String> {
        off_thread(move || path::display_path(&root, &path)).await
    }

    /// Map an existing absolute path into the group directory.
    pub async fn relative(root: String, absolute: String) -> Result<String, String> {
        off_thread(move || path::relative(&root, &absolute)).await
    }

    /// Canonical path of a validated regular file within the group directory.
    pub async fn resolve_regular_file(root: String, path: String) -> Result<String, String> {
        off_thread(move || {
            let file = content::regular_file(&root, &path)?;
            Ok(file.to_string_lossy().into_owned())
        })
        .await
    }

    /// Canonical path of a standalone regular file by absolute path.
    pub async fn resolve_absolute_file(path: String) -> Result<String, String> {
        off_thread(move || {
            let (file, _) = path::resolve_absolute_file(&path)?;
            Ok(file.to_string_lossy().into_owned())
        })
        .await
    }

    /// Directory a new terminal uses for this entry.
    pub async fn terminal_directory(root: String, path: String) -> Result<String, String> {
        off_thread(move || path::terminal_directory(&root, &path)).await
    }

    /// Lightweight metadata probe for ordered terminal link path candidates.
    pub async fn probe_link_paths(
        cwd: String,
        candidates: Vec<String>,
    ) -> Result<Option<LinkPathProbe>, String> {
        run_on(&PROBE_POOL, move || {
            Ok(ops::probe_link_paths(&cwd, &candidates))
        })
        .await
    }

    /// Open one directory-watch subscription. It watches nothing until `watch_set`.
    pub fn watch_open() -> u32 {
        watch::open()
    }

    /// Watch these relative directories. An empty string is the group root.
    pub async fn watch_set(
        id: u32,
        root: String,
        directories: Vec<String>,
    ) -> Result<Vec<WatchNote>, String> {
        background(move || Ok(watch::install(id, &root, &directories))).await
    }

    /// Await the next coalesced batch of changed relative directories (empty when closed).
    pub async fn watch_next(id: u32) -> Result<Vec<String>, String> {
        Ok(watch::next(id).await)
    }

    /// Drop the subscription and its watches.
    pub fn watch_close(id: u32) {
        watch::close(id)
    }

    /// Open one open-file watch subscription for live disk reload.
    pub fn file_watch_open() -> u32 {
        file_watch::open()
    }

    /// Watch open editor files (relative to `root`, or absolute paths when `root` is empty).
    pub async fn file_watch_set(id: u32, root: String, paths: Vec<String>) -> Result<(), String> {
        background(move || {
            file_watch::install(id, &root, &paths);
            Ok(())
        })
        .await
    }

    /// Await the next coalesced batch of changed open file paths (empty when closed).
    pub async fn file_watch_next(id: u32) -> Result<Vec<String>, String> {
        Ok(file_watch::next(id).await)
    }

    /// Drop the open-file watch subscription and its watches.
    pub fn file_watch_close(id: u32) {
        file_watch::close(id)
    }
}

#[cfg(test)]
mod tests;
