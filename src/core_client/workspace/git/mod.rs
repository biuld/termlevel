//! `GitService` read-only gRPC forwarding backed by per-lease cancel barriers.

mod convert;
mod lease;

pub(crate) use lease::{cancel_lease, cancel_read, close_lease, open_lease};

use super::run_async_on;
use crate::{
    core_client::transport::git_client,
    git::{RepoBlame, RepoBranches, RepoCommitDetail, RepoLog, RepoStatus, RepoWorktrees},
};
use convert::{
    from_pb_blame, from_pb_branches, from_pb_commit_detail, from_pb_log, from_pb_status,
    from_pb_worktrees,
};
use lease::{await_barriers, resolve_read};
use termlevel_protocol::pb::{
    GitBlameRequest, GitBranchPageRequest, GitBranchesRequest, GitCommitFileDiffRequest,
    GitCommitRequest, GitDiffRequest, GitFormatPatchRequest, GitIgnoredRequest, GitLogRequest,
    GitMatchRefsRequest, GitResumeHistoryRequest, GitRootOwnerRequest,
};

pub(crate) async fn status(root: String, owner: u32) -> RepoStatus {
    let (host_id, remote_owner, barriers) = resolve_read(owner, "status");
    run_async_on(host_id, move |ch, _| async move {
        await_barriers(barriers).await;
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
    let (host_id, remote_owner, barriers) = resolve_read(owner, "ignored");
    run_async_on(host_id, move |ch, _| async move {
        await_barriers(barriers).await;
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
    let (host_id, remote_owner, barriers) = resolve_read(owner, "diff");
    run_async_on(host_id, move |ch, _| async move {
        await_barriers(barriers).await;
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
    let (host_id, remote_owner, barriers) = resolve_read(owner, "branches");
    run_async_on(host_id, move |ch, _| async move {
        await_barriers(barriers).await;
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
    let (host_id, remote_owner, barriers) = resolve_read(owner, "branch-page");
    run_async_on(host_id, move |ch, _| async move {
        await_barriers(barriers).await;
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
    let (host_id, remote_owner, barriers) = resolve_read(owner, "worktrees");
    run_async_on(host_id, move |ch, _| async move {
        await_barriers(barriers).await;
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
    let (host_id, remote_owner, barriers) = resolve_read(owner, "log");
    run_async_on(host_id, move |ch, _| async move {
        await_barriers(barriers).await;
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
    let (host_id, remote_owner, barriers) = resolve_read(owner, "resume");
    run_async_on(host_id, move |ch, _| async move {
        await_barriers(barriers).await;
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
    let (host_id, remote_owner, barriers) = resolve_read(owner, "search");
    run_async_on(host_id, move |ch, _| async move {
        await_barriers(barriers).await;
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
    let (host_id, remote_owner, barriers) = resolve_read(owner, "commit");
    let fallback = oid.clone();
    let fallback_inner = oid.clone();
    run_async_on(host_id, move |ch, _| async move {
        await_barriers(barriers).await;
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
    let (host_id, remote_owner, barriers) = resolve_read(owner, "commit-diff");
    run_async_on(host_id, move |ch, _| async move {
        await_barriers(barriers).await;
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
    let (host_id, remote_owner, barriers) = resolve_read(owner, "format-patch");
    run_async_on(host_id, move |ch, _| async move {
        await_barriers(barriers).await;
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

pub(crate) async fn blame(
    root: String,
    path: String,
    ignore_whitespace: bool,
    owner: u32,
) -> RepoBlame {
    let (host_id, remote_owner, barriers) = resolve_read(owner, "blame");
    run_async_on(host_id, move |ch, _| async move {
        await_barriers(barriers).await;
        match git_client(ch)
            .blame(GitBlameRequest {
                root,
                path,
                owner: remote_owner,
                ignore_whitespace,
            })
            .await
        {
            Ok(resp) => Ok(from_pb_blame(resp.into_inner())),
            Err(e) if e.code() == tonic::Code::Unimplemented => Ok(RepoBlame::default()),
            Err(e) => Err(e.message().to_owned()),
        }
    })
    .await
    .unwrap_or_else(RepoBlame::failed)
}
