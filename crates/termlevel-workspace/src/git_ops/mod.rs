//! Explicit Git operations for the history panel.
//!
//! Reads stay in `git`; this module owns explicit branch, remote and worktree
//! operations. Pull is fast-forward only; push targets the current branch upstream
//! or publishes it when a single remote is configured.

use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use crate::git;
mod gate;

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

/// Explicit branch and worktree operations from the system Git CLI.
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

    /// Deletes a local branch that Git considers merged. Git refuses a branch
    /// checked out in a worktree or not merged into its upstream/HEAD.
    pub async fn delete_branch(root: String, name: String) -> Result<String, String> {
        run_gated(root, "branch", move |git, repo_root| {
            delete_branch_in(git, repo_root, &name)
        })
        .await
    }

    /// Adds a worktree at `path` for an existing local branch.
    pub async fn add_worktree(
        root: String,
        path: String,
        branch: String,
    ) -> Result<String, String> {
        run_gated(root, "worktree", move |git, repo_root| {
            add_worktree_in(git, repo_root, &path, &branch)
        })
        .await
    }

    /// Removes a linked worktree without force. Dirty worktrees are refused by
    /// Git and keep their directory.
    pub async fn remove_worktree(root: String, path: String) -> Result<String, String> {
        run_gated(root, "worktree", move |git, repo_root| {
            remove_worktree_in(git, repo_root, &path)
        })
        .await
    }

    /// Prevents Git from pruning or removing a worktree.
    pub async fn lock_worktree(root: String, path: String) -> Result<String, String> {
        run_gated(root, "worktree", move |git, repo_root| {
            flag_worktree_in(git, repo_root, &path, "lock")
        })
        .await
    }

    /// Allows a worktree to be pruned or removed again.
    pub async fn unlock_worktree(root: String, path: String) -> Result<String, String> {
        run_gated(root, "worktree", move |git, repo_root| {
            flag_worktree_in(git, repo_root, &path, "unlock")
        })
        .await
    }

    /// Removes worktree administrative records whose folders are gone.
    pub async fn prune_worktrees(root: String) -> Result<String, String> {
        run_gated(root, "worktree", prune_worktrees_in).await
    }
}

fn run(git: &Path, root: &Path, args: &[&str]) -> Result<(), String> {
    let output = git::run_capture_mutating(git, Some(root), args, OP_TIMEOUT, MAX_OUTPUT)?;
    if output.status.success() {
        Ok(())
    } else {
        Err(git::stderr_message(&output))
    }
}

fn read(git: &Path, root: &Path, args: &[&str]) -> Result<git::Captured, String> {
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

fn validate_branch(git: &Path, root: &Path, name: &str) -> Result<(), String> {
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

fn resolve_start(git: &Path, root: &Path, start: &str) -> Result<String, String> {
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

fn delete_branch_in(git: &Path, repo_root: &Path, name: &str) -> Result<String, String> {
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
    run(git, repo_root, &["branch", "-d", name])?;
    Ok(format!("Deleted {name}."))
}

fn worktree_path(repo_root: &Path, path: &str) -> Result<PathBuf, String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("Enter a folder for the worktree.".into());
    }
    let expanded = git::expand_path(path);
    let absolute = if expanded.is_absolute() {
        expanded
    } else {
        repo_root.join(expanded)
    };
    if !absolute.is_absolute() {
        return Err("The worktree folder must be an absolute path.".into());
    }
    Ok(absolute)
}

fn add_worktree_in(
    git: &Path,
    repo_root: &Path,
    path: &str,
    branch: &str,
) -> Result<String, String> {
    let branch = branch.trim();
    validate_branch(git, repo_root, branch)?;
    let path = worktree_path(repo_root, path)?;
    if path.exists() {
        return Err(format!("{} already exists.", path.display()));
    }
    let path_text = path.to_string_lossy().into_owned();
    let branch_ref = format!("refs/heads/{branch}");
    if git::ref_exists(git, repo_root, &branch_ref)? {
        run(git, repo_root, &["worktree", "add", &path_text, branch])?;
    } else {
        run(
            git,
            repo_root,
            &["worktree", "add", "-b", branch, &path_text, "HEAD"],
        )?;
    }
    crate::search::paths::invalidate_cache(Some(repo_root));
    crate::search::paths::invalidate_cache(Some(&path));
    crate::symbols::invalidate_cache(Some(repo_root));
    crate::symbols::invalidate_cache(Some(&path));
    Ok(path_text)
}

fn find_worktree(git: &Path, repo_root: &Path, path: &str) -> Result<git::RepoWorktree, String> {
    let target = git::canonical_path(&worktree_path(repo_root, path)?);
    let worktrees = git::list_worktrees_in(git, repo_root, repo_root)?;
    worktrees
        .into_iter()
        .find(|worktree| git::canonical_path(Path::new(&worktree.path)) == target)
        .ok_or_else(|| "That folder is not a worktree of this repository.".to_string())
}

fn remove_worktree_in(git: &Path, repo_root: &Path, path: &str) -> Result<String, String> {
    let worktree = find_worktree(git, repo_root, path)?;
    if worktree.main {
        return Err("The main worktree cannot be removed.".into());
    }
    if worktree.locked.is_some() {
        return Err("Unlock the worktree before removing it.".into());
    }
    run(git, repo_root, &["worktree", "remove", &worktree.path])?;
    crate::search::paths::invalidate_cache(Some(repo_root));
    crate::search::paths::invalidate_cache(Some(Path::new(&worktree.path)));
    crate::symbols::invalidate_cache(Some(repo_root));
    crate::symbols::invalidate_cache(Some(Path::new(&worktree.path)));
    Ok(format!("Removed {}.", worktree.path))
}

fn flag_worktree_in(
    git: &Path,
    repo_root: &Path,
    path: &str,
    action: &str,
) -> Result<String, String> {
    let worktree = find_worktree(git, repo_root, path)?;
    if action == "lock" && worktree.main {
        return Err("The main worktree cannot be locked.".into());
    }
    run(git, repo_root, &["worktree", action, &worktree.path])?;
    Ok(format!(
        "{} {}.",
        if action == "lock" {
            "Locked"
        } else {
            "Unlocked"
        },
        worktree.path
    ))
}

fn prune_worktrees_in(git: &Path, repo_root: &Path) -> Result<String, String> {
    run(git, repo_root, &["worktree", "prune"])?;
    Ok("Pruned stale worktrees.".into())
}

#[cfg(test)]
fn fetch_sync(root: &str) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    fetch_in(&git, &repo_root)
}

#[cfg(test)]
fn pull_sync(root: &str) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    pull_in(&git, &repo_root)
}

#[cfg(test)]
fn push_sync(root: &str) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    push_in(&git, &repo_root)
}

#[cfg(test)]
fn checkout_sync(root: &str, branch: &str) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    checkout_in(&git, &repo_root, branch)
}

#[cfg(test)]
fn create_branch_sync(
    root: &str,
    name: &str,
    start: &str,
    checkout: bool,
) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    create_branch_in(&git, &repo_root, name, start, checkout)
}

#[cfg(test)]
fn delete_branch_sync(root: &str, name: &str) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    delete_branch_in(&git, &repo_root, name)
}

#[cfg(test)]
fn add_worktree_sync(root: &str, path: &str, branch: &str) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    add_worktree_in(&git, &repo_root, path, branch)
}

#[cfg(test)]
fn remove_worktree_sync(root: &str, path: &str) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    remove_worktree_in(&git, &repo_root, path)
}

#[cfg(test)]
mod tests;
