//! Working-tree mutations: stage, unstage, hunk patch application, rollback/discard, and commit.

use std::{collections::HashSet, path::Path};

use crate::git;

use super::{MAX_OUTPUT, OP_TIMEOUT, read, run};

fn validate_repo_paths(paths: &[String]) -> Result<Vec<String>, String> {
    let mut out = Vec::with_capacity(paths.len());
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.starts_with('-') {
            return Err("Invalid repository path.".into());
        }
        out.push(git::safe_relative(trimmed)?);
    }
    Ok(out)
}

fn has_head_commit(git: &Path, repo_root: &Path) -> bool {
    read(
        git,
        repo_root,
        &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
    )
    .is_ok_and(|out| out.status.success())
}

pub(super) fn stage_paths_in(
    git: &Path,
    repo_root: &Path,
    paths: &[String],
) -> Result<String, String> {
    let clean = validate_repo_paths(paths)?;
    if clean.is_empty() {
        run(git, repo_root, &["add", "-A"])?;
        return Ok("Staged all changes.".into());
    }
    let mut args = vec!["add", "-A", "--"];
    for p in &clean {
        args.push(p.as_str());
    }
    run(git, repo_root, &args)?;
    Ok(if clean.len() == 1 {
        format!("Staged {}.", clean[0])
    } else {
        format!("Staged {} paths.", clean.len())
    })
}

pub(super) fn unstage_paths_in(
    git: &Path,
    repo_root: &Path,
    paths: &[String],
) -> Result<String, String> {
    let clean = validate_repo_paths(paths)?;
    if has_head_commit(git, repo_root) {
        if clean.is_empty() {
            run(git, repo_root, &["reset", "-q", "HEAD"])?;
            return Ok("Unstaged all changes.".into());
        }
        let mut args = vec!["reset", "-q", "HEAD", "--"];
        for p in &clean {
            args.push(p.as_str());
        }
        run(git, repo_root, &args)?;
    } else if clean.is_empty() {
        run(
            git,
            repo_root,
            &["rm", "-q", "--cached", "-r", "--ignore-unmatch", "."],
        )?;
        return Ok("Unstaged all changes.".into());
    } else {
        let mut args = vec!["rm", "-q", "--cached", "-r", "--ignore-unmatch", "--"];
        for p in &clean {
            args.push(p.as_str());
        }
        run(git, repo_root, &args)?;
    }
    Ok(if clean.len() == 1 {
        format!("Unstaged {}.", clean[0])
    } else {
        format!("Unstaged {} paths.", clean.len())
    })
}

pub(super) fn discard_paths_in(
    git: &Path,
    repo_root: &Path,
    paths: &[String],
    include_untracked: bool,
) -> Result<String, String> {
    let clean = validate_repo_paths(paths)?;
    if clean.is_empty() {
        return Err("Select at least one path to roll back.".into());
    }

    let mut ls_args = vec!["ls-files", "--others", "--exclude-standard", "-z", "--"];
    for p in &clean {
        ls_args.push(p.as_str());
    }
    let untracked_set: HashSet<String> = match read(git, repo_root, &ls_args) {
        Ok(out) if out.status.success() => out
            .stdout
            .split(|b| *b == 0)
            .filter(|rec| !rec.is_empty())
            .map(|rec| String::from_utf8_lossy(rec).into_owned())
            .collect(),
        _ => HashSet::new(),
    };

    let mut tracked: Vec<&str> = Vec::new();
    let mut untracked: Vec<&str> = Vec::new();
    for p in &clean {
        if untracked_set.contains(p.as_str()) {
            untracked.push(p.as_str());
        } else {
            tracked.push(p.as_str());
        }
    }

    if !tracked.is_empty() {
        if has_head_commit(git, repo_root) {
            let mut args = vec!["checkout", "HEAD", "--"];
            args.extend_from_slice(&tracked);
            run(git, repo_root, &args)?;
        } else {
            let mut args = vec!["rm", "-q", "-f", "--ignore-unmatch", "--"];
            args.extend_from_slice(&tracked);
            run(git, repo_root, &args)?;
        }
    }

    if include_untracked && !untracked.is_empty() {
        let canonical_root = git::canonical_path(repo_root);
        for rel in &untracked {
            let target = canonical_root.join(rel);
            let Some(parent) = target.parent() else {
                continue;
            };
            let Ok(canonical_parent) = parent.canonicalize() else {
                continue;
            };
            if !crate::paths::within(&canonical_root, &canonical_parent) {
                return Err("Refusing to remove a path outside the repository.".into());
            }
            let Ok(meta) = std::fs::symlink_metadata(&target) else {
                continue;
            };
            if meta.is_dir() && !meta.file_type().is_symlink() {
                let canonical_dir = target
                    .canonicalize()
                    .map_err(|e| format!("Could not resolve {rel}: {e}"))?;
                if canonical_dir == canonical_root
                    || !crate::paths::within(&canonical_root, &canonical_dir)
                {
                    return Err("Refusing to remove repository root.".into());
                }
                std::fs::remove_dir_all(&canonical_dir)
                    .map_err(|e| format!("Could not remove {rel}: {e}"))?;
            } else {
                std::fs::remove_file(&target)
                    .map_err(|e| format!("Could not remove {rel}: {e}"))?;
            }
        }
    }

    crate::search::paths::invalidate_cache(Some(repo_root));
    crate::symbols::invalidate_cache(Some(repo_root));

    Ok(if clean.len() == 1 {
        format!("Rolled back {}.", clean[0])
    } else {
        format!("Rolled back {} paths.", clean.len())
    })
}

pub(super) fn apply_patch_in(
    git: &Path,
    repo_root: &Path,
    patch: &str,
    cached: bool,
    reverse: bool,
) -> Result<String, String> {
    if patch.trim().is_empty() {
        return Err("Patch is empty.".into());
    }
    if patch.len() > MAX_OUTPUT {
        return Err("Patch exceeds the 512 KB hunk limit.".into());
    }
    let mut normalized = patch.to_owned();
    if !normalized.ends_with('\n') {
        normalized.push('\n');
    }
    let mut args = vec![
        "apply",
        "--unidiff-zero",
        "--recount",
        "--whitespace=nowarn",
    ];
    if cached {
        args.push("--cached");
    }
    if reverse {
        args.push("--reverse");
    }
    args.push("-");
    let output = git::run_capture_mutating_input(
        git,
        Some(repo_root),
        &args,
        OP_TIMEOUT,
        MAX_OUTPUT,
        normalized.into_bytes(),
    )?;
    if !output.status.success() {
        return Err(git::stderr_message(&output));
    }
    if !cached {
        crate::symbols::invalidate_cache(Some(repo_root));
    }
    Ok(match (cached, reverse) {
        (true, false) => "Staged hunk.".into(),
        (true, true) => "Unstaged hunk.".into(),
        (false, true) => "Rolled back hunk.".into(),
        (false, false) => "Applied hunk.".into(),
    })
}

pub(super) fn commit_changes_in(
    git: &Path,
    repo_root: &Path,
    message: &str,
    amend: bool,
) -> Result<String, String> {
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Err("Enter a commit message.".into());
    }
    if !amend {
        let diff_cached = read(git, repo_root, &["diff", "--cached", "--quiet"])?;
        if diff_cached.status.success() {
            return Err("Stage at least one change before committing.".into());
        }
    } else if !has_head_commit(git, repo_root) {
        return Err("Cannot amend before an initial commit exists.".into());
    }

    let mut payload = trimmed.to_owned();
    payload.push('\n');
    let mut args = vec!["commit", "-F", "-"];
    if amend {
        args.push("--amend");
    }
    let output = git::run_capture_mutating_input(
        git,
        Some(repo_root),
        &args,
        OP_TIMEOUT,
        MAX_OUTPUT,
        payload.into_bytes(),
    )?;
    if !output.status.success() {
        return Err(git::stderr_message(&output));
    }

    let summary = read(git, repo_root, &["show", "-s", "--format=%h %s", "HEAD"])
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
        .filter(|s| !s.is_empty());
    Ok(match summary {
        Some(s) if amend => format!("Amended {s}"),
        Some(s) => format!("Committed {s}"),
        None if amend => "Commit amended.".into(),
        None => "Changes committed.".into(),
    })
}
