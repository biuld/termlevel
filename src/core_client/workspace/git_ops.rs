//! `GitOpsService` gRPC calls.

use super::run_async_on;
use crate::core_client::transport::git_ops_client;
use termlevel_protocol::pb::{
    GitAddWorktreeRequest, GitApplyPatchRequest, GitBranchNameRequest, GitCommitOidRequest,
    GitCommitWriteRequest, GitCreateBranchRequest, GitCreateTagRequest, GitDiscardPathsRequest,
    GitPathsRequest, GitRenameBranchRequest, GitRootRequest, GitStashEntryRequest,
    GitStashPushRequest, GitTagNameRequest, GitWorktreePathRequest,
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
            .checkout(GitBranchNameRequest {
                root,
                name,
                force: false,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn smart_checkout(
    root: String,
    name: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .smart_checkout(GitBranchNameRequest {
                root,
                name,
                force: false,
            })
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

pub(crate) async fn rename_branch(
    root: String,
    old_name: String,
    new_name: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .rename_branch(GitRenameBranchRequest {
                root,
                old_name,
                new_name,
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
    force: bool,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .delete_branch(GitBranchNameRequest { root, name, force })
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

pub(crate) async fn stash_push(
    root: String,
    message: String,
    include_untracked: bool,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .stash_push(GitStashPushRequest {
                root,
                message,
                include_untracked,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn stash_apply(
    root: String,
    index: u32,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .stash_apply(GitStashEntryRequest { root, index })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn stash_pop(
    root: String,
    index: u32,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .stash_pop(GitStashEntryRequest { root, index })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn stash_drop(
    root: String,
    index: u32,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .stash_drop(GitStashEntryRequest { root, index })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn create_tag(
    root: String,
    name: String,
    target: String,
    message: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .create_tag(GitCreateTagRequest {
                root,
                name,
                target,
                message,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn delete_tag(
    root: String,
    name: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .delete_tag(GitTagNameRequest { root, name })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn push_tag(
    root: String,
    name: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .push_tag(GitTagNameRequest { root, name })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn cherry_pick(
    root: String,
    oid: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .cherry_pick(GitCommitOidRequest { root, oid })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn revert_commit(
    root: String,
    oid: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .revert_commit(GitCommitOidRequest { root, oid })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn abort_operation(
    root: String,
    host_id: Option<String>,
) -> Result<String, String> {
    run_async_on(host_id, move |ch, _| async move {
        git_ops_client(ch)
            .abort_operation(GitRootRequest { root })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}
