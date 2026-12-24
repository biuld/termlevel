//! Read-only Git data for a group's overview.
//!
//! The system `git` CLI is the interface: porcelain v2 status and unified
//! patches. Nothing here writes to the repository or runs hooks.

use std::{
    collections::HashSet,
    io::Read,
    path::{Component, Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    sync::OnceLock,
    thread,
    time::{Duration, Instant},
};

#[cfg(unix)]
use std::os::unix::process::CommandExt;

/// Oldest Git the status format and flags below support.
const MIN_GIT: (u32, u32, u32) = (2, 20, 0);
const STATUS_TIMEOUT: Duration = Duration::from_secs(3);
const DIFF_TIMEOUT: Duration = Duration::from_secs(3);
const LOG_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_LOG_PAGE: u32 = 500;
const VERSION_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_STATUS_BYTES: usize = 2 * 1024 * 1024;
const MAX_DIFF_BYTES: usize = 2 * 1024 * 1024;
const MAX_DIFF_FULL_TEXT_BYTES: usize = 512 * 1024;
const MAX_STDERR_BYTES: usize = 64 * 1024;
const MAX_UNTRACKED_BYTES: u64 = 512 * 1024;
const MAX_UNTRACKED_LINES: usize = 5000;
const MAX_ENTRIES: usize = 5000;

mod blame;
mod cli;
mod compare;
mod decorations;
mod diff;
#[cfg(test)]
mod diff_tests;
mod graph;
mod history;
mod patch;
mod refs;
#[cfg(test)]
mod refs_tests;
pub mod requests;
mod stash;
mod status;
#[cfg(test)]
mod tests;
mod types;
mod worktrees;

#[cfg(test)]
use cli::parse_version;
use cli::run_capture_input;
pub(crate) use cli::{
    Captured, git_path, run_capture, run_capture_mutating, run_capture_mutating_input,
};
#[cfg(test)]
pub(crate) use diff::diff_sync;
use diff::*;
pub(crate) use diff::{expand_path, resolve_root, safe_relative};
pub use graph::{GraphEdge, GraphRow};
use history::*;
use refs::*;
pub(crate) use refs::{canonical_path, open_repository, ref_exists, repository_root};
#[cfg(test)]
pub(crate) use stash::stashes_sync;
#[cfg(test)]
pub(crate) use status::status_sync;
pub(crate) use status::stderr_message;
use status::*;
pub use types::*;
#[cfg(test)]
pub(crate) use worktrees::list_worktrees;
pub(crate) use worktrees::list_worktrees_in;
pub use worktrees::watch as worktree_watch;
use worktrees::*;

/// Read-only background queries from the system Git CLI.
pub struct Git;

impl Git {
    /// Branch, upstream, ahead/behind, operation and changed paths for a group.
    pub async fn status(root: String, owner: u32) -> RepoStatus {
        requests::run(owner, "status", move |_| status_sync(&root))
            .await
            .unwrap_or_else(RepoStatus::failed)
    }

    /// Subset of `paths` ignored by Git rules in the repository containing `root`.
    pub async fn ignored(
        root: String,
        paths: Vec<String>,
        owner: u32,
    ) -> Result<Vec<String>, String> {
        requests::run(owner, "ignored", move |_| ignored_sync(&root, &paths)).await?
    }

    /// A unified patch for one changed path. `mode` is staged, unstaged, head, or untracked.
    pub async fn diff(
        root: String,
        path: String,
        mode: String,
        owner: u32,
    ) -> Result<String, String> {
        requests::run(owner, "diff", move |_| diff_sync(&root, &path, &mode)).await?
    }

    /// Unified patch plus bounded full before/after texts for syntax-accurate diff rendering.
    pub async fn diff_content(
        root: String,
        path: String,
        mode: String,
        owner: u32,
    ) -> Result<RepoDiffContent, String> {
        requests::run(owner, "diff", move |_| {
            diff_content_sync(&root, &path, &mode)
        })
        .await?
    }

    /// Local branches, remote-tracking branches and tags.
    pub async fn branches(root: String, revision: String, owner: u32) -> RepoBranches {
        requests::run(owner, "branches", move |owner| {
            branch_snapshot(owner, &root, &revision)
        })
        .await
        .unwrap_or_else(RepoBranches::failed)
    }

    /// Another bounded page from the branch snapshot read by this view.
    pub async fn branch_page(revision: String, offset: u32, owner: u32) -> RepoBranches {
        requests::run(owner, "branch-page", move |owner| {
            branch_page(owner, &revision, offset)
        })
        .await
        .unwrap_or_else(RepoBranches::failed)
    }

    /// Worktrees of the repository that contains `root`.
    pub async fn worktrees(root: String, owner: u32) -> RepoWorktrees {
        requests::run(owner, "worktrees", move |_| worktrees_sync(&root))
            .await
            .unwrap_or_else(RepoWorktrees::failed)
    }

    /// Aggregated status overview across all worktrees of the repository holding `root`.
    pub async fn worktree_overview(root: String, owner: u32) -> RepoWorktreeOverview {
        requests::run(owner, "worktree-overview", move |_| {
            worktree_overview_sync(&root)
        })
        .await
        .unwrap_or_else(RepoWorktreeOverview::failed)
    }

    /// Cumulative commits and working-tree diff of a worktree against `base_ref`.
    pub async fn worktree_compare(
        root: String,
        base_ref: String,
        owner: u32,
    ) -> RepoWorktreeCompare {
        requests::run(owner, "worktree-compare", move |_| {
            worktree_compare_sync(&root, &base_ref)
        })
        .await
        .unwrap_or_else(RepoWorktreeCompare::failed)
    }

    /// A page of commits. `scope` is a full ref, or empty for every ref.
    pub async fn log(
        root: String,
        scope: String,
        filter: LogFilter,
        limit: u32,
        skip: u32,
        owner: u32,
    ) -> RepoLog {
        requests::run(owner, "log", move |owner| {
            let filtered = !filter.is_empty();
            let filter_key = filter.cache_key();
            // Copy pinned tips under a short lock so `git log` never blocks
            // `resume_history` or `match_refs` on `owner.graph`.
            let tips = {
                let mut graph = owner.graph.lock().unwrap();
                if skip == 0 {
                    graph.pin(if filtered {
                        None
                    } else {
                        history_tips(owner, &root, &scope)
                    });
                }
                graph.tips().map(<[String]>::to_vec)
            };
            let mut log = log_sync_pinned(&root, &scope, &filter, limit, skip, tips.as_deref());
            decorations::apply_all(owner, &root, &mut log.commits);
            if log.error.is_none()
                && let Err(error) = owner.graph.lock().unwrap().apply(
                    &root,
                    &scope,
                    &filter_key,
                    filtered,
                    skip,
                    &mut log,
                )
            {
                log.error = Some(error);
                log.commits.clear();
                log.has_more = false;
            }
            log
        })
        .await
        .unwrap_or_else(RepoLog::failed)
    }

    /// Checks a retained history cursor before a remounted view appends another page.
    pub async fn resume_history(
        root: String,
        scope: String,
        filter: LogFilter,
        count: u32,
        owner: u32,
    ) -> bool {
        requests::run(owner, "resume", move |owner| {
            let filter_key = filter.cache_key();
            owner
                .graph
                .lock()
                .unwrap()
                .matches(&root, &scope, &filter_key, count)
        })
        .await
        .unwrap_or(false)
    }

    /// Loaded commits whose complete ref names match a search query.
    pub async fn match_refs(query: String, owner: u32) -> Result<Vec<String>, String> {
        requests::run(owner, "search", move |owner| match_refs(owner, &query)).await?
    }

    /// One commit's metadata, changed paths and patch (`parent_index == 0` uses combined
    /// conflict-only diff for merge commits; `1..=N` diffs against the 1-based parent).
    pub async fn commit(
        root: String,
        oid: String,
        parent_index: u32,
        owner: u32,
    ) -> RepoCommitDetail {
        let fallback = oid.clone();
        requests::run(owner, "commit", move |owner| {
            let mut detail = commit_sync(&root, &oid, parent_index);
            decorations::apply(owner, &root, &mut detail.commit);
            detail
        })
        .await
        .unwrap_or_else(|error| RepoCommitDetail::failed(fallback, error))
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
        requests::run(owner, "commit-diff", move |_| {
            commit_file_diff_sync(&root, &oid, &path, parent_index)
        })
        .await?
    }

    /// Unified diff plus bounded full before/after texts for one file in a commit.
    pub async fn commit_file_content(
        root: String,
        oid: String,
        path: String,
        parent_index: u32,
        owner: u32,
    ) -> Result<RepoDiffContent, String> {
        requests::run(owner, "commit-diff", move |_| {
            commit_file_content_sync(&root, &oid, &path, parent_index)
        })
        .await?
    }

    /// Generate a `git format-patch` document for one or more commits (oldest first).
    pub async fn format_patch(
        root: String,
        oids: Vec<String>,
        owner: u32,
    ) -> Result<String, String> {
        requests::run(owner, "format-patch", move |_| {
            patch::format_patch_sync(&root, &oids)
        })
        .await?
    }

    /// Per-line blame for one tracked file, optionally pinned at `revision`.
    pub async fn blame(
        root: String,
        path: String,
        ignore_whitespace: bool,
        revision: Option<String>,
        owner: u32,
    ) -> RepoBlame {
        requests::run(owner, "blame", move |_| {
            blame::blame_sync(&root, &path, ignore_whitespace, revision.as_deref())
        })
        .await
        .unwrap_or_else(RepoBlame::failed)
    }

    /// Changed files and line stats between `base_ref` and `head_ref` (or working tree when `head_ref` is empty).
    pub async fn compare_revisions(
        root: String,
        base_ref: String,
        head_ref: String,
        owner: u32,
    ) -> RepoRevisionCompare {
        requests::run(owner, "compare-revisions", move |_| {
            compare::compare_revisions_sync(&root, &base_ref, &head_ref)
        })
        .await
        .unwrap_or_else(RepoRevisionCompare::failed)
    }

    /// Full before/after text plus unified patch for one file between `base_ref` and `head_ref` (or working tree).
    pub async fn compare_file_content(
        root: String,
        base_ref: String,
        head_ref: String,
        path: String,
        owner: u32,
    ) -> Result<RepoDiffContent, String> {
        requests::run(owner, "compare-diff", move |_| {
            compare::compare_file_content_sync(&root, &base_ref, &head_ref, &path)
        })
        .await?
    }

    /// Bounded UTF-8 text of `path` at `revision`.
    pub async fn read_revision_text(
        root: String,
        revision: String,
        path: String,
        owner: u32,
    ) -> Result<String, String> {
        requests::run(owner, "revision-file", move |_| {
            compare::read_revision_text_sync(&root, &revision, &path)
        })
        .await?
    }

    /// Bounded list of `git stash` entries (up to 100, newest first).
    pub async fn stashes(root: String, owner: u32) -> RepoStashes {
        requests::run(owner, "stashes", move |_| stash::stashes_sync(&root))
            .await
            .unwrap_or_else(RepoStashes::failed)
    }
}
