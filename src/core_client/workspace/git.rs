//! `GitService` gRPC calls and Protobuf-to-JsObject conversions.

use super::run_async;
use crate::{
    core_client::{client, transport::git_client},
    git::{
        GraphEdge, GraphRow, RepoBranch, RepoBranches, RepoCommit, RepoCommitDetail,
        RepoCommitFile, RepoEntry, RepoLog, RepoStatus, RepoWorktree, RepoWorktrees,
    },
};
use termlevel_protocol::pb::{
    self, GitBranchPageRequest, GitBranchesRequest, GitCancelReadRequest, GitCommitRequest,
    GitDiffRequest, GitFormatPatchRequest, GitIgnoredRequest, GitLogRequest, GitMatchRefsRequest,
    GitOpenLeaseRequest, GitResumeHistoryRequest, GitRootOwnerRequest, U32Value,
};

fn from_pb_status(pb: pb::RepoStatus) -> RepoStatus {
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

fn from_pb_branches(pb: pb::RepoBranches) -> RepoBranches {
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

fn from_pb_worktrees(pb: pb::RepoWorktrees) -> RepoWorktrees {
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

fn from_pb_commit(pb: pb::RepoCommit) -> RepoCommit {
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

fn from_pb_log(pb: pb::RepoLog) -> RepoLog {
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

fn from_pb_commit_detail(pb: pb::RepoCommitDetail, fallback_oid: String) -> RepoCommitDetail {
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

pub(crate) fn open_lease() -> u32 {
    let Ok((ch, client_id)) = client().workspace_channel() else {
        return 0;
    };
    client().runtime().block_on(async move {
        git_client(ch)
            .open_lease(GitOpenLeaseRequest { client_id })
            .await
            .map(|r| r.into_inner().value)
            .unwrap_or(0)
    })
}

pub(crate) fn cancel_lease(id: u32) {
    let Ok((ch, _)) = client().workspace_channel() else {
        return;
    };
    client().runtime().spawn(async move {
        let _ = git_client(ch).cancel_lease(U32Value { value: id }).await;
    });
}

pub(crate) fn cancel_read(id: u32, channel: String) {
    let Ok((ch, _)) = client().workspace_channel() else {
        return;
    };
    client().runtime().spawn(async move {
        let _ = git_client(ch)
            .cancel_read(GitCancelReadRequest { owner: id, channel })
            .await;
    });
}

pub(crate) fn close_lease(id: u32) {
    let Ok((ch, _)) = client().workspace_channel() else {
        return;
    };
    client().runtime().spawn(async move {
        let _ = git_client(ch).close_lease(U32Value { value: id }).await;
    });
}

pub(crate) async fn status(root: String, owner: u32) -> RepoStatus {
    run_async(move |ch, _| async move {
        git_client(ch)
            .status(GitRootOwnerRequest { root, owner })
            .await
            .map(|r| from_pb_status(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or_else(RepoStatus::failed)
}

pub(crate) async fn ignored(
    root: String,
    paths: Vec<String>,
    owner: u32,
) -> Result<Vec<String>, String> {
    run_async(move |ch, _| async move {
        git_client(ch)
            .ignored(GitIgnoredRequest { root, paths, owner })
            .await
            .map(|r| r.into_inner().values)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn diff(
    root: String,
    path: String,
    mode: String,
    owner: u32,
) -> Result<String, String> {
    run_async(move |ch, _| async move {
        git_client(ch)
            .diff(GitDiffRequest {
                root,
                path,
                mode,
                owner,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn branches(root: String, revision: String, owner: u32) -> RepoBranches {
    run_async(move |ch, _| async move {
        git_client(ch)
            .branches(GitBranchesRequest {
                root,
                revision,
                owner,
            })
            .await
            .map(|r| from_pb_branches(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or_else(RepoBranches::failed)
}

pub(crate) async fn branch_page(revision: String, offset: u32, owner: u32) -> RepoBranches {
    run_async(move |ch, _| async move {
        git_client(ch)
            .branch_page(GitBranchPageRequest {
                revision,
                offset,
                owner,
            })
            .await
            .map(|r| from_pb_branches(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or_else(RepoBranches::failed)
}

pub(crate) async fn worktrees(root: String, owner: u32) -> RepoWorktrees {
    run_async(move |ch, _| async move {
        git_client(ch)
            .worktrees(GitRootOwnerRequest { root, owner })
            .await
            .map(|r| from_pb_worktrees(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or_else(RepoWorktrees::failed)
}

pub(crate) async fn log(root: String, scope: String, limit: u32, skip: u32, owner: u32) -> RepoLog {
    run_async(move |ch, _| async move {
        git_client(ch)
            .log(GitLogRequest {
                root,
                scope,
                limit,
                skip,
                owner,
            })
            .await
            .map(|r| from_pb_log(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or_else(RepoLog::failed)
}

pub(crate) async fn resume_history(root: String, scope: String, count: u32, owner: u32) -> bool {
    run_async(move |ch, _| async move {
        git_client(ch)
            .resume_history(GitResumeHistoryRequest {
                root,
                scope,
                count,
                owner,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or(false)
}

pub(crate) async fn match_refs(query: String, owner: u32) -> Result<Vec<String>, String> {
    run_async(move |ch, _| async move {
        git_client(ch)
            .match_refs(GitMatchRefsRequest { query, owner })
            .await
            .map(|r| r.into_inner().values)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn commit(root: String, oid: String, owner: u32) -> RepoCommitDetail {
    let fallback = oid.clone();
    let fallback_inner = oid.clone();
    run_async(move |ch, _| async move {
        git_client(ch)
            .commit(GitCommitRequest { root, oid, owner })
            .await
            .map(|r| from_pb_commit_detail(r.into_inner(), fallback_inner))
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or_else(|error| RepoCommitDetail::failed(fallback, error))
}

pub(crate) async fn format_patch(
    root: String,
    oids: Vec<String>,
    owner: u32,
) -> Result<String, String> {
    run_async(move |ch, _| async move {
        git_client(ch)
            .format_patch(GitFormatPatchRequest { root, oids, owner })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}
