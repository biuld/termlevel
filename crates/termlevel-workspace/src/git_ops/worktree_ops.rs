//! Linked worktree creation, removal, locking, and pruning mutations.

use std::path::{Path, PathBuf};

use crate::git;

use super::{run, validate_branch};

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

pub(super) fn add_worktree_in(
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

pub(super) fn remove_worktree_in(
    git: &Path,
    repo_root: &Path,
    path: &str,
) -> Result<String, String> {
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

pub(super) fn flag_worktree_in(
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

pub(super) fn prune_worktrees_in(git: &Path, repo_root: &Path) -> Result<String, String> {
    run(git, repo_root, &["worktree", "prune"])?;
    Ok("Pruned stale worktrees.".into())
}
