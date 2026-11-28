//! Group file view. Listings, reads and saves stay under the group directory.
//! Expanded directories are watched separately from Git discovery.

mod content;
mod file_watch;
mod list;
mod path;
mod watch;

use crate::admission::Pool;
use nsh_core::prelude::*;

const INTERACTIVE_SLOTS: usize = 2;
const BACKGROUND_SLOTS: usize = 2;
/// User-initiated reads, saves and file actions stay separate from bulk directory
/// listings and watch updates so restoring many expanded folders cannot head-of-line
/// block opening or saving the active file.
static INTERACTIVE_POOL: Pool = Pool::new(INTERACTIVE_SLOTS);
static BACKGROUND_POOL: Pool = Pool::new(BACKGROUND_SLOTS);

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct FileEntry {
    pub name: String,
    pub kind: String,
    pub hidden: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct DirectoryListing {
    pub entries: Vec<FileEntry>,
    pub truncated: bool,
    pub unreadable: Option<String>,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct WatchNote {
    pub directory: String,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct FileText {
    pub text: String,
    pub binary: bool,
    pub truncated: bool,
    pub lossy: bool,
    pub bytes: u64,
    pub modified_ms: u64,
}

async fn run_on<T: Send + 'static>(
    pool: &'static Pool,
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let permit = pool.acquire().await;
    match blocking(move || {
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

/// File view operations. Paths are relative to the group directory.
#[module]
pub struct Files;

#[module]
impl Files {
    /// One directory level under `root`. `directory` is relative and may be empty.
    pub async fn list(root: String, directory: String) -> Result<DirectoryListing, String> {
        background(move || list::list_dir(&root, &directory)).await
    }

    /// Read a text file, or report that it is binary or larger than 2 MiB.
    pub async fn read(root: String, path: String) -> Result<FileText, String> {
        off_thread(move || content::read_file(&root, &path)).await
    }

    /// Read a standalone text file by absolute path, without group confinement.
    pub async fn read_absolute(path: String) -> Result<FileText, String> {
        off_thread(move || content::read_absolute(&path)).await
    }

    /// Replace a text file when its modification time is still `modified_ms`.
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

    /// File URL for a regular file resolved within the group directory.
    pub async fn preview_url(root: String, path: String) -> Result<String, String> {
        off_thread(move || {
            let file = content::regular_file(&root, &path)?;
            url::Url::from_file_path(file)
                .map(|url| url.to_string())
                .map_err(|_| "The file path cannot be opened.".to_owned())
        })
        .await
    }

    /// File URL for a standalone regular file by absolute path.
    pub async fn preview_url_absolute(path: String) -> Result<String, String> {
        off_thread(move || {
            let (file, _) = path::resolve_absolute_file(&path)?;
            url::Url::from_file_path(file)
                .map(|url| url.to_string())
                .map_err(|_| "The file path cannot be opened.".to_owned())
        })
        .await
    }

    /// Directory a new terminal uses for this entry.
    pub async fn terminal_directory(root: String, path: String) -> Result<String, String> {
        off_thread(move || path::terminal_directory(&root, &path)).await
    }

    /// Show the entry in the system file manager.
    pub async fn reveal(root: String, path: String) -> Result<(), String> {
        let absolute = off_thread(move || path::display_path(&root, &path)).await?;
        nsh_core::element::reveal_path(absolute).await
    }

    /// Show a standalone file in the system file manager.
    pub async fn reveal_absolute(path: String) -> Result<(), String> {
        let (file, _) = off_thread(move || path::resolve_absolute_file(&path)).await?;
        nsh_core::element::reveal_path(file).await
    }

    /// Open the entry with its default application.
    pub async fn open_with_default_app(root: String, path: String) -> Result<(), String> {
        let absolute = off_thread(move || path::display_path(&root, &path)).await?;
        nsh_core::element::open_path(absolute).await
    }

    /// Open a standalone file with its default application.
    pub async fn open_with_default_app_absolute(path: String) -> Result<(), String> {
        let (file, _) = off_thread(move || path::resolve_absolute_file(&path)).await?;
        nsh_core::element::open_path(file).await
    }

    /// Pick a single file with the system open dialog for the ungrouped editor.
    pub async fn pick_file(start: String) -> Result<Option<String>, String> {
        let mut dialog = nsh_core::file_dialog::OpenDialog::files()
            .title("Open file in Editor")
            .button_label("Open");
        if let Ok(Some(start_path)) = off_thread(move || {
            let expanded = crate::paths::expand_home(&start);
            Ok(expanded.is_dir().then_some(expanded))
        })
        .await
        {
            dialog = dialog.directory(start_path);
        }
        match nsh_core::element::pick_paths(dialog).await {
            Ok(Some(mut paths)) => Ok(paths.pop().map(|path| path.to_string_lossy().into_owned())),
            Ok(None) => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Move one entry to the trash. The caller confirms first.
    pub async fn trash(root: String, path: String) -> Result<(), String> {
        let absolute = off_thread(move || path::display_path(&root, &path)).await?;
        nsh_core::element::move_to_trash(absolute).await.map(|_| ())
    }

    /// Open one directory-watch subscription. It watches nothing until `watch_set`.
    pub fn watch_open() -> u32 {
        watch::open()
    }

    /// Watch these relative directories. An empty string is the group root.
    /// Path checks run off the engine thread. Failures are per directory.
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
