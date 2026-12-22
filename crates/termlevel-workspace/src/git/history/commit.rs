use super::parse::parse_raw_and_numstat_z;
use super::parse_commit_fields;
use crate::git::*;

fn validate_oid(oid: &str) -> Result<(), String> {
    if oid.is_empty()
        || oid.len() > 64
        || !oid.chars().all(|character| character.is_ascii_hexdigit())
    {
        return Err("Not a commit hash.".into());
    }
    Ok(())
}

fn commit_parents(git: &Path, repo_root: &Path, oid: &str) -> Result<Vec<String>, String> {
    let output = run_capture(
        git,
        Some(repo_root),
        &["show", "-s", "--no-color", "--format=%P", oid],
        STATUS_TIMEOUT,
        MAX_STDERR_BYTES,
    )?;
    if !output.status.success() {
        return Err(stderr_message(&output));
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .split_whitespace()
        .map(str::to_string)
        .collect())
}

fn resolve_parent(parents: &[String], parent_index: u32) -> Result<&str, String> {
    let idx = parent_index
        .checked_sub(1)
        .ok_or_else(|| "Invalid parent index.".to_string())? as usize;
    parents
        .get(idx)
        .map(String::as_str)
        .ok_or_else(|| format!("Commit does not have parent {parent_index}."))
}

/// Reads commit metadata, changed files, line stats, and unified patch.
///
/// - `parent_index == 0`: default view. For non-merge commits this diffs against
///   the commit's parent (or empty tree for root commits). For merge commits
///   (`parents.len() > 1`) this follows JetBrains IDEA's default: only files
///   modified relative to all parents (conflict resolutions / merge-only edits)
///   via `git show --cc --raw --numstat`, with unified patches scoped to those
///   paths against parent 1.
/// - `parent_index >= 1`: explicit 1-based parent diff (`git diff <parent> <oid>`),
///   matching IDEA's "Show Changes from Parents" inspection for any parent.
pub(in crate::git) fn commit_sync(root: &str, oid: &str, parent_index: u32) -> RepoCommitDetail {
    let (git, repo_root) = match open_repository(root) {
        Ok(repository) => repository,
        Err(error) => return RepoCommitDetail::failed(oid.to_string(), error),
    };
    if let Err(error) = validate_oid(oid) {
        return RepoCommitDetail::failed(oid.to_string(), error);
    }
    let format_arg = "--format=%H%x00%h%x00%P%x00%an%x00%ae%x00%at%x00%x00%s%x00%b";
    let meta = match run_capture(
        &git,
        Some(&repo_root),
        &[
            "show",
            "-s",
            "--no-color",
            "--no-show-signature",
            format_arg,
            oid,
        ],
        STATUS_TIMEOUT,
        MAX_STDERR_BYTES,
    ) {
        Ok(output) if output.status.success() => output,
        Ok(output) => return RepoCommitDetail::failed(oid.to_string(), stderr_message(&output)),
        Err(error) => return RepoCommitDetail::failed(oid.to_string(), error),
    };
    let meta_text = String::from_utf8_lossy(&meta.stdout);
    let fields: Vec<&str> = meta_text.split('\0').collect();
    let commit = parse_commit_fields(&fields).unwrap_or_else(|| RepoCommit::empty(oid.to_string()));
    let body = fields
        .get(8)
        .map(|value| value.trim_end_matches(['\n', '\r']).to_string())
        .unwrap_or_default();

    let is_merge = commit.parents.len() > 1;
    let explicit_parent = if parent_index > 0 {
        match resolve_parent(&commit.parents, parent_index) {
            Ok(parent) => Some(parent.to_string()),
            Err(error) => {
                return RepoCommitDetail {
                    commit,
                    body,
                    files: Vec::new(),
                    additions: 0,
                    deletions: 0,
                    patch: String::new(),
                    truncated: false,
                    error: Some(error),
                };
            }
        }
    } else {
        None
    };

    let files_output = if let Some(parent) = explicit_parent.as_deref() {
        run_capture(
            &git,
            Some(&repo_root),
            &[
                "diff",
                "--no-color",
                "--raw",
                "--numstat",
                "-z",
                "--find-renames",
                parent,
                oid,
            ],
            STATUS_TIMEOUT,
            MAX_STATUS_BYTES,
        )
    } else if is_merge {
        run_capture(
            &git,
            Some(&repo_root),
            &[
                "show",
                "--no-color",
                "--format=",
                "--cc",
                "--raw",
                "--numstat",
                "-z",
                oid,
            ],
            STATUS_TIMEOUT,
            MAX_STATUS_BYTES,
        )
    } else {
        run_capture(
            &git,
            Some(&repo_root),
            &[
                "show",
                "--no-color",
                "--format=",
                "--raw",
                "--numstat",
                "-z",
                "--find-renames",
                "--first-parent",
                oid,
            ],
            STATUS_TIMEOUT,
            MAX_STATUS_BYTES,
        )
    };
    let mut files = files_output
        .map(|output| {
            if output.status.success() {
                parse_raw_and_numstat_z(&output.stdout)
            } else {
                Vec::new()
            }
        })
        .unwrap_or_default();

    let mut additions = 0u32;
    let mut deletions = 0u32;
    for file in &mut files {
        if let Some(added) = file.additions {
            additions = additions.saturating_add(added);
        }
        if let Some(deleted) = file.deletions {
            deletions = deletions.saturating_add(deleted);
        }
    }

    // Clean merge in default combined mode has no conflict-resolution files.
    if is_merge && explicit_parent.is_none() && files.is_empty() {
        return RepoCommitDetail {
            commit,
            body,
            files,
            additions: 0,
            deletions: 0,
            patch: String::new(),
            truncated: false,
            error: None,
        };
    }

    let patch_result = if let Some(parent) = explicit_parent.as_deref() {
        run_capture(
            &git,
            Some(&repo_root),
            &[
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--unified=3",
                "--find-renames",
                parent,
                oid,
            ],
            DIFF_TIMEOUT,
            MAX_DIFF_BYTES,
        )
    } else if is_merge {
        let first_parent = commit.parents[0].as_str();
        let mut args: Vec<&str> = vec![
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--unified=3",
            "--find-renames",
            first_parent,
            oid,
            "--",
        ];
        for file in &files {
            args.push(file.path.as_str());
        }
        run_capture(&git, Some(&repo_root), &args, DIFF_TIMEOUT, MAX_DIFF_BYTES)
    } else {
        run_capture(
            &git,
            Some(&repo_root),
            &[
                "show",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--format=",
                "--unified=3",
                "--find-renames",
                "--first-parent",
                oid,
            ],
            DIFF_TIMEOUT,
            MAX_DIFF_BYTES,
        )
    };

    let patch = match patch_result {
        Ok(output) if output.status.success() => output,
        Ok(output) => {
            return RepoCommitDetail {
                commit,
                body,
                files,
                additions,
                deletions,
                patch: String::new(),
                truncated: false,
                error: Some(stderr_message(&output)),
            };
        }
        Err(error) => {
            return RepoCommitDetail {
                commit,
                body,
                files,
                additions,
                deletions,
                patch: String::new(),
                truncated: false,
                error: Some(error),
            };
        }
    };
    RepoCommitDetail {
        commit,
        body,
        files,
        additions,
        deletions,
        patch: String::from_utf8_lossy(&patch.stdout).into_owned(),
        truncated: patch.truncated,
        error: None,
    }
}

/// Unified patch for a single file in a commit against its first parent (`parent_index == 0`)
/// or an explicit 1-based parent commit (`parent_index >= 1`).
pub(in crate::git) fn commit_file_diff_sync(
    root: &str,
    oid: &str,
    path: &str,
    parent_index: u32,
) -> Result<String, String> {
    let (git, repo_root) = open_repository(root)?;
    validate_oid(oid)?;
    let path = safe_relative(path)?;
    let output = if parent_index > 0 {
        let parents = commit_parents(&git, &repo_root, oid)?;
        let parent = resolve_parent(&parents, parent_index)?;
        run_capture(
            &git,
            Some(&repo_root),
            &[
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--unified=3",
                "--find-renames",
                parent,
                oid,
                "--",
                path.as_str(),
            ],
            DIFF_TIMEOUT,
            MAX_DIFF_BYTES,
        )?
    } else {
        run_capture(
            &git,
            Some(&repo_root),
            &[
                "show",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--format=",
                "--unified=3",
                "--find-renames",
                "--first-parent",
                oid,
                "--",
                path.as_str(),
            ],
            DIFF_TIMEOUT,
            MAX_DIFF_BYTES,
        )?
    };
    if !output.status.success() {
        return Err(stderr_message(&output));
    }
    if output.truncated {
        return Err("Diff is too large to display (over 2 MB). Open it in the terminal.".into());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Unified patch plus bounded full before/after file texts for one file in a commit.
pub(in crate::git) fn commit_file_content_sync(
    root: &str,
    oid: &str,
    path: &str,
    parent_index: u32,
) -> Result<RepoDiffContent, String> {
    let patch = commit_file_diff_sync(root, oid, path, parent_index)?;
    if patch.is_empty() || !patch_has_text_hunks(&patch) {
        return Ok(RepoDiffContent {
            patch,
            old_text: None,
            new_text: None,
        });
    }
    let (git, repo_root) = open_repository(root)?;
    let path = safe_relative(path)?;
    let Some((old_path, old_missing, new_missing)) = patch_side_paths(&patch, &path) else {
        return Ok(RepoDiffContent {
            patch,
            old_text: None,
            new_text: None,
        });
    };
    let parents = commit_parents(&git, &repo_root, oid).unwrap_or_default();
    let parent = if parent_index > 0 {
        resolve_parent(&parents, parent_index).ok()
    } else {
        parents.first().map(String::as_str)
    };
    let old_text = if old_missing {
        Some(String::new())
    } else if let Some(parent_oid) = parent {
        read_git_blob(&git, &repo_root, &format!("{parent_oid}:{old_path}"))
    } else {
        Some(String::new())
    };
    let new_text = if new_missing {
        Some(String::new())
    } else {
        read_git_blob(&git, &repo_root, &format!("{oid}:{path}"))
    };
    match (old_text, new_text) {
        (Some(old), Some(new)) if old != new => Ok(RepoDiffContent {
            patch,
            old_text: Some(old),
            new_text: Some(new),
        }),
        _ => Ok(RepoDiffContent {
            patch,
            old_text: None,
            new_text: None,
        }),
    }
}
