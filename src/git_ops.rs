//! NSH `GitOps` module forwarding explicit Git mutations to `termleveld`.

use crate::core_client::workspace::git_ops as rpc;
use nsh_core::prelude::*;

/// Explicit branch and worktree operations backed by `termleveld`.
#[module]
pub struct GitOps;

#[module]
impl GitOps {
    /// Fetches from the default remote configured for the current branch.
    pub async fn fetch(root: String, host_id: Option<String>) -> Result<String, String> {
        rpc::fetch(root, host_id).await
    }

    /// Fetches and fast-forwards the current branch from its upstream.
    pub async fn pull(root: String, host_id: Option<String>) -> Result<String, String> {
        rpc::pull(root, host_id).await
    }

    /// Pushes the current branch to its configured upstream without forcing.
    pub async fn push(root: String, host_id: Option<String>) -> Result<String, String> {
        rpc::push(root, host_id).await
    }

    /// Switches the worktree that contains `root` to a local branch or remote tracking branch.
    pub async fn checkout(
        root: String,
        branch: String,
        host_id: Option<String>,
    ) -> Result<String, String> {
        rpc::checkout(root, branch, host_id).await
    }

    /// Creates a branch from `start` (a commit, ref or `HEAD`) and optionally checks it out.
    pub async fn create_branch(
        root: String,
        name: String,
        start: String,
        checkout: bool,
        host_id: Option<String>,
    ) -> Result<String, String> {
        rpc::create_branch(root, name, start, checkout, host_id).await
    }

    /// Deletes a local branch that Git considers merged.
    pub async fn delete_branch(
        root: String,
        name: String,
        host_id: Option<String>,
    ) -> Result<String, String> {
        rpc::delete_branch(root, name, host_id).await
    }

    /// Adds a worktree at `path` for an existing local branch.
    pub async fn add_worktree(
        root: String,
        path: String,
        branch: String,
        host_id: Option<String>,
    ) -> Result<String, String> {
        rpc::add_worktree(root, path, branch, host_id).await
    }

    /// Removes a linked worktree without force.
    pub async fn remove_worktree(
        root: String,
        path: String,
        host_id: Option<String>,
    ) -> Result<String, String> {
        rpc::remove_worktree(root, path, host_id).await
    }

    /// Prevents Git from pruning or removing a worktree.
    pub async fn lock_worktree(
        root: String,
        path: String,
        host_id: Option<String>,
    ) -> Result<String, String> {
        rpc::lock_worktree(root, path, host_id).await
    }

    /// Allows a worktree to be pruned or removed again.
    pub async fn unlock_worktree(
        root: String,
        path: String,
        host_id: Option<String>,
    ) -> Result<String, String> {
        rpc::unlock_worktree(root, path, host_id).await
    }

    /// Removes worktree administrative records whose folders are gone.
    pub async fn prune_worktrees(root: String, host_id: Option<String>) -> Result<String, String> {
        rpc::prune_worktrees(root, host_id).await
    }
}
