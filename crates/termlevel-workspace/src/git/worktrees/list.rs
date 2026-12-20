//! Worktree enumeration and porcelain output parsing.

use super::super::*;

pub(in crate::git) fn worktrees_sync(root: &str) -> RepoWorktrees {
    match list_worktrees(root) {
        Ok(worktrees) => RepoWorktrees {
            worktrees,
            error: None,
        },
        Err(error) => RepoWorktrees::failed(error),
    }
}

/// Resolves `(repo_root, common_dir)` for a directory inside a Git working tree.
/// Returns `Ok(None)` when `group_root` is not inside a Git working tree.
pub(crate) fn resolve_repo_dirs(
    git: &Path,
    group_root: &Path,
) -> Result<Option<(PathBuf, PathBuf)>, String> {
    let output = run_capture(
        git,
        Some(group_root),
        &[
            "rev-parse",
            "--is-inside-work-tree",
            "--show-toplevel",
            "--git-common-dir",
        ],
        STATUS_TIMEOUT,
        16 * 1024,
    )?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if stderr.contains("not a git repository") || stderr.contains("not a git work tree") {
            return Ok(None);
        }
        return Err(stderr_message(&output));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut lines = text.lines();
    if lines.next().unwrap_or("").trim() != "true" {
        return Ok(None);
    }
    let top = lines.next().unwrap_or("").trim();
    if top.is_empty() {
        return Err("Git did not report a repository root.".into());
    }
    let common_raw = lines.next().unwrap_or("").trim();
    let repo_root = canonical_path(Path::new(top));
    let common_path = PathBuf::from(common_raw);
    let common_dir = canonical_path(&if common_path.is_absolute() {
        common_path
    } else {
        group_root.join(common_path)
    });
    Ok(Some((repo_root, common_dir)))
}

/// Worktrees with `current` resolved against the repository that holds `root`.
pub(crate) fn list_worktrees(root: &str) -> Result<Vec<RepoWorktree>, String> {
    let git = git_path()?;
    let group_root = resolve_root(root)?;
    let repo_root = repository_root(&git, &group_root)?;
    list_worktrees_in(&git, &repo_root, &group_root)
}

pub(crate) fn list_worktrees_in(
    git: &Path,
    repo_root: &Path,
    group_root: &Path,
) -> Result<Vec<RepoWorktree>, String> {
    let output = run_capture(
        git,
        Some(repo_root),
        &["worktree", "list", "--porcelain"],
        STATUS_TIMEOUT,
        MAX_STATUS_BYTES,
    )?;
    if !output.status.success() {
        return Err(stderr_message(&output));
    }
    if output.truncated {
        return Err("Worktree list exceeded the output limit.".into());
    }
    let mut worktrees = parse_worktrees(&output.stdout);
    mark_current_worktree(&mut worktrees, group_root);
    Ok(worktrees)
}

pub(in crate::git) fn parse_worktrees(bytes: &[u8]) -> Vec<RepoWorktree> {
    let text = String::from_utf8_lossy(bytes);
    let mut worktrees = Vec::new();
    let mut block: Vec<&str> = Vec::new();
    let mut main = true;
    for line in text.lines().chain(std::iter::once("")) {
        if line.is_empty() {
            if !block.is_empty() {
                if let Some(worktree) = parse_worktree_block(&block, main) {
                    worktrees.push(worktree);
                    main = false;
                }
                block.clear();
            }
        } else {
            block.push(line);
        }
    }
    worktrees
}

pub(super) fn parse_worktree_block(lines: &[&str], main: bool) -> Option<RepoWorktree> {
    let mut path = None;
    let mut branch = None;
    let mut head = None;
    let mut bare = false;
    let mut detached = false;
    let mut locked = None;
    let mut prunable = None;
    for line in lines {
        if let Some(value) = line.strip_prefix("worktree ") {
            path = Some(value.to_string());
        } else if let Some(value) = line.strip_prefix("HEAD ") {
            head = Some(value.trim().to_string());
        } else if let Some(value) = line.strip_prefix("branch ") {
            branch = Some(
                value
                    .trim()
                    .strip_prefix("refs/heads/")
                    .unwrap_or(value.trim())
                    .to_string(),
            );
        } else if *line == "bare" {
            bare = true;
        } else if *line == "detached" {
            detached = true;
        } else if let Some(reason) = flag_reason(line, "locked") {
            locked = Some(reason);
        } else if let Some(reason) = flag_reason(line, "prunable") {
            prunable = Some(reason);
        }
    }
    Some(RepoWorktree {
        path: path?,
        branch,
        head,
        bare,
        detached,
        locked,
        prunable,
        main,
        current: false,
    })
}

pub(super) fn flag_reason(line: &str, flag: &str) -> Option<String> {
    let rest = line.strip_prefix(flag)?;
    if rest.is_empty() || rest.starts_with(' ') {
        let reason = rest.trim();
        Some(if reason.is_empty() {
            flag.to_string()
        } else {
            reason.to_string()
        })
    } else {
        None
    }
}

pub(super) fn mark_current_worktree(worktrees: &mut [RepoWorktree], group_root: &Path) {
    let group = canonical_path(group_root);
    let mut best: Option<(usize, usize)> = None;
    for (index, worktree) in worktrees.iter().enumerate() {
        let path = canonical_path(Path::new(&worktree.path));
        if crate::paths::within(&path, &group) {
            let length = path.as_os_str().len();
            if best.is_none_or(|(_, current)| length > current) {
                best = Some((index, length));
            }
        }
    }
    if let Some((index, _)) = best {
        worktrees[index].current = true;
    }
}
