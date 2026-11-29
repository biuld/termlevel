//! `GitService` gRPC calls and Protobuf-to-JsObject conversions.

use super::run_async_on;
use crate::{
    core_client::{
        host_client, normalize_host_id,
        timeout::{CONTROL_RPC_TIMEOUT, block_on_opt},
        transport::git_client,
    },
    git::{
        GraphEdge, GraphRow, RepoBranch, RepoBranches, RepoCommit, RepoCommitDetail,
        RepoCommitFile, RepoEntry, RepoLog, RepoStatus, RepoWorktree, RepoWorktrees,
    },
};
use std::{
    collections::HashMap,
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicU32, Ordering},
    },
};
use termlevel_protocol::pb::{
    self, GitBranchPageRequest, GitBranchesRequest, GitCancelReadRequest, GitCommitFileDiffRequest,
    GitCommitRequest, GitDiffRequest, GitFormatPatchRequest, GitIgnoredRequest, GitLogRequest,
    GitMatchRefsRequest, GitOpenLeaseRequest, GitResumeHistoryRequest, GitRootOwnerRequest,
    U32Value,
};

struct LeaseBinding {
    host_id: String,
    remote_id: u32,
}

static NEXT_LOCAL_LEASE: AtomicU32 = AtomicU32::new(1);
static LEASE_HOSTS: OnceLock<Mutex<HashMap<u32, LeaseBinding>>> = OnceLock::new();

fn lease_table() -> &'static Mutex<HashMap<u32, LeaseBinding>> {
    LEASE_HOSTS.get_or_init(Default::default)
}

fn resolve_lease(owner: u32) -> (Option<String>, u32) {
    if owner == 0 {
        return (None, 0);
    }
    let guard = lease_table().lock().unwrap_or_else(|e| e.into_inner());
    match guard.get(&owner) {
        Some(binding) => (Some(binding.host_id.clone()), binding.remote_id),
        None => (None, owner),
    }
}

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

pub(crate) fn open_lease(host_id: Option<String>) -> u32 {
    let key = normalize_host_id(host_id.as_deref()).to_owned();
    let Ok(cli) = host_client(Some(&key)) else {
        return 0;
    };
    let Ok((ch, client_id)) = cli.workspace_channel() else {
        return 0;
    };
    let remote_id = block_on_opt(cli.runtime(), CONTROL_RPC_TIMEOUT, async move {
        git_client(ch)
            .open_lease(GitOpenLeaseRequest { client_id })
            .await
            .map(|r| r.into_inner().value)
            .unwrap_or(0)
    })
    .unwrap_or(0);
    if remote_id == 0 {
        return 0;
    }
    let local_id = NEXT_LOCAL_LEASE.fetch_add(1, Ordering::Relaxed);
    lease_table()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(
            local_id,
            LeaseBinding {
                host_id: key,
                remote_id,
            },
        );
    local_id
}

pub(crate) fn cancel_lease(id: u32) {
    let (host_id, remote_id) = resolve_lease(id);
    let Ok(cli) = host_client(host_id.as_deref()) else {
        return;
    };
    let Ok((ch, _)) = cli.workspace_channel() else {
        return;
    };
    cli.runtime().spawn(async move {
        let _ = git_client(ch)
            .cancel_lease(U32Value { value: remote_id })
            .await;
    });
}

pub(crate) fn cancel_read(id: u32, channel: String) {
    let (host_id, remote_id) = resolve_lease(id);
    let Ok(cli) = host_client(host_id.as_deref()) else {
        return;
    };
    let Ok((ch, _)) = cli.workspace_channel() else {
        return;
    };
    cli.runtime().spawn(async move {
        let _ = git_client(ch)
            .cancel_read(GitCancelReadRequest {
                owner: remote_id,
                channel,
            })
            .await;
    });
}

pub(crate) fn close_lease(id: u32) {
    let binding = lease_table()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id);
    let (host_id, remote_id) = match binding {
        Some(b) => (Some(b.host_id), b.remote_id),
        None => (None, id),
    };
    let Ok(cli) = host_client(host_id.as_deref()) else {
        return;
    };
    let Ok((ch, _)) = cli.workspace_channel() else {
        return;
    };
    cli.runtime().spawn(async move {
        let _ = git_client(ch)
            .close_lease(U32Value { value: remote_id })
            .await;
    });
}

pub(crate) async fn status(root: String, owner: u32) -> RepoStatus {
    let (host_id, remote_owner) = resolve_lease(owner);
    run_async_on(host_id, move |ch, _| async move {
        git_client(ch)
            .status(GitRootOwnerRequest {
                root,
                owner: remote_owner,
            })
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
    let (host_id, remote_owner) = resolve_lease(owner);
    run_async_on(host_id, move |ch, _| async move {
        git_client(ch)
            .ignored(GitIgnoredRequest {
                root,
                paths,
                owner: remote_owner,
            })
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
    let (host_id, remote_owner) = resolve_lease(owner);
    run_async_on(host_id, move |ch, _| async move {
        git_client(ch)
            .diff(GitDiffRequest {
                root,
                path,
                mode,
                owner: remote_owner,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn branches(root: String, revision: String, owner: u32) -> RepoBranches {
    let (host_id, remote_owner) = resolve_lease(owner);
    run_async_on(host_id, move |ch, _| async move {
        git_client(ch)
            .branches(GitBranchesRequest {
                root,
                revision,
                owner: remote_owner,
            })
            .await
            .map(|r| from_pb_branches(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or_else(RepoBranches::failed)
}

pub(crate) async fn branch_page(revision: String, offset: u32, owner: u32) -> RepoBranches {
    let (host_id, remote_owner) = resolve_lease(owner);
    run_async_on(host_id, move |ch, _| async move {
        git_client(ch)
            .branch_page(GitBranchPageRequest {
                revision,
                offset,
                owner: remote_owner,
            })
            .await
            .map(|r| from_pb_branches(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or_else(RepoBranches::failed)
}

pub(crate) async fn worktrees(root: String, owner: u32) -> RepoWorktrees {
    let (host_id, remote_owner) = resolve_lease(owner);
    run_async_on(host_id, move |ch, _| async move {
        git_client(ch)
            .worktrees(GitRootOwnerRequest {
                root,
                owner: remote_owner,
            })
            .await
            .map(|r| from_pb_worktrees(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or_else(RepoWorktrees::failed)
}

pub(crate) async fn log(root: String, scope: String, limit: u32, skip: u32, owner: u32) -> RepoLog {
    let (host_id, remote_owner) = resolve_lease(owner);
    run_async_on(host_id, move |ch, _| async move {
        git_client(ch)
            .log(GitLogRequest {
                root,
                scope,
                limit,
                skip,
                owner: remote_owner,
            })
            .await
            .map(|r| from_pb_log(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or_else(RepoLog::failed)
}

pub(crate) async fn resume_history(root: String, scope: String, count: u32, owner: u32) -> bool {
    let (host_id, remote_owner) = resolve_lease(owner);
    run_async_on(host_id, move |ch, _| async move {
        git_client(ch)
            .resume_history(GitResumeHistoryRequest {
                root,
                scope,
                count,
                owner: remote_owner,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or(false)
}

pub(crate) async fn match_refs(query: String, owner: u32) -> Result<Vec<String>, String> {
    let (host_id, remote_owner) = resolve_lease(owner);
    run_async_on(host_id, move |ch, _| async move {
        git_client(ch)
            .match_refs(GitMatchRefsRequest {
                query,
                owner: remote_owner,
            })
            .await
            .map(|r| r.into_inner().values)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn commit(root: String, oid: String, owner: u32) -> RepoCommitDetail {
    let (host_id, remote_owner) = resolve_lease(owner);
    let fallback = oid.clone();
    let fallback_inner = oid.clone();
    run_async_on(host_id, move |ch, _| async move {
        git_client(ch)
            .commit(GitCommitRequest {
                root,
                oid,
                owner: remote_owner,
            })
            .await
            .map(|r| from_pb_commit_detail(r.into_inner(), fallback_inner))
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or_else(|error| RepoCommitDetail::failed(fallback, error))
}

pub(crate) async fn commit_file_diff(
    root: String,
    oid: String,
    path: String,
    owner: u32,
) -> Result<String, String> {
    let (host_id, remote_owner) = resolve_lease(owner);
    run_async_on(host_id, move |ch, _| async move {
        git_client(ch)
            .commit_file_diff(GitCommitFileDiffRequest {
                root,
                oid,
                path,
                owner: remote_owner,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn format_patch(
    root: String,
    oids: Vec<String>,
    owner: u32,
) -> Result<String, String> {
    let (host_id, remote_owner) = resolve_lease(owner);
    run_async_on(host_id, move |ch, _| async move {
        git_client(ch)
            .format_patch(GitFormatPatchRequest {
                root,
                oids,
                owner: remote_owner,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}
