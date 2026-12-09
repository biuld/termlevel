//! Native NSH bindings for host-to-local file transfers (uploads, downloads,
//! terminal Finder drops, clipboard image staging, and progress watches).

mod context;
mod download;
pub(crate) mod manager;
mod scan;
mod staging;
#[cfg(test)]
mod tests;
pub(crate) mod types;
mod upload;

use manager::manager;
use nsh_core::prelude::*;
use std::path::PathBuf;
use types::{PromptDecision, TransferTaskSnapshot};

/// File transfer operations between the local machine and local or remote hosts.
#[module]
pub struct Transfers;

fn downloads_dir() -> PathBuf {
    let dl = termlevel_protocol::home_directory().join("Downloads");
    if dl.is_dir() {
        dl
    } else {
        termlevel_protocol::home_directory()
    }
}

#[module]
impl Transfers {
    /// Pick one or more local files to upload to a remote directory.
    pub async fn pick_upload_files(start: Option<String>) -> Result<Vec<String>, String> {
        let mut dialog = nsh_core::file_dialog::OpenDialog::files()
            .multiple(true)
            .title("Upload Files")
            .button_label("Upload");
        if let Some(dir) = start
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(crate::paths::expand_home)
            .filter(|p| p.is_dir())
        {
            dialog = dialog.directory(dir);
        }
        match nsh_core::element::pick_paths(dialog).await {
            Ok(Some(paths)) => Ok(paths
                .into_iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect()),
            Ok(None) => Ok(Vec::new()),
            Err(err) => Err(err),
        }
    }

    /// Pick a local folder to upload to a remote directory.
    pub async fn pick_upload_folder(start: Option<String>) -> Result<Option<String>, String> {
        let mut dialog = nsh_core::file_dialog::OpenDialog::folders()
            .title("Upload Folder")
            .button_label("Upload");
        if let Some(dir) = start
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(crate::paths::expand_home)
            .filter(|p| p.is_dir())
        {
            dialog = dialog.directory(dir);
        }
        match nsh_core::element::pick_paths(dialog).await {
            Ok(Some(mut paths)) => Ok(paths.pop().map(|p| p.to_string_lossy().into_owned())),
            Ok(None) => Ok(None),
            Err(err) => Err(err),
        }
    }

    /// Pick a local destination path to save a downloaded remote file.
    pub async fn pick_download_file(suggested_name: String) -> Result<Option<String>, String> {
        let mut dialog = nsh_core::file_dialog::SaveDialog::new()
            .title("Download File")
            .button_label("Download")
            .directory(downloads_dir());
        if !suggested_name.trim().is_empty() {
            dialog = dialog.file_name(suggested_name.trim());
        }
        match nsh_core::element::pick_save_path(dialog).await {
            Ok(Some(path)) => Ok(Some(path.to_string_lossy().into_owned())),
            Ok(None) => Ok(None),
            Err(err) => Err(err),
        }
    }

    /// Pick a local folder into which a remote folder will be downloaded.
    pub async fn pick_download_folder() -> Result<Option<String>, String> {
        let dialog = nsh_core::file_dialog::OpenDialog::folders()
            .title("Download Folder To")
            .button_label("Download Here")
            .directory(downloads_dir());
        match nsh_core::element::pick_paths(dialog).await {
            Ok(Some(mut paths)) => Ok(paths.pop().map(|p| p.to_string_lossy().into_owned())),
            Ok(None) => Ok(None),
            Err(err) => Err(err),
        }
    }

    /// Upload local files/folders into a remote group directory (or `target_dir`).
    pub fn upload_to_workspace(
        host_id: Option<String>,
        root: String,
        target_dir: String,
        local_paths: Vec<String>,
    ) -> Result<String, String> {
        manager().start_workspace_upload(host_id, root, target_dir, local_paths)
    }

    /// Upload local files/folders dropped on a remote terminal into the host's
    /// temporary staging folder, then paste/inject the escaped remote paths.
    pub fn upload_to_terminal(
        host_id: Option<String>,
        session_id: String,
        local_paths: Vec<String>,
    ) -> Result<String, String> {
        manager().start_terminal_drop(host_id, session_id, local_paths)
    }

    /// Download a remote file or folder (`root` empty means absolute `remote_path`).
    pub fn download(
        host_id: Option<String>,
        root: String,
        remote_path: String,
        local_dest: String,
        is_dir: bool,
    ) -> Result<String, String> {
        manager().start_download(host_id, root, remote_path, local_dest, is_dir)
    }

    /// Respond to a pending large-transfer confirmation or conflict prompt.
    pub fn resolve_prompt(task_id: String, decision: String) -> Result<(), String> {
        let parsed = PromptDecision::parse(&decision)?;
        manager().resolve_prompt(&task_id, parsed)
    }

    /// Cancel an active or pending transfer task.
    pub fn cancel(task_id: String) {
        manager().cancel(&task_id);
    }

    /// Retry a failed or cancelled transfer task.
    pub fn retry(task_id: String) -> Result<String, String> {
        manager().retry(&task_id)
    }

    /// Dismiss a finished task card.
    pub fn dismiss(task_id: String) {
        manager().dismiss(&task_id);
    }

    /// Clear all completed, failed, and cancelled tasks.
    pub fn clear_finished() {
        manager().clear_finished();
    }

    /// Reveal a downloaded local file or folder in macOS Finder.
    pub async fn reveal_local(path: String) -> Result<(), String> {
        nsh_core::element::reveal_path(PathBuf::from(path)).await
    }

    /// Subscribe to transfer state updates.
    pub fn watch_open() -> u32 {
        manager().watch_open()
    }

    /// Wait for the next snapshot list of transfer tasks (empty when closed).
    pub async fn watch_next(id: u32) -> Result<Vec<TransferTaskSnapshot>, String> {
        manager().watch_next(id).await
    }

    /// Unsubscribe from transfer updates.
    pub fn watch_close(id: u32) {
        manager().watch_close(id);
    }
}
