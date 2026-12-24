use super::*;

#[derive(Clone, Debug, PartialEq)]
pub struct RepoEntry {
    /// Repository-root-relative path.
    pub path: String,
    /// The previous path of a rename or copy.
    pub old_path: Option<String>,
    /// One status letter: M, A, D, R, C, T, U or ?.
    pub status: String,
    /// The index differs from HEAD.
    pub staged: bool,
    /// The worktree differs from the index.
    pub unstaged: bool,
    /// Git does not track the path.
    pub untracked: bool,
    /// The path has an unmerged index entry.
    pub conflicted: bool,
    /// ordinary, renamed, copied, unmerged, untracked or submodule.
    pub kind: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RepoStatus {
    pub repo: bool,
    pub root: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// merge, rebase, cherry-pick, revert or bisect while one is in progress.
    pub operation: Option<String>,
    pub changes: Vec<RepoEntry>,
    /// The command output or the entry list was capped.
    pub truncated: bool,
    /// Why Git could not answer; absent when the folder is simply not a repo.
    pub error: Option<String>,
}

impl RepoStatus {
    pub(super) fn empty() -> Self {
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
            error: None,
        }
    }

    pub(super) fn failed(message: String) -> Self {
        Self {
            error: Some(message),
            ..Self::empty()
        }
    }
}

/// One local branch, remote-tracking branch or tag.
#[derive(Clone, Debug, PartialEq)]
pub struct RepoBranch {
    /// The short name: `main`, `origin/main` or a tag name.
    pub name: String,
    /// The full ref: `refs/heads/main`, `refs/remotes/origin/main` or `refs/tags/v1`.
    pub full_name: String,
    /// local, remote or tag.
    pub kind: String,
    /// The branch this worktree has checked out.
    pub current: bool,
    /// The upstream short name, when the branch tracks one.
    pub upstream: Option<String>,
    /// The object the ref points at.
    pub target: String,
    pub commit_target: bool,
}

/// Branches and tags, with why Git could not list them.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RepoBranches {
    pub revision: String,
    pub unchanged: bool,
    pub total: u32,
    pub branches: Vec<RepoBranch>,
    pub error: Option<String>,
}

/// One worktree of the repository.
#[derive(Clone, Debug, PartialEq)]
pub struct RepoWorktree {
    pub path: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub bare: bool,
    pub detached: bool,
    pub locked: Option<String>,
    pub prunable: Option<String>,
    /// The repository's first worktree.
    pub main: bool,
    /// The worktree that holds the folder the overview asked about.
    pub current: bool,
}

/// Worktrees, with why Git could not list them.
#[derive(Clone, Debug, PartialEq)]
pub struct RepoWorktrees {
    pub worktrees: Vec<RepoWorktree>,
    pub error: Option<String>,
}

/// One worktree enriched with lightweight working-tree counts, commit delta
/// relative to the main worktree, and HEAD summary.
#[derive(Clone, Debug, PartialEq)]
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

/// Aggregated status overview across all worktrees of a repository.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RepoWorktreeOverview {
    pub repo_root: Option<String>,
    pub common_dir: Option<String>,
    pub worktrees: Vec<RepoWorktreeSummary>,
    pub error: Option<String>,
}

/// Comparison of two arbitrary revisions (or a revision against the working tree).
#[derive(Clone, Debug, Default, PartialEq)]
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
    pub(super) fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Self::default()
        }
    }
}

/// Cumulative comparison of a worktree (commits + working tree) against a base ref.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RepoWorktreeCompare {
    pub base_oid: String,
    pub commits: Vec<RepoCommit>,
    pub files: Vec<RepoCommitFile>,
    pub additions: u32,
    pub deletions: u32,
    pub truncated: bool,
    pub error: Option<String>,
}

/// One commit in the history list.
#[derive(Clone, Debug, PartialEq)]
pub struct RepoCommit {
    pub oid: String,
    pub short: String,
    pub parents: Vec<String>,
    pub author: String,
    pub email: String,
    /// Author time, seconds since the Unix epoch.
    pub timestamp: i64,
    /// Decorations such as `HEAD -> main`, `origin/main` or `tag: v1`.
    pub refs: Vec<String>,
    pub ref_count: u32,
    pub subject: String,
}

impl RepoCommit {
    pub(super) fn empty(oid: String) -> Self {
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

/// Server-side `git log` filter parameters.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LogFilter {
    pub path: String,
    pub line_start: u32,
    pub line_end: u32,
    pub grep: String,
    pub pickaxe: String,
    pub author: String,
    pub since: i64,
    pub no_merges: bool,
}

impl LogFilter {
    pub fn is_empty(&self) -> bool {
        self.path.trim().is_empty()
            && self.line_start == 0
            && self.grep.trim().is_empty()
            && self.pickaxe.trim().is_empty()
            && self.author.trim().is_empty()
            && self.since <= 0
            && !self.no_merges
    }

    pub fn cache_key(&self) -> String {
        format!(
            "{}\0{}\0{}\0{}\0{}\0{}\0{}\0{}",
            self.path.trim(),
            self.line_start,
            self.line_end,
            self.grep.trim(),
            self.pickaxe.trim(),
            self.author.trim(),
            self.since.max(0),
            u8::from(self.no_merges),
        )
    }
}

/// A page of commits.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RepoLog {
    pub graph: Vec<GraphRow>,
    pub graph_max_lanes: u32,
    pub graph_clipped: bool,
    pub commits: Vec<RepoCommit>,
    pub has_more: bool,
    pub truncated: bool,
    pub error: Option<String>,
}

/// One path changed by a commit.
#[derive(Clone, Debug, PartialEq)]
pub struct RepoCommitFile {
    pub path: String,
    pub old_path: Option<String>,
    /// One status letter: M, A, D, R, C, T or U.
    pub status: String,
    /// Lines added in this file; absent for binary files.
    pub additions: Option<u32>,
    /// Lines deleted in this file; absent for binary files.
    pub deletions: Option<u32>,
    /// True when Git reports binary numstat (`-\t-`).
    pub binary: bool,
}

/// Unified patch plus optional full before/after file texts for syntax-accurate diff rendering.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RepoDiffContent {
    pub patch: String,
    pub old_text: Option<String>,
    pub new_text: Option<String>,
}

/// One commit's metadata, changed paths and patch.
#[derive(Clone, Debug, PartialEq)]
pub struct RepoCommitDetail {
    pub commit: RepoCommit,
    pub body: String,
    pub files: Vec<RepoCommitFile>,
    /// Total lines added across text files in the commit.
    pub additions: u32,
    /// Total lines deleted across text files in the commit.
    pub deletions: u32,
    /// A unified patch against the first parent.
    pub patch: String,
    pub truncated: bool,
    pub error: Option<String>,
}

/// Deduplicated commit metadata referenced by one or more `BlameSpan`s.
#[derive(Clone, Debug, PartialEq)]
pub struct BlameCommit {
    pub oid: String,
    pub short: String,
    pub author: String,
    pub email: String,
    /// Author time, seconds since the Unix epoch.
    pub author_time: i64,
    pub summary: String,
    /// True when the line is modified in the working tree and not yet committed.
    pub uncommitted: bool,
    pub previous_oid: Option<String>,
    pub previous_path: Option<String>,
}

/// One contiguous run of lines attributed to the same commit in `RepoBlame`.
#[derive(Clone, Debug, PartialEq)]
pub struct BlameSpan {
    /// 1-based inclusive starting line in the current file.
    pub start_line: u32,
    pub line_count: u32,
    /// Index into `RepoBlame::commits`.
    pub commit_index: u32,
    /// 1-based line number in the original commit.
    pub orig_line: u32,
}

/// Per-line Git blame for one file.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RepoBlame {
    pub commits: Vec<BlameCommit>,
    pub spans: Vec<BlameSpan>,
    pub oldest_time: i64,
    pub newest_time: i64,
    pub truncated: bool,
    pub error: Option<String>,
}

/// One stash entry from `git stash list`.
#[derive(Clone, Debug, PartialEq)]
pub struct RepoStash {
    pub index: u32,
    pub reference: String,
    pub message: String,
    pub timestamp: i64,
}

/// Stash list snapshot.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RepoStashes {
    pub stashes: Vec<RepoStash>,
    pub error: Option<String>,
}

impl RepoStashes {
    pub(super) fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Self::default()
        }
    }
}

impl RepoBranches {
    pub(super) fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Default::default()
        }
    }
}

impl RepoWorktrees {
    pub(super) fn failed(error: String) -> Self {
        Self {
            worktrees: Vec::new(),
            error: Some(error),
        }
    }
}

impl RepoWorktreeOverview {
    pub(super) fn empty() -> Self {
        Self::default()
    }

    pub(super) fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Self::default()
        }
    }
}

impl RepoWorktreeCompare {
    pub(super) fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Self::default()
        }
    }
}

impl RepoLog {
    pub(super) fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Default::default()
        }
    }
}

impl RepoCommitDetail {
    pub(super) fn failed(oid: String, error: String) -> Self {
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

impl RepoBlame {
    pub(super) fn failed(error: String) -> Self {
        Self {
            error: Some(error),
            ..Default::default()
        }
    }
}
