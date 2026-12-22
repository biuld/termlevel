//! `GitService` read-only gRPC forwarding backed by per-lease cancel barriers.

mod convert;
mod lease;

pub(crate) use lease::{cancel_lease, cancel_read, close_lease, open_lease};

use crate::{
    core_client::{
        host_client,
        transport::{RpcChannel, git_client},
    },
    git::{
        RepoBlame, RepoBranches, RepoCommitDetail, RepoDiffContent, RepoLog, RepoStatus,
        RepoWorktreeCompare, RepoWorktreeOverview, RepoWorktrees,
    },
};
use convert::{
    from_pb_blame, from_pb_branches, from_pb_commit_detail, from_pb_log, from_pb_status,
    from_pb_worktree_compare, from_pb_worktree_overview, from_pb_worktrees,
};
use lease::{await_barriers, ensure_remote_owner, resolve_read};
use std::future::Future;
use termlevel_protocol::pb::{
    GitBlameRequest, GitBranchPageRequest, GitBranchesRequest, GitCommitFileDiffRequest,
    GitCommitRequest, GitDiffRequest, GitFormatPatchRequest, GitIgnoredRequest, GitLogRequest,
    GitMatchRefsRequest, GitResumeHistoryRequest, GitRootOwnerRequest, GitWorktreeCompareRequest,
};

async fn run_git_read<T, F, Fut>(owner: u32, channel: &'static str, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(RpcChannel, u32) -> Fut + Send + 'static,
    Fut: Future<Output = Result<T, String>> + Send + 'static,
{
    let resolved = resolve_read(owner, channel)?;
    let cli = host_client(Some(&resolved.host_id))?;
    let (ch, client_id, conn_epoch) = cli.workspace_channel_with_epoch_async().await?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    cli.runtime().spawn(async move {
        let mut resolved = resolved;
        let barriers = std::mem::take(&mut resolved.barriers);
        await_barriers(barriers).await;
        let result = match ensure_remote_owner(owner, &ch, client_id, conn_epoch, &resolved).await {
            Ok(remote_owner) => f(ch, remote_owner).await,
            Err(err) => Err(err),
        };
        let _ = tx.send(result);
    });
    rx.await
        .map_err(|_| "Workspace RPC task cancelled.".to_owned())?
}

pub(crate) async fn status(root: String, owner: u32) -> RepoStatus {
    run_git_read(owner, "status", move |ch, remote_owner| async move {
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
    run_git_read(owner, "ignored", move |ch, remote_owner| async move {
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
    run_git_read(owner, "diff", move |ch, remote_owner| async move {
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

pub(crate) async fn diff_content(
    root: String,
    path: String,
    mode: String,
    owner: u32,
) -> Result<RepoDiffContent, String> {
    run_git_read(owner, "diff", move |ch, remote_owner| async move {
        let req = GitDiffRequest {
            root,
            path,
            mode,
            owner: remote_owner,
        };
        match git_client(ch.clone()).diff_content(req.clone()).await {
            Ok(resp) => {
                let inner = resp.into_inner();
                Ok(RepoDiffContent {
                    patch: inner.patch,
                    old_text: inner.old_text,
                    new_text: inner.new_text,
                })
            }
            Err(e) if e.code() == tonic::Code::Unimplemented => {
                let patch = git_client(ch)
                    .diff(req)
                    .await
                    .map(|r| r.into_inner().value)
                    .map_err(|err| err.message().to_owned())?;
                Ok(RepoDiffContent {
                    patch,
                    old_text: None,
                    new_text: None,
                })
            }
            Err(e) => Err(e.message().to_owned()),
        }
    })
    .await
}

pub(crate) async fn branches(root: String, revision: String, owner: u32) -> RepoBranches {
    run_git_read(owner, "branches", move |ch, remote_owner| async move {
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
    run_git_read(owner, "branch-page", move |ch, remote_owner| async move {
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
    run_git_read(owner, "worktrees", move |ch, remote_owner| async move {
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

pub(crate) async fn worktree_overview(root: String, owner: u32) -> RepoWorktreeOverview {
    run_git_read(
        owner,
        "worktree-overview",
        move |ch, remote_owner| async move {
            match git_client(ch)
                .worktree_overview(GitRootOwnerRequest {
                    root,
                    owner: remote_owner,
                })
                .await
            {
                Ok(resp) => Ok(from_pb_worktree_overview(resp.into_inner())),
                Err(e) if e.code() == tonic::Code::Unimplemented => {
                    Ok(RepoWorktreeOverview::default())
                }
                Err(e) => Err(e.message().to_owned()),
            }
        },
    )
    .await
    .unwrap_or_else(RepoWorktreeOverview::failed)
}

pub(crate) async fn worktree_compare(
    root: String,
    base_ref: String,
    owner: u32,
) -> RepoWorktreeCompare {
    run_git_read(
        owner,
        "worktree-compare",
        move |ch, remote_owner| async move {
            match git_client(ch)
                .worktree_compare(GitWorktreeCompareRequest {
                    root,
                    base_ref,
                    owner: remote_owner,
                })
                .await
            {
                Ok(resp) => Ok(from_pb_worktree_compare(resp.into_inner())),
                Err(e) if e.code() == tonic::Code::Unimplemented => {
                    Ok(RepoWorktreeCompare::default())
                }
                Err(e) => Err(e.message().to_owned()),
            }
        },
    )
    .await
    .unwrap_or_else(RepoWorktreeCompare::failed)
}

pub(crate) async fn log(root: String, scope: String, limit: u32, skip: u32, owner: u32) -> RepoLog {
    run_git_read(owner, "log", move |ch, remote_owner| async move {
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
    run_git_read(owner, "resume", move |ch, remote_owner| async move {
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
    run_git_read(owner, "search", move |ch, remote_owner| async move {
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

pub(crate) async fn commit(
    root: String,
    oid: String,
    parent_index: u32,
    owner: u32,
) -> RepoCommitDetail {
    let fallback = oid.clone();
    let fallback_inner = oid.clone();
    run_git_read(owner, "commit", move |ch, remote_owner| async move {
        git_client(ch)
            .commit(GitCommitRequest {
                root,
                oid,
                owner: remote_owner,
                parent_index,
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
    parent_index: u32,
    owner: u32,
) -> Result<String, String> {
    run_git_read(owner, "commit-diff", move |ch, remote_owner| async move {
        git_client(ch)
            .commit_file_diff(GitCommitFileDiffRequest {
                root,
                oid,
                path,
                owner: remote_owner,
                parent_index,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn commit_file_content(
    root: String,
    oid: String,
    path: String,
    parent_index: u32,
    owner: u32,
) -> Result<RepoDiffContent, String> {
    run_git_read(owner, "commit-diff", move |ch, remote_owner| async move {
        let req = GitCommitFileDiffRequest {
            root,
            oid,
            path,
            owner: remote_owner,
            parent_index,
        };
        match git_client(ch.clone())
            .commit_file_content(req.clone())
            .await
        {
            Ok(resp) => {
                let inner = resp.into_inner();
                Ok(RepoDiffContent {
                    patch: inner.patch,
                    old_text: inner.old_text,
                    new_text: inner.new_text,
                })
            }
            Err(e) if e.code() == tonic::Code::Unimplemented => {
                let patch = git_client(ch)
                    .commit_file_diff(req)
                    .await
                    .map(|r| r.into_inner().value)
                    .map_err(|err| err.message().to_owned())?;
                Ok(RepoDiffContent {
                    patch,
                    old_text: None,
                    new_text: None,
                })
            }
            Err(e) => Err(e.message().to_owned()),
        }
    })
    .await
}

pub(crate) async fn format_patch(
    root: String,
    oids: Vec<String>,
    owner: u32,
) -> Result<String, String> {
    run_git_read(owner, "format-patch", move |ch, remote_owner| async move {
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
    run_git_read(owner, "blame", move |ch, remote_owner| async move {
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
