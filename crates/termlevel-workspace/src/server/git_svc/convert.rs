//! Protobuf conversion helpers for `GitService` responses.

use crate::git;
use termlevel_protocol::pb::{
    BlameCommit, BlameSpan, GitDiffContent, GitLogFilter, GraphEdge, GraphRow, RepoBlame,
    RepoBranch, RepoBranches, RepoCommit, RepoCommitDetail, RepoCommitFile, RepoEntry, RepoLog,
    RepoRevisionCompare, RepoStash, RepoStashes, RepoStatus, RepoWorktree, RepoWorktreeCompare,
    RepoWorktreeOverview, RepoWorktreeSummary, RepoWorktrees,
};

pub(super) fn from_pb_log_filter(filter: Option<GitLogFilter>) -> git::LogFilter {
    let Some(f) = filter else {
        return git::LogFilter::default();
    };
    git::LogFilter {
        path: f.path,
        line_start: f.line_start,
        line_end: f.line_end,
        grep: f.grep,
        pickaxe: f.pickaxe,
        author: f.author,
        since: f.since,
        no_merges: f.no_merges,
    }
}

pub(super) fn to_pb_diff_content(content: git::RepoDiffContent) -> GitDiffContent {
    GitDiffContent {
        patch: content.patch,
        old_text: content.old_text,
        new_text: content.new_text,
    }
}

pub(super) fn to_pb_status(status: git::RepoStatus) -> RepoStatus {
    RepoStatus {
        repo: status.repo,
        root: status.root,
        branch: status.branch,
        detached: status.detached,
        upstream: status.upstream,
        ahead: status.ahead,
        behind: status.behind,
        operation: status.operation,
        changes: status
            .changes
            .into_iter()
            .map(|e| RepoEntry {
                path: e.path,
                old_path: e.old_path,
                status: e.status,
                staged: e.staged,
                unstaged: e.unstaged,
                untracked: e.untracked,
                conflicted: e.conflicted,
                kind: e.kind,
            })
            .collect(),
        truncated: status.truncated,
        error: status.error,
    }
}

pub(super) fn to_pb_branches(branches: git::RepoBranches) -> RepoBranches {
    RepoBranches {
        revision: branches.revision,
        unchanged: branches.unchanged,
        total: branches.total,
        branches: branches
            .branches
            .into_iter()
            .map(|b| RepoBranch {
                name: b.name,
                full_name: b.full_name,
                kind: b.kind,
                current: b.current,
                upstream: b.upstream,
                target: b.target,
                commit_target: b.commit_target,
            })
            .collect(),
        error: branches.error,
    }
}

pub(super) fn to_pb_worktrees(worktrees: git::RepoWorktrees) -> RepoWorktrees {
    RepoWorktrees {
        worktrees: worktrees
            .worktrees
            .into_iter()
            .map(|w| RepoWorktree {
                path: w.path,
                branch: w.branch,
                head: w.head,
                bare: w.bare,
                detached: w.detached,
                locked: w.locked,
                prunable: w.prunable,
                main: w.main,
                current: w.current,
            })
            .collect(),
        error: worktrees.error,
    }
}

pub(super) fn to_pb_worktree_overview(overview: git::RepoWorktreeOverview) -> RepoWorktreeOverview {
    RepoWorktreeOverview {
        repo_root: overview.repo_root,
        common_dir: overview.common_dir,
        worktrees: overview
            .worktrees
            .into_iter()
            .map(|w| RepoWorktreeSummary {
                path: w.path,
                branch: w.branch,
                head: w.head,
                bare: w.bare,
                detached: w.detached,
                locked: w.locked,
                prunable: w.prunable,
                main: w.main,
                current: w.current,
                staged: w.staged,
                unstaged: w.unstaged,
                untracked: w.untracked,
                conflicted: w.conflicted,
                operation: w.operation,
                ahead_main: w.ahead_main,
                behind_main: w.behind_main,
                head_subject: w.head_subject,
                head_timestamp: w.head_timestamp,
                summary_omitted: w.summary_omitted,
                summary_error: w.summary_error,
            })
            .collect(),
        error: overview.error,
    }
}

pub(super) fn to_pb_worktree_compare(compare: git::RepoWorktreeCompare) -> RepoWorktreeCompare {
    RepoWorktreeCompare {
        base_oid: compare.base_oid,
        commits: compare.commits.into_iter().map(to_pb_commit).collect(),
        files: compare
            .files
            .into_iter()
            .map(|f| RepoCommitFile {
                path: f.path,
                old_path: f.old_path,
                status: f.status,
                additions: f.additions,
                deletions: f.deletions,
                binary: f.binary,
            })
            .collect(),
        additions: compare.additions,
        deletions: compare.deletions,
        truncated: compare.truncated,
        error: compare.error,
    }
}

fn to_pb_commit(c: git::RepoCommit) -> RepoCommit {
    RepoCommit {
        oid: c.oid,
        short: c.short,
        parents: c.parents,
        author: c.author,
        email: c.email,
        timestamp: c.timestamp,
        refs: c.refs,
        ref_count: c.ref_count,
        subject: c.subject,
    }
}

pub(super) fn to_pb_log(log: git::RepoLog) -> RepoLog {
    RepoLog {
        graph: log
            .graph
            .into_iter()
            .map(|row| GraphRow {
                incoming: row.incoming,
                lane: row.lane,
                through: row.through,
                edges: row
                    .edges
                    .into_iter()
                    .map(|e| GraphEdge {
                        from: e.from,
                        to: e.to,
                    })
                    .collect(),
            })
            .collect(),
        graph_max_lanes: log.graph_max_lanes,
        graph_clipped: log.graph_clipped,
        commits: log.commits.into_iter().map(to_pb_commit).collect(),
        has_more: log.has_more,
        truncated: log.truncated,
        error: log.error,
    }
}

pub(super) fn to_pb_commit_detail(detail: git::RepoCommitDetail) -> RepoCommitDetail {
    RepoCommitDetail {
        commit: Some(to_pb_commit(detail.commit)),
        body: detail.body,
        files: detail
            .files
            .into_iter()
            .map(|f| RepoCommitFile {
                path: f.path,
                old_path: f.old_path,
                status: f.status,
                additions: f.additions,
                deletions: f.deletions,
                binary: f.binary,
            })
            .collect(),
        additions: detail.additions,
        deletions: detail.deletions,
        patch: detail.patch,
        truncated: detail.truncated,
        error: detail.error,
    }
}

pub(super) fn to_pb_revision_compare(compare: git::RepoRevisionCompare) -> RepoRevisionCompare {
    RepoRevisionCompare {
        base_oid: compare.base_oid,
        head_oid: compare.head_oid,
        files: compare
            .files
            .into_iter()
            .map(|f| RepoCommitFile {
                path: f.path,
                old_path: f.old_path,
                status: f.status,
                additions: f.additions,
                deletions: f.deletions,
                binary: f.binary,
            })
            .collect(),
        additions: compare.additions,
        deletions: compare.deletions,
        truncated: compare.truncated,
        error: compare.error,
    }
}

pub(super) fn to_pb_blame(blame: git::RepoBlame) -> RepoBlame {
    RepoBlame {
        commits: blame
            .commits
            .into_iter()
            .map(|c| BlameCommit {
                oid: c.oid,
                short: c.short,
                author: c.author,
                email: c.email,
                author_time: c.author_time,
                summary: c.summary,
                uncommitted: c.uncommitted,
                previous_oid: c.previous_oid,
                previous_path: c.previous_path,
            })
            .collect(),
        spans: blame
            .spans
            .into_iter()
            .map(|s| BlameSpan {
                start_line: s.start_line,
                line_count: s.line_count,
                commit_index: s.commit_index,
                orig_line: s.orig_line,
            })
            .collect(),
        oldest_time: blame.oldest_time,
        newest_time: blame.newest_time,
        truncated: blame.truncated,
        error: blame.error,
    }
}

pub(super) fn to_pb_stashes(stashes: git::RepoStashes) -> RepoStashes {
    RepoStashes {
        stashes: stashes
            .stashes
            .into_iter()
            .map(|s| RepoStash {
                index: s.index,
                reference: s.reference,
                message: s.message,
                timestamp: s.timestamp,
            })
            .collect(),
        error: stashes.error,
    }
}
