//! NSH `Git` and `GitQueries` modules forwarding read-only Git queries and read
//! leases to `termleveld` via gRPC.

use crate::core_client::workspace::git as rpc;
use nsh_core::prelude::*;

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RepoEntry {
    pub path: String,
    pub old_path: Option<String>,
    pub status: String,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
    pub conflicted: bool,
    pub kind: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RepoStatus {
    pub repo: bool,
    pub root: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub operation: Option<String>,
    pub changes: Vec<RepoEntry>,
    pub truncated: bool,
    pub error: Option<String>,
}

impl RepoStatus {
    pub(crate) fn failed(message: String) -> Self {
        Self {
            repo: false,
            root: None,
            branch: None,
            detached: false,
            upstream: None,
            ahead: 0,
            behind: 0,
            operation: None,
            changes: Vec::new(),
            truncated: false,
            error: Some(message),
        }
    }
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RepoBranch {
    pub name: String,
    pub full_name: String,
    pub kind: String,
    pub current: bool,
    pub upstream: Option<String>,
    pub target: String,
    pub commit_target: bool,
}

#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct RepoBranches {
    pub revision: String,
    pub unchanged: bool,
    pub total: u32,
    pub branches: Vec<RepoBranch>,
    pub error: Option<String>,
}

impl RepoBranches {
    pub(crate) fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Default::default()
        }
    }
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RepoWorktree {
    pub path: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub bare: bool,
    pub detached: bool,
    pub locked: Option<String>,
    pub prunable: Option<String>,
    pub main: bool,
    pub current: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RepoWorktrees {
    pub worktrees: Vec<RepoWorktree>,
    pub error: Option<String>,
}

impl RepoWorktrees {
    pub(crate) fn failed(error: String) -> Self {
        Self {
            worktrees: Vec::new(),
            error: Some(error),
        }
    }
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RepoCommit {
    pub oid: String,
    pub short: String,
    pub parents: Vec<String>,
    pub author: String,
    pub email: String,
    pub timestamp: i64,
    pub refs: Vec<String>,
    pub ref_count: u32,
    pub subject: String,
}

impl RepoCommit {
    pub(crate) fn empty(oid: String) -> Self {
        Self {
            short: oid.chars().take(7).collect(),
            oid,
            parents: Vec::new(),
            author: String::new(),
            email: String::new(),
            timestamp: 0,
            refs: Vec::new(),
            ref_count: 0,
            subject: String::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct GraphEdge {
    pub from: u32,
    pub to: u32,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct GraphRow {
    pub incoming: bool,
    pub lane: u32,
    pub through: Vec<u32>,
    pub edges: Vec<GraphEdge>,
}

#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct RepoLog {
    pub graph: Vec<GraphRow>,
    pub graph_max_lanes: u32,
    pub graph_clipped: bool,
    pub commits: Vec<RepoCommit>,
    pub has_more: bool,
    pub truncated: bool,
    pub error: Option<String>,
}

impl RepoLog {
    pub(crate) fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Default::default()
        }
    }
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RepoCommitFile {
    pub path: String,
    pub old_path: Option<String>,
    pub status: String,
    pub additions: Option<u32>,
    pub deletions: Option<u32>,
    pub binary: bool,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RepoCommitDetail {
    pub commit: RepoCommit,
    pub body: String,
    pub files: Vec<RepoCommitFile>,
    pub additions: u32,
    pub deletions: u32,
    pub patch: String,
    pub truncated: bool,
    pub error: Option<String>,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct BlameCommit {
    pub oid: String,
    pub short: String,
    pub author: String,
    pub email: String,
    pub author_time: i64,
    pub summary: String,
    pub uncommitted: bool,
    pub previous_oid: Option<String>,
    pub previous_path: Option<String>,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct BlameSpan {
    pub start_line: u32,
    pub line_count: u32,
    pub commit_index: u32,
    pub orig_line: u32,
}

#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct RepoBlame {
    pub commits: Vec<BlameCommit>,
    pub spans: Vec<BlameSpan>,
    pub oldest_time: i64,
    pub newest_time: i64,
    pub truncated: bool,
    pub error: Option<String>,
}

impl RepoBlame {
    pub(crate) fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Default::default()
        }
    }
}

impl RepoCommitDetail {
    pub(crate) fn failed(oid: String, error: String) -> Self {
        Self {
            commit: RepoCommit::empty(oid),
            body: String::new(),
            files: Vec::new(),
            additions: 0,
            deletions: 0,
            patch: String::new(),
            truncated: false,
            error: Some(error),
        }
    }
}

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

    /// A page of commits. `scope` is a full ref, or empty for every ref.
    pub async fn log(root: String, scope: String, limit: u32, skip: u32, owner: u32) -> RepoLog {
        rpc::log(root, scope, limit, skip, owner).await
    }

    /// Checks a retained history cursor before a remounted view appends another page.
    pub async fn resume_history(root: String, scope: String, count: u32, owner: u32) -> bool {
        rpc::resume_history(root, scope, count, owner).await
    }

    /// Loaded commits whose complete ref names match a search query.
    pub async fn match_refs(query: String, owner: u32) -> Result<Vec<String>, String> {
        rpc::match_refs(query, owner).await
    }

    /// One commit's metadata, changed paths and patch against its first parent.
    pub async fn commit(root: String, oid: String, owner: u32) -> RepoCommitDetail {
        rpc::commit(root, oid, owner).await
    }

    /// Unified diff for one file in a commit against its first parent.
    pub async fn commit_file_diff(
        root: String,
        oid: String,
        path: String,
        owner: u32,
    ) -> Result<String, String> {
        rpc::commit_file_diff(root, oid, path, owner).await
    }

    /// Generate a `git format-patch` document for one or more commits (oldest first).
    pub async fn format_patch(
        root: String,
        oids: Vec<String>,
        owner: u32,
    ) -> Result<String, String> {
        rpc::format_patch(root, oids, owner).await
    }

    /// Per-line blame for one tracked file.
    pub async fn blame(
        root: String,
        path: String,
        ignore_whitespace: bool,
        owner: u32,
    ) -> RepoBlame {
        rpc::blame(root, path, ignore_whitespace, owner).await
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
