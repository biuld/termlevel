//! Explicit Git operations for Changes and History panels.
//!
//! Reads stay in `git`; this module owns explicit working-tree, branch, remote
//! and worktree mutations serialized per repository common-dir via `gate`.

use std::{path::Path, time::Duration};

use crate::git;
mod gate;
mod stash_history;
mod working_tree;
mod worktree_ops;

const OP_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_OUTPUT: usize = 512 * 1024;

async fn run_gated(
    root: String,
    label: &'static str,
    action: impl FnOnce(&Path, &Path) -> Result<String, String> + Send + 'static,
) -> Result<String, String> {
    match crate::runtime::spawn_blocking(move || gate::run(&root, action)).await {
        Ok(result) => result,
        Err(_) => Err(format!("The Git {label} task failed.")),
    }
}

/// Explicit working-tree, branch, remote and worktree operations via the system Git CLI.
pub struct GitOps;

impl GitOps {
    /// Fetches from the default remote configured for the current branch.
    pub async fn fetch(root: String) -> Result<String, String> {
        run_gated(root, "fetch", fetch_in).await
    }

    /// Fetches and fast-forwards the current branch from its upstream.
    pub async fn pull(root: String) -> Result<String, String> {
        run_gated(root, "pull", pull_in).await
    }

    /// Pushes the current branch to its configured upstream without forcing.
    pub async fn push(root: String) -> Result<String, String> {
        run_gated(root, "push", push_in).await
    }

    /// Switches the worktree that contains `root` to a local branch, or creates
    /// a tracking branch for a remote one.
    pub async fn checkout(root: String, branch: String) -> Result<String, String> {
        run_gated(root, "checkout", move |git, repo_root| {
            checkout_in(git, repo_root, &branch)
        })
        .await
    }

    /// Stashes local changes, checks out `branch`, and pops the stashed changes back onto it.
    pub async fn smart_checkout(root: String, branch: String) -> Result<String, String> {
        run_gated(root, "checkout", move |git, repo_root| {
            stash_history::smart_checkout_in(git, repo_root, &branch)
        })
        .await
    }

    /// Creates a branch from `start` (a commit, ref or `HEAD`) and optionally
    /// checks it out.
    pub async fn create_branch(
        root: String,
        name: String,
        start: String,
        checkout: bool,
    ) -> Result<String, String> {
        run_gated(root, "branch", move |git, repo_root| {
            create_branch_in(git, repo_root, &name, &start, checkout)
        })
        .await
    }

    /// Renames a local branch (`git branch -m`).
    pub async fn rename_branch(
        root: String,
        old_name: String,
        new_name: String,
    ) -> Result<String, String> {
        run_gated(root, "branch", move |git, repo_root| {
            stash_history::rename_branch_in(git, repo_root, &old_name, &new_name)
        })
        .await
    }

    /// Deletes a local branch (`-d`, or `-D` when `force` is explicitly confirmed).
    pub async fn delete_branch(root: String, name: String, force: bool) -> Result<String, String> {
        run_gated(root, "branch", move |git, repo_root| {
            delete_branch_in(git, repo_root, &name, force)
        })
        .await
    }

    /// Adds a worktree at `path` for an existing or newly created local branch.
    pub async fn add_worktree(
        root: String,
        path: String,
        branch: String,
    ) -> Result<String, String> {
        run_gated(root, "worktree", move |git, repo_root| {
            worktree_ops::add_worktree_in(git, repo_root, &path, &branch)
        })
        .await
    }

    /// Removes a linked worktree without force.
    pub async fn remove_worktree(root: String, path: String) -> Result<String, String> {
        run_gated(root, "worktree", move |git, repo_root| {
            worktree_ops::remove_worktree_in(git, repo_root, &path)
        })
        .await
    }

    /// Prevents Git from pruning or removing a worktree.
    pub async fn lock_worktree(root: String, path: String) -> Result<String, String> {
        run_gated(root, "worktree", move |git, repo_root| {
            worktree_ops::flag_worktree_in(git, repo_root, &path, "lock")
        })
        .await
    }

    /// Allows a worktree to be pruned or removed again.
    pub async fn unlock_worktree(root: String, path: String) -> Result<String, String> {
        run_gated(root, "worktree", move |git, repo_root| {
            worktree_ops::flag_worktree_in(git, repo_root, &path, "unlock")
        })
        .await
    }

    /// Removes worktree administrative records whose folders are gone.
    pub async fn prune_worktrees(root: String) -> Result<String, String> {
        run_gated(root, "worktree", worktree_ops::prune_worktrees_in).await
    }

    /// Stages `paths` (or all changes when `paths` is empty).
    pub async fn stage_paths(root: String, paths: Vec<String>) -> Result<String, String> {
        run_gated(root, "stage", move |git, repo_root| {
            working_tree::stage_paths_in(git, repo_root, &paths)
        })
        .await
    }

    /// Unstages `paths` (or all staged changes when `paths` is empty).
    pub async fn unstage_paths(root: String, paths: Vec<String>) -> Result<String, String> {
        run_gated(root, "unstage", move |git, repo_root| {
            working_tree::unstage_paths_in(git, repo_root, &paths)
        })
        .await
    }

    /// Discards working-tree/index changes for `paths`, removing untracked entries when `include_untracked` is true.
    pub async fn discard_paths(
        root: String,
        paths: Vec<String>,
        include_untracked: bool,
    ) -> Result<String, String> {
        run_gated(root, "discard", move |git, repo_root| {
            working_tree::discard_paths_in(git, repo_root, &paths, include_untracked)
        })
        .await
    }

    /// Applies a single unified hunk/file patch to the index (`cached`) or working tree, optionally reversed.
    pub async fn apply_patch(
        root: String,
        patch: String,
        cached: bool,
        reverse: bool,
    ) -> Result<String, String> {
        run_gated(root, "apply", move |git, repo_root| {
            working_tree::apply_patch_in(git, repo_root, &patch, cached, reverse)
        })
        .await
    }

    /// Commits staged changes (or amends `HEAD` when `amend` is true) with `message`.
    pub async fn commit_changes(
        root: String,
        message: String,
        amend: bool,
    ) -> Result<String, String> {
        run_gated(root, "commit", move |git, repo_root| {
            working_tree::commit_changes_in(git, repo_root, &message, amend)
        })
        .await
    }

    /// Pushes current working-tree changes onto the stash stack.
    pub async fn stash_push(
        root: String,
        message: String,
        include_untracked: bool,
    ) -> Result<String, String> {
        run_gated(root, "stash", move |git, repo_root| {
            stash_history::stash_push_in(git, repo_root, &message, include_untracked)
        })
        .await
    }

    /// Applies `stash@{index}` without dropping it.
    pub async fn stash_apply(root: String, index: u32) -> Result<String, String> {
        run_gated(root, "stash", move |git, repo_root| {
            stash_history::stash_apply_in(git, repo_root, index)
        })
        .await
    }

    /// Pops `stash@{index}` onto the working tree.
    pub async fn stash_pop(root: String, index: u32) -> Result<String, String> {
        run_gated(root, "stash", move |git, repo_root| {
            stash_history::stash_pop_in(git, repo_root, index)
        })
        .await
    }

    /// Drops `stash@{index}` from the stash stack.
    pub async fn stash_drop(root: String, index: u32) -> Result<String, String> {
        run_gated(root, "stash", move |git, repo_root| {
            stash_history::stash_drop_in(git, repo_root, index)
        })
        .await
    }

    /// Creates a lightweight or annotated tag at `target`.
    pub async fn create_tag(
        root: String,
        name: String,
        target: String,
        message: String,
    ) -> Result<String, String> {
        run_gated(root, "tag", move |git, repo_root| {
            stash_history::create_tag_in(git, repo_root, &name, &target, &message)
        })
        .await
    }

    /// Deletes a local tag.
    pub async fn delete_tag(root: String, name: String) -> Result<String, String> {
        run_gated(root, "tag", move |git, repo_root| {
            stash_history::delete_tag_in(git, repo_root, &name)
        })
        .await
    }

    /// Pushes `refs/tags/<name>` to the repository's default remote without force.
    pub async fn push_tag(root: String, name: String) -> Result<String, String> {
        run_gated(root, "tag", move |git, repo_root| {
            stash_history::push_tag_in(git, repo_root, &name)
        })
        .await
    }

    /// Cherry-picks `oid` onto `HEAD`.
    pub async fn cherry_pick(root: String, oid: String) -> Result<String, String> {
        run_gated(root, "cherry-pick", move |git, repo_root| {
            stash_history::cherry_pick_in(git, repo_root, &oid)
        })
        .await
    }

    /// Reverts `oid` with a new commit (`--no-edit`).
    pub async fn revert_commit(root: String, oid: String) -> Result<String, String> {
        run_gated(root, "revert", move |git, repo_root| {
            stash_history::revert_commit_in(git, repo_root, &oid)
        })
        .await
    }

    /// Aborts the currently active merge, rebase, cherry-pick, revert, or bisect operation.
    pub async fn abort_operation(root: String) -> Result<String, String> {
        run_gated(root, "abort", stash_history::abort_operation_in).await
    }
}

pub(super) fn run(git: &Path, root: &Path, args: &[&str]) -> Result<(), String> {
    let output = git::run_capture_mutating(git, Some(root), args, OP_TIMEOUT, MAX_OUTPUT)?;
    if output.status.success() {
        Ok(())
    } else {
        Err(git::stderr_message(&output))
    }
}

pub(super) fn read(git: &Path, root: &Path, args: &[&str]) -> Result<git::Captured, String> {
    git::run_capture(git, Some(root), args, OP_TIMEOUT, MAX_OUTPUT)
}

fn fetch_in(git: &Path, repo_root: &Path) -> Result<String, String> {
    run(git, repo_root, &["fetch"])?;
    Ok("Fetch complete.".into())
}

fn pull_in(git: &Path, repo_root: &Path) -> Result<String, String> {
    run(git, repo_root, &["pull", "--ff-only"])?;
    crate::search::paths::invalidate_cache(Some(repo_root));
    crate::symbols::invalidate_cache(Some(repo_root));
    Ok("Pull complete (fast-forward only).".into())
}

fn push_in(git: &Path, repo_root: &Path) -> Result<String, String> {
    let current = read(
        git,
        repo_root,
        &["symbolic-ref", "--quiet", "--short", "HEAD"],
    )?;
    if !current.status.success() {
        return Err("Cannot push a detached HEAD. Check out a branch first.".into());
    }
    let branch = String::from_utf8(current.stdout).map_err(|_| "Invalid branch name.")?;
    let branch = branch.trim();
    let config = |field: &str| -> Result<Option<String>, String> {
        let key = format!("branch.{branch}.{field}");
        let output = read(git, repo_root, &["config", "--get", &key])?;
        if !output.status.success() {
            return Ok(None);
        }
        String::from_utf8(output.stdout)
            .map(|value| Some(value.trim().to_owned()))
            .map_err(|_| "Invalid upstream configuration.".into())
    };
    let (remote, destination, set_upstream) = match (config("remote")?, config("merge")?) {
        (Some(remote), Some(destination)) => {
            if remote.is_empty()
                || remote == "."
                || !destination.starts_with("refs/heads/")
                || destination.contains('\n')
            {
                return Err(
                    "The current branch does not have a remote branch as its upstream.".into(),
                );
            }
            (remote, destination, false)
        }
        (Some(_), None) | (None, Some(_)) => {
            return Err("The current branch does not have a remote branch as its upstream.".into());
        }
        (None, None) => {
            let remotes_output = read(git, repo_root, &["remote"])?;
            if !remotes_output.status.success() {
                return Err("Failed to list Git remotes.".into());
            }
            let remotes: Vec<String> = String::from_utf8(remotes_output.stdout)
                .map_err(|_| "Invalid remote name.")?
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(ToOwned::to_owned)
                .collect();
            match remotes.as_slice() {
                [] => {
                    return Err(format!(
                        "Branch {branch} has no upstream and no remote is configured."
                    ));
                }
                [only] => (only.clone(), format!("refs/heads/{branch}"), true),
                _ => {
                    return Err(format!(
                        "Branch {branch} has no upstream and multiple remotes are configured. Configure an upstream before pushing."
                    ));
                }
            }
        }
    };
    let refspec = format!("HEAD:{destination}");
    let mut args = vec![
        "push",
        "--no-force",
        "--no-follow-tags",
        "--recurse-submodules=no",
    ];
    if set_upstream {
        args.push("--set-upstream");
    }
    args.extend(["--", &remote, &refspec]);
    run(git, repo_root, &args)?;
    Ok("Push complete.".into())
}

pub(super) fn validate_branch(git: &Path, root: &Path, name: &str) -> Result<(), String> {
    if name.is_empty() || name.starts_with('-') || name.chars().any(char::is_whitespace) {
        return Err("Enter a valid branch name.".into());
    }
    let output = read(git, root, &["check-ref-format", "--branch", name])?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!("`{name}` is not a valid branch name."))
    }
}

pub(super) fn resolve_start(git: &Path, root: &Path, start: &str) -> Result<String, String> {
    let start = start.trim();
    let start = if start.is_empty() { "HEAD" } else { start };
    if start.starts_with('-') || start.chars().any(char::is_whitespace) {
        return Err("Choose a valid starting revision.".into());
    }
    let spec = format!("{start}^{{commit}}");
    let output = read(git, root, &["rev-parse", "--verify", &spec])?;
    if !output.status.success() {
        return Err(format!("`{start}` is not a commit."));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn checkout_in(git: &Path, repo_root: &Path, branch: &str) -> Result<String, String> {
    validate_branch(git, repo_root, branch)?;
    let local = format!("refs/heads/{branch}");
    if git::ref_exists(git, repo_root, &local)? {
        run(git, repo_root, &["checkout", branch, "--"])?;
        crate::search::paths::invalidate_cache(Some(repo_root));
        crate::symbols::invalidate_cache(Some(repo_root));
        return Ok(format!("Checked out {branch}."));
    }
    let remote = format!("refs/remotes/{branch}");
    if !git::ref_exists(git, repo_root, &remote)? {
        return Err(format!("Branch {branch} was not found."));
    }
    let local_name = branch.split_once('/').map(|(_, name)| name).unwrap_or("");
    if local_name.is_empty() {
        return Err("That remote branch has no local name.".into());
    }
    let local_ref = format!("refs/heads/{local_name}");
    if git::ref_exists(git, repo_root, &local_ref)? {
        run(git, repo_root, &["checkout", local_name, "--"])?;
        crate::search::paths::invalidate_cache(Some(repo_root));
        crate::symbols::invalidate_cache(Some(repo_root));
        Ok(format!("Checked out {local_name}."))
    } else {
        run(git, repo_root, &["checkout", "--track", branch])?;
        crate::search::paths::invalidate_cache(Some(repo_root));
        crate::symbols::invalidate_cache(Some(repo_root));
        Ok(format!("Checked out {local_name} from {branch}."))
    }
}

fn create_branch_in(
    git: &Path,
    repo_root: &Path,
    name: &str,
    start: &str,
    checkout: bool,
) -> Result<String, String> {
    let name = name.trim();
    validate_branch(git, repo_root, name)?;
    let start = resolve_start(git, repo_root, start)?;
    if checkout {
        run(git, repo_root, &["checkout", "-b", name, &start])?;
        crate::search::paths::invalidate_cache(Some(repo_root));
        crate::symbols::invalidate_cache(Some(repo_root));
        Ok(format!("Created and checked out {name}."))
    } else {
        run(git, repo_root, &["branch", name, &start])?;
        Ok(format!("Created {name}."))
    }
}

fn delete_branch_in(
    git: &Path,
    repo_root: &Path,
    name: &str,
    force: bool,
) -> Result<String, String> {
    let name = name.trim();
    validate_branch(git, repo_root, name)?;
    let branch_ref = format!("refs/heads/{name}");
    if !git::ref_exists(git, repo_root, &branch_ref)? {
        return Err(format!("{name} is not a local branch."));
    }
    let current = read(
        git,
        repo_root,
        &["symbolic-ref", "--quiet", "--short", "HEAD"],
    )?;
    if current.status.success() && String::from_utf8_lossy(&current.stdout).trim() == name {
        return Err("The current branch cannot be deleted.".into());
    }
    let flag = if force { "-D" } else { "-d" };
    run(git, repo_root, &["branch", flag, name])?;
    Ok(format!("Deleted {name}."))
}

#[cfg(test)]
mod tests;
