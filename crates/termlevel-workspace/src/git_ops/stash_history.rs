//! Stash, smart checkout, branch rename, tag lifecycle, cherry-pick, revert, and operation abort.

use std::path::Path;

use crate::git;

use super::{MAX_OUTPUT, OP_TIMEOUT, checkout_in, read, resolve_start, run, validate_branch};

fn invalidate_repo_caches(repo_root: &Path) {
    crate::search::paths::invalidate_cache(Some(repo_root));
    crate::symbols::invalidate_cache(Some(repo_root));
}

fn has_working_tree_changes(git: &Path, repo_root: &Path) -> Result<bool, String> {
    let out = read(git, repo_root, &["status", "--porcelain", "-uall"])?;
    if !out.status.success() {
        return Err(git::stderr_message(&out));
    }
    Ok(!out.stdout.iter().all(u8::is_ascii_whitespace))
}

fn validate_stash_ref(git: &Path, repo_root: &Path, index: u32) -> Result<String, String> {
    let spec = format!("stash@{{{index}}}");
    let check = read(git, repo_root, &["rev-parse", "--verify", "--quiet", &spec])?;
    if !check.status.success() {
        return Err(format!("{spec} was not found."));
    }
    Ok(spec)
}

pub(super) fn stash_push_in(
    git: &Path,
    repo_root: &Path,
    message: &str,
    include_untracked: bool,
) -> Result<String, String> {
    if !has_working_tree_changes(git, repo_root)? {
        return Err("No local changes to stash.".into());
    }
    let trimmed = message.trim();
    let mut args = vec!["stash", "push"];
    if include_untracked {
        args.push("-u");
    }
    if !trimmed.is_empty() {
        args.push("-m");
        args.push(trimmed);
    }
    run(git, repo_root, &args)?;
    invalidate_repo_caches(repo_root);
    Ok(if trimmed.is_empty() {
        "Stashed local changes.".into()
    } else {
        format!("Stashed: {trimmed}")
    })
}

pub(super) fn stash_apply_in(git: &Path, repo_root: &Path, index: u32) -> Result<String, String> {
    let spec = validate_stash_ref(git, repo_root, index)?;
    run(git, repo_root, &["stash", "apply", &spec])?;
    invalidate_repo_caches(repo_root);
    Ok(format!("Applied {spec}."))
}

pub(super) fn stash_pop_in(git: &Path, repo_root: &Path, index: u32) -> Result<String, String> {
    let spec = validate_stash_ref(git, repo_root, index)?;
    run(git, repo_root, &["stash", "pop", &spec])?;
    invalidate_repo_caches(repo_root);
    Ok(format!("Popped {spec}."))
}

pub(super) fn stash_drop_in(git: &Path, repo_root: &Path, index: u32) -> Result<String, String> {
    let spec = validate_stash_ref(git, repo_root, index)?;
    run(git, repo_root, &["stash", "drop", &spec])?;
    Ok(format!("Dropped {spec}."))
}

pub(super) fn smart_checkout_in(
    git: &Path,
    repo_root: &Path,
    branch: &str,
) -> Result<String, String> {
    if !has_working_tree_changes(git, repo_root)? {
        return checkout_in(git, repo_root, branch);
    }
    let stash_msg = format!("Smart checkout to {}", branch.trim());
    run(git, repo_root, &["stash", "push", "-u", "-m", &stash_msg])?;
    if let Err(checkout_err) = checkout_in(git, repo_root, branch) {
        let _ = run(git, repo_root, &["stash", "pop", "stash@{0}"]);
        invalidate_repo_caches(repo_root);
        return Err(checkout_err);
    }
    let pop = git::run_capture_mutating(
        git,
        Some(repo_root),
        &["stash", "pop", "stash@{0}"],
        OP_TIMEOUT,
        MAX_OUTPUT,
    )?;
    invalidate_repo_caches(repo_root);
    if pop.status.success() {
        Ok(format!(
            "Checked out {} and restored local changes.",
            branch.trim()
        ))
    } else {
        Ok(format!(
            "Checked out {} with conflicts while reapplying stashed changes (stash@{{0}} kept).",
            branch.trim()
        ))
    }
}

pub(super) fn rename_branch_in(
    git: &Path,
    repo_root: &Path,
    old_name: &str,
    new_name: &str,
) -> Result<String, String> {
    let old_name = old_name.trim();
    let new_name = new_name.trim();
    validate_branch(git, repo_root, old_name)?;
    validate_branch(git, repo_root, new_name)?;
    if old_name == new_name {
        return Err("Enter a different branch name.".into());
    }
    let old_ref = format!("refs/heads/{old_name}");
    if !git::ref_exists(git, repo_root, &old_ref)? {
        return Err(format!("{old_name} is not a local branch."));
    }
    let new_ref = format!("refs/heads/{new_name}");
    if git::ref_exists(git, repo_root, &new_ref)? {
        return Err(format!("Branch {new_name} already exists."));
    }
    run(git, repo_root, &["branch", "-m", old_name, new_name])?;
    Ok(format!("Renamed {old_name} to {new_name}."))
}

fn validate_tag_name(git: &Path, repo_root: &Path, name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') || trimmed.chars().any(char::is_whitespace) {
        return Err("Enter a valid tag name.".into());
    }
    let full = format!("refs/tags/{trimmed}");
    let out = read(git, repo_root, &["check-ref-format", &full])?;
    if !out.status.success() {
        return Err(format!("`{trimmed}` is not a valid tag name."));
    }
    Ok(trimmed.to_owned())
}

pub(super) fn create_tag_in(
    git: &Path,
    repo_root: &Path,
    name: &str,
    target: &str,
    message: &str,
) -> Result<String, String> {
    let clean = validate_tag_name(git, repo_root, name)?;
    let full_ref = format!("refs/tags/{clean}");
    if git::ref_exists(git, repo_root, &full_ref)? {
        return Err(format!("Tag {clean} already exists."));
    }
    let oid = resolve_start(git, repo_root, target)?;
    let msg = message.trim();
    if msg.is_empty() {
        run(git, repo_root, &["tag", &clean, &oid])?;
    } else {
        let mut payload = msg.to_owned();
        payload.push('\n');
        let output = git::run_capture_mutating_input(
            git,
            Some(repo_root),
            &["tag", "-a", &clean, &oid, "-F", "-"],
            OP_TIMEOUT,
            MAX_OUTPUT,
            payload.into_bytes(),
        )?;
        if !output.status.success() {
            return Err(git::stderr_message(&output));
        }
    }
    Ok(format!("Created tag {clean}."))
}

pub(super) fn delete_tag_in(git: &Path, repo_root: &Path, name: &str) -> Result<String, String> {
    let clean = validate_tag_name(git, repo_root, name)?;
    let full_ref = format!("refs/tags/{clean}");
    if !git::ref_exists(git, repo_root, &full_ref)? {
        return Err(format!("Tag {clean} was not found."));
    }
    run(git, repo_root, &["tag", "-d", &clean])?;
    Ok(format!("Deleted tag {clean}."))
}

fn resolve_default_remote(git: &Path, repo_root: &Path) -> Result<String, String> {
    let current = read(
        git,
        repo_root,
        &["symbolic-ref", "--quiet", "--short", "HEAD"],
    )?;
    if current.status.success() {
        let branch = String::from_utf8_lossy(&current.stdout).trim().to_owned();
        if !branch.is_empty() {
            let key = format!("branch.{branch}.remote");
            let cfg = read(git, repo_root, &["config", "--get", &key])?;
            if cfg.status.success() {
                let r = String::from_utf8_lossy(&cfg.stdout).trim().to_owned();
                if !r.is_empty() && r != "." {
                    return Ok(r);
                }
            }
        }
    }
    let remotes_out = read(git, repo_root, &["remote"])?;
    if !remotes_out.status.success() {
        return Err("Failed to list Git remotes.".into());
    }
    let remotes: Vec<String> = String::from_utf8_lossy(&remotes_out.stdout)
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(ToOwned::to_owned)
        .collect();
    match remotes.as_slice() {
        [] => Err("No Git remote is configured.".into()),
        [only] => Ok(only.clone()),
        _ => {
            if remotes.iter().any(|r| r == "origin") {
                Ok("origin".into())
            } else {
                Err("Multiple remotes are configured; configure branch upstream or origin.".into())
            }
        }
    }
}

pub(super) fn push_tag_in(git: &Path, repo_root: &Path, name: &str) -> Result<String, String> {
    let clean = validate_tag_name(git, repo_root, name)?;
    let full_ref = format!("refs/tags/{clean}");
    if !git::ref_exists(git, repo_root, &full_ref)? {
        return Err(format!("Tag {clean} was not found."));
    }
    let remote = resolve_default_remote(git, repo_root)?;
    let refspec = format!("{full_ref}:{full_ref}");
    run(
        git,
        repo_root,
        &[
            "push",
            "--no-force",
            "--recurse-submodules=no",
            "--",
            &remote,
            &refspec,
        ],
    )?;
    Ok(format!("Pushed tag {clean} to {remote}."))
}

pub(super) fn cherry_pick_in(git: &Path, repo_root: &Path, oid: &str) -> Result<String, String> {
    let resolved = resolve_start(git, repo_root, oid)?;
    let short: String = resolved.chars().take(7).collect();
    run(git, repo_root, &["cherry-pick", &resolved])?;
    invalidate_repo_caches(repo_root);
    Ok(format!("Cherry-picked {short}."))
}

pub(super) fn revert_commit_in(git: &Path, repo_root: &Path, oid: &str) -> Result<String, String> {
    let resolved = resolve_start(git, repo_root, oid)?;
    let short: String = resolved.chars().take(7).collect();
    run(git, repo_root, &["revert", "--no-edit", &resolved])?;
    invalidate_repo_caches(repo_root);
    Ok(format!("Reverted {short}."))
}

fn git_path_exists(git: &Path, repo_root: &Path, name: &str) -> bool {
    let Ok(out) = read(git, repo_root, &["rev-parse", "--git-path", name]) else {
        return false;
    };
    if !out.status.success() {
        return false;
    }
    let raw = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    if raw.is_empty() {
        return false;
    }
    let path = Path::new(&raw);
    if path.is_absolute() {
        path.exists()
    } else {
        repo_root.join(path).exists()
    }
}

pub(super) fn abort_operation_in(git: &Path, repo_root: &Path) -> Result<String, String> {
    let (label, args): (&str, &[&str]) = if git_path_exists(git, repo_root, "rebase-merge")
        || git_path_exists(git, repo_root, "rebase-apply")
    {
        ("rebase", &["rebase", "--abort"])
    } else if git_path_exists(git, repo_root, "MERGE_HEAD") {
        ("merge", &["merge", "--abort"])
    } else if git_path_exists(git, repo_root, "CHERRY_PICK_HEAD") {
        ("cherry-pick", &["cherry-pick", "--abort"])
    } else if git_path_exists(git, repo_root, "REVERT_HEAD") {
        ("revert", &["revert", "--abort"])
    } else if git_path_exists(git, repo_root, "BISECT_LOG") {
        ("bisect", &["bisect", "reset"])
    } else {
        return Err("No Git operation is currently in progress.".into());
    };
    run(git, repo_root, args)?;
    invalidate_repo_caches(repo_root);
    Ok(format!("Aborted {label}."))
}
