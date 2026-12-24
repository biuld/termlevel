//! Protobuf-to-domain conversions for `GitService` responses.

use crate::git::{
    BlameCommit, BlameSpan, GraphEdge, GraphRow, RepoBlame, RepoBranch, RepoBranches, RepoCommit,
    RepoCommitDetail, RepoCommitFile, RepoEntry, RepoLog, RepoRevisionCompare, RepoStash,
    RepoStashes, RepoStatus, RepoWorktree, RepoWorktreeCompare, RepoWorktreeOverview,
    RepoWorktreeSummary, RepoWorktrees,
};
use termlevel_protocol::pb;

pub(super) fn from_pb_status(pb: pb::RepoStatus) -> RepoStatus {
    RepoStatus {
        repo: pb.repo,
        root: pb.root,
        branch: pb.branch,
        detached: pb.detached,
        upstream: pb.upstream,
        ahead: pb.ahead,
        behind: pb.behind,
        operation: pb.operation,
        changes: pb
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
        truncated: pb.truncated,
        error: pb.error,
    }
}

pub(super) fn from_pb_branches(pb: pb::RepoBranches) -> RepoBranches {
    RepoBranches {
        revision: pb.revision,
        unchanged: pb.unchanged,
        total: pb.total,
        branches: pb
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
        error: pb.error,
    }
}

pub(super) fn from_pb_worktrees(pb: pb::RepoWorktrees) -> RepoWorktrees {
    RepoWorktrees {
        worktrees: pb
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
        error: pb.error,
    }
}

pub(super) fn from_pb_worktree_overview(pb: pb::RepoWorktreeOverview) -> RepoWorktreeOverview {
    RepoWorktreeOverview {
        repo_root: pb.repo_root,
        common_dir: pb.common_dir,
        worktrees: pb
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
        error: pb.error,
    }
}

pub(super) fn from_pb_worktree_compare(pb: pb::RepoWorktreeCompare) -> RepoWorktreeCompare {
    RepoWorktreeCompare {
        base_oid: pb.base_oid,
        commits: pb.commits.into_iter().map(from_pb_commit).collect(),
        files: pb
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
        additions: pb.additions,
        deletions: pb.deletions,
        truncated: pb.truncated,
        error: pb.error,
    }
}

pub(super) fn from_pb_commit(pb: pb::RepoCommit) -> RepoCommit {
    RepoCommit {
        oid: pb.oid,
        short: pb.short,
        parents: pb.parents,
        author: pb.author,
        email: pb.email,
        timestamp: pb.timestamp,
        refs: pb.refs,
        ref_count: pb.ref_count,
        subject: pb.subject,
    }
}

pub(super) fn from_pb_log(pb: pb::RepoLog) -> RepoLog {
    RepoLog {
        graph: pb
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
        graph_max_lanes: pb.graph_max_lanes,
        graph_clipped: pb.graph_clipped,
        commits: pb.commits.into_iter().map(from_pb_commit).collect(),
        has_more: pb.has_more,
        truncated: pb.truncated,
        error: pb.error,
    }
}

pub(super) fn from_pb_commit_detail(
    pb: pb::RepoCommitDetail,
    fallback_oid: String,
) -> RepoCommitDetail {
    RepoCommitDetail {
        commit: pb
            .commit
            .map(from_pb_commit)
            .unwrap_or_else(|| RepoCommit::empty(fallback_oid)),
        body: pb.body,
        files: pb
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
        additions: pb.additions,
        deletions: pb.deletions,
        patch: pb.patch,
        truncated: pb.truncated,
        error: pb.error,
    }
}

pub(super) fn from_pb_revision_compare(pb: pb::RepoRevisionCompare) -> RepoRevisionCompare {
    RepoRevisionCompare {
        base_oid: pb.base_oid,
        head_oid: pb.head_oid,
        files: pb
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
        additions: pb.additions,
        deletions: pb.deletions,
        truncated: pb.truncated,
        error: pb.error,
    }
}

pub(super) fn from_pb_blame(pb: pb::RepoBlame) -> RepoBlame {
    RepoBlame {
        commits: pb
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
        spans: pb
            .spans
            .into_iter()
            .map(|s| BlameSpan {
                start_line: s.start_line,
                line_count: s.line_count,
                commit_index: s.commit_index,
                orig_line: s.orig_line,
            })
            .collect(),
        oldest_time: pb.oldest_time,
        newest_time: pb.newest_time,
        truncated: pb.truncated,
        error: pb.error,
    }
}

pub(super) fn from_pb_stashes(pb: pb::RepoStashes) -> RepoStashes {
    RepoStashes {
        stashes: pb
            .stashes
            .into_iter()
            .map(|s| RepoStash {
                index: s.index,
                reference: s.reference,
                message: s.message,
                timestamp: s.timestamp,
            })
            .collect(),
        error: pb.error,
    }
}
