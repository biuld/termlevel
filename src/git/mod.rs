//! NSH `Git` and `GitQueries` modules forwarding read-only Git queries,
//! read leases, and `.git/worktrees` watches to `termleveld` via gRPC.

mod types;
pub use types::*;

use crate::core_client::{watch::worktrees as worktree_watch, workspace::git as rpc};
use nsh_core::prelude::*;

/// Read leases are independent of session/process lifetime and Git mutations.
#[module]
pub struct GitQueries;

#[module]
impl GitQueries {
    /// Creates an independent view-owned read lease on the target host's `termleveld`.
    pub fn open(host_id: Option<String>) -> u32 {
        rpc::open_lease(host_id)
    }

    /// Cancels all reads owned by a view; the lease can be reused for another repository.
    pub fn cancel(id: u32) {
        rpc::cancel_lease(id)
    }

    /// Cancels one superseded selection without interrupting the other reads.
    pub fn cancel_read(id: u32, channel: String) {
        rpc::cancel_read(id, channel)
    }

    /// Cancels reads and releases cached history/refs on unmount.
    pub fn close(id: u32) {
        rpc::close_lease(id)
    }
}

/// Read-only background queries backed by `termleveld`.
#[module]
pub struct Git;

#[module]
impl Git {
    /// Branch, upstream, ahead/behind, operation and changed paths for a group.
    pub async fn status(root: String, owner: u32) -> RepoStatus {
        rpc::status(root, owner).await
    }

    /// Subset of `paths` ignored by Git rules in the repository containing `root`.
    pub async fn ignored(
        root: String,
        paths: Vec<String>,
        owner: u32,
    ) -> Result<Vec<String>, String> {
        rpc::ignored(root, paths, owner).await
    }

    /// A unified patch for one changed path. `mode` is staged, unstaged, head, or untracked.
    pub async fn diff(
        root: String,
        path: String,
        mode: String,
        owner: u32,
    ) -> Result<String, String> {
        rpc::diff(root, path, mode, owner).await
    }

    /// Unified patch plus bounded full before/after texts for syntax-accurate diff rendering.
    pub async fn diff_content(
        root: String,
        path: String,
        mode: String,
        owner: u32,
    ) -> Result<RepoDiffContent, String> {
        rpc::diff_content(root, path, mode, owner).await
    }

    /// Local branches, remote-tracking branches and tags.
    pub async fn branches(root: String, revision: String, owner: u32) -> RepoBranches {
        rpc::branches(root, revision, owner).await
    }

    /// Another bounded page from the branch snapshot read by this view.
    pub async fn branch_page(revision: String, offset: u32, owner: u32) -> RepoBranches {
        rpc::branch_page(revision, offset, owner).await
    }

    /// Worktrees of the repository that contains `root`.
    pub async fn worktrees(root: String, owner: u32) -> RepoWorktrees {
        rpc::worktrees(root, owner).await
    }

    /// Aggregated status overview across all worktrees of the repository holding `root`.
    pub async fn worktree_overview(root: String, owner: u32) -> RepoWorktreeOverview {
        rpc::worktree_overview(root, owner).await
    }

    /// Cumulative commits and working-tree diff of a worktree against `base_ref`.
    pub async fn worktree_compare(
        root: String,
        base_ref: String,
        owner: u32,
    ) -> RepoWorktreeCompare {
        rpc::worktree_compare(root, base_ref, owner).await
    }

    /// Opens a bidirectional watch subscription for `.git/worktrees` changes.
    pub fn worktree_watch_open(host_id: Option<String>) -> u32 {
        worktree_watch::open(host_id)
    }

    /// Sets the repository root watched by an open worktree-watch subscription.
    pub async fn worktree_watch_set(id: u32, root: String) -> Result<(), String> {
        worktree_watch::set(id, root).await
    }

    /// Awaits the next coalesced batch of worktree-change notifications.
    pub async fn worktree_watch_next(id: u32) -> Result<Vec<String>, String> {
        worktree_watch::next(id).await
    }

    /// Closes a worktree-watch subscription and releases the server-side watcher.
    pub fn worktree_watch_close(id: u32) {
        worktree_watch::close(id);
    }

    /// A page of commits. `scope` is a full ref, or empty for every ref.
    pub async fn log(
        root: String,
        scope: String,
        limit: u32,
        skip: u32,
        filter: Option<RepoLogFilter>,
        owner: u32,
    ) -> RepoLog {
        rpc::log(root, scope, limit, skip, filter, owner).await
    }

    /// Checks a retained history cursor before a remounted view appends another page.
    pub async fn resume_history(
        root: String,
        scope: String,
        count: u32,
        filter: Option<RepoLogFilter>,
        owner: u32,
    ) -> bool {
        rpc::resume_history(root, scope, count, filter, owner).await
    }

    /// Loaded commits whose complete ref names match a search query.
    pub async fn match_refs(query: String, owner: u32) -> Result<Vec<String>, String> {
        rpc::match_refs(query, owner).await
    }

    /// One commit's metadata, changed paths and patch (`parent_index == 0` uses combined
    /// conflict-only diff for merge commits; `1..=N` diffs against the 1-based parent).
    pub async fn commit(
        root: String,
        oid: String,
        parent_index: u32,
        owner: u32,
    ) -> RepoCommitDetail {
        rpc::commit(root, oid, parent_index, owner).await
    }

    /// Unified diff for one file in a commit against its first parent (`parent_index == 0`)
    /// or an explicit 1-based parent commit (`parent_index >= 1`).
    pub async fn commit_file_diff(
        root: String,
        oid: String,
        path: String,
        parent_index: u32,
        owner: u32,
    ) -> Result<String, String> {
        rpc::commit_file_diff(root, oid, path, parent_index, owner).await
    }

    /// Unified diff plus bounded full before/after texts for one file in a commit.
    pub async fn commit_file_content(
        root: String,
        oid: String,
        path: String,
        parent_index: u32,
        owner: u32,
    ) -> Result<RepoDiffContent, String> {
        rpc::commit_file_content(root, oid, path, parent_index, owner).await
    }

    /// Generate a `git format-patch` document for one or more commits (oldest first).
    pub async fn format_patch(
        root: String,
        oids: Vec<String>,
        owner: u32,
    ) -> Result<String, String> {
        rpc::format_patch(root, oids, owner).await
    }

    /// Per-line blame for one tracked file, optionally pinned at `revision`.
    pub async fn blame(
        root: String,
        path: String,
        ignore_whitespace: bool,
        revision: Option<String>,
        owner: u32,
    ) -> RepoBlame {
        rpc::blame(root, path, ignore_whitespace, revision, owner).await
    }

    /// Changed files and line stats between `base_ref` and `head_ref` (or working tree when `head_ref` is empty).
    pub async fn compare_revisions(
        root: String,
        base_ref: String,
        head_ref: String,
        owner: u32,
    ) -> RepoRevisionCompare {
        rpc::compare_revisions(root, base_ref, head_ref, owner).await
    }

    /// Full before/after text plus unified patch for one file between `base_ref` and `head_ref` (or working tree).
    pub async fn compare_file_content(
        root: String,
        base_ref: String,
        head_ref: String,
        path: String,
        owner: u32,
    ) -> Result<RepoDiffContent, String> {
        rpc::compare_file_content(root, base_ref, head_ref, path, owner).await
    }

    /// Bounded UTF-8 text of `path` at `revision`.
    pub async fn read_revision_text(
        root: String,
        revision: String,
        path: String,
        owner: u32,
    ) -> Result<String, String> {
        rpc::read_revision_text(root, revision, path, owner).await
    }

    /// Bounded list of `git stash` entries (up to 100, newest first).
    pub async fn stashes(root: String, owner: u32) -> RepoStashes {
        rpc::stashes(root, owner).await
    }

    /// Prompt locally for a destination path, fetch the formatted patch from
    /// `termleveld`, and write it to the selected local file.
    pub async fn export_patch(
        root: String,
        oids: Vec<String>,
        suggested_name: String,
        owner: u32,
    ) -> Result<Option<String>, String> {
        let mut dialog = nsh_core::file_dialog::SaveDialog::new()
            .title("Export patch")
            .button_label("Export")
            .filter(nsh_core::file_dialog::FileFilter::new(
                "Git patch",
                ["patch", "diff"],
            ));
        if !suggested_name.trim().is_empty() {
            dialog = dialog.file_name(suggested_name);
        }
        let start = crate::paths::expand_home(root.trim());
        if start.is_dir() {
            dialog = dialog.directory(start);
        }
        let Some(destination) = nsh_core::element::pick_save_path(dialog).await? else {
            return Ok(None);
        };
        let content = rpc::format_patch(root, oids, owner).await?;
        let written = blocking(move || {
            std::fs::write(&destination, content.as_bytes())
                .map_err(|error| format!("Could not write the patch file: {error}"))?;
            Ok::<_, String>(destination.to_string_lossy().into_owned())
        })
        .await
        .map_err(|_| "Could not write the patch file.".to_owned())??;
        Ok(Some(written))
    }
}
