//! `GitOpsService` gRPC calls.

use super::run_async_on;
use crate::core_client::transport::git_ops_client;
use termlevel_protocol::pb::{
    GitAddWorktreeRequest, GitApplyPatchRequest, GitBranchNameRequest, GitCommitWriteRequest,
    GitCreateBranchRequest, GitDiscardPathsRequest, GitPathsRequest, GitRootRequest,
    GitWorktreePathRequest,
};

pub(crate) async fn fetch(root: String, host_id: Option<String>) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .fetch(GitRootRequest { root })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn pull(root: String, host_id: Option<String>) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .pull(GitRootRequest { root })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn push(root: String, host_id: Option<String>) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .push(GitRootRequest { root })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn checkout(
    root: String,
    name: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .checkout(GitBranchNameRequest { root, name })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn create_branch(
    root: String,
    name: String,
    start: String,
    checkout: bool,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .create_branch(GitCreateBranchRequest {
                root,
                name,
                start,
                checkout,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn delete_branch(
    root: String,
    name: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .delete_branch(GitBranchNameRequest { root, name })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn add_worktree(
    root: String,
    path: String,
    branch: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .add_worktree(GitAddWorktreeRequest { root, path, branch })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn remove_worktree(
    root: String,
    path: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .remove_worktree(GitWorktreePathRequest { root, path })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn lock_worktree(
    root: String,
    path: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .lock_worktree(GitWorktreePathRequest { root, path })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn unlock_worktree(
    root: String,
    path: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .unlock_worktree(GitWorktreePathRequest { root, path })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn prune_worktrees(
    root: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .prune_worktrees(GitRootRequest { root })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn stage_paths(
    root: String,
    paths: Vec<String>,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .stage_paths(GitPathsRequest { root, paths })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn unstage_paths(
    root: String,
    paths: Vec<String>,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .unstage_paths(GitPathsRequest { root, paths })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn discard_paths(
    root: String,
    paths: Vec<String>,
    include_untracked: bool,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .discard_paths(GitDiscardPathsRequest {
                root,
                paths,
                include_untracked,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn apply_patch(
    root: String,
    patch: String,
    cached: bool,
    reverse: bool,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .apply_patch(GitApplyPatchRequest {
                root,
                patch,
                cached,
                reverse,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn commit_changes(
    root: String,
    message: String,
    amend: bool,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .commit_changes(GitCommitWriteRequest {
                root,
                message,
                amend,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}
