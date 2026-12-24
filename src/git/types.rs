//! JS-exported data types for the `Git` native module.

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
pub struct RepoWorktreeSummary {
    pub path: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub bare: bool,
    pub detached: bool,
    pub locked: Option<String>,
    pub prunable: Option<String>,
    pub main: bool,
    pub current: bool,
    pub staged: u32,
    pub unstaged: u32,
    pub untracked: u32,
    pub conflicted: u32,
    pub operation: Option<String>,
    pub ahead_main: u32,
    pub behind_main: u32,
    pub head_subject: Option<String>,
    pub head_timestamp: i64,
    pub summary_omitted: bool,
    pub summary_error: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct RepoWorktreeOverview {
    pub repo_root: Option<String>,
    pub common_dir: Option<String>,
    pub worktrees: Vec<RepoWorktreeSummary>,
    pub error: Option<String>,
}

impl RepoWorktreeOverview {
    pub(crate) fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Default::default()
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct RepoRevisionCompare {
    pub base_oid: String,
    pub head_oid: String,
    pub files: Vec<RepoCommitFile>,
    pub additions: u32,
    pub deletions: u32,
    pub truncated: bool,
    pub error: Option<String>,
}

impl RepoRevisionCompare {
    pub(crate) fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Default::default()
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct RepoWorktreeCompare {
    pub base_oid: String,
    pub commits: Vec<RepoCommit>,
    pub files: Vec<RepoCommitFile>,
    pub additions: u32,
    pub deletions: u32,
    pub truncated: bool,
    pub error: Option<String>,
}

impl RepoWorktreeCompare {
    pub(crate) fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Default::default()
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
pub struct RepoLogFilter {
    pub path: Option<String>,
    pub line_start: Option<u32>,
    pub line_end: Option<u32>,
    pub grep: Option<String>,
    pub pickaxe: Option<String>,
    pub author: Option<String>,
    pub since: Option<i64>,
    pub no_merges: Option<bool>,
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

#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct RepoDiffContent {
    pub patch: String,
    pub old_text: Option<String>,
    pub new_text: Option<String>,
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

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct RepoStash {
    pub index: u32,
    pub reference: String,
    pub message: String,
    pub timestamp: i64,
}

#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct RepoStashes {
    pub stashes: Vec<RepoStash>,
    pub error: Option<String>,
}

impl RepoStashes {
    pub(crate) fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Default::default()
        }
    }
}
