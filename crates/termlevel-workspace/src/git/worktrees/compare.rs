//! Cumulative comparison of a worktree (commits + working tree) against a base revision.

use super::super::*;
use std::collections::HashSet;

const MAX_COMPARE_COMMITS: usize = 100;

pub(in crate::git) fn worktree_compare_sync(root: &str, base_ref: &str) -> RepoWorktreeCompare {
    let base_ref = base_ref.trim();
    if base_ref.is_empty() || base_ref.starts_with('-') || base_ref.chars().any(char::is_whitespace)
    {
        return RepoWorktreeCompare::failed("Invalid base revision.".into());
    }
    let (git, repo_root) = match open_repository(root) {
        Ok(pair) => pair,
        Err(error) => return RepoWorktreeCompare::failed(error),
    };
    let base_oid = match resolve_merge_base(&git, &repo_root, base_ref) {
        Ok(oid) => oid,
        Err(error) => return RepoWorktreeCompare::failed(error),
    };

    let commits = read_commits_ahead(&git, &repo_root, &base_oid);
    let diff_out = match run_capture(
        &git,
        Some(&repo_root),
        &[
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--raw",
            "--numstat",
            "-z",
            "--find-renames",
            &base_oid,
        ],
        DIFF_TIMEOUT,
        MAX_STATUS_BYTES,
    ) {
        Ok(output) if output.status.success() => output,
        Ok(output) => return RepoWorktreeCompare::failed(stderr_message(&output)),
        Err(error) => return RepoWorktreeCompare::failed(error),
    };

    let mut files = history::parse_raw_and_numstat_z(&diff_out.stdout);
    let mut truncated = diff_out.truncated;
    let mut seen: HashSet<String> = files.iter().map(|f| f.path.clone()).collect();

    if let Ok(untracked_out) = run_capture(
        &git,
        Some(&repo_root),
        &["ls-files", "--others", "--exclude-standard", "-z"],
        STATUS_TIMEOUT,
        MAX_STATUS_BYTES,
    ) && untracked_out.status.success()
    {
        truncated |= untracked_out.truncated;
        for record in untracked_out.stdout.split(|b| *b == 0) {
            if record.is_empty() {
                continue;
            }
            if files.len() >= MAX_ENTRIES {
                truncated = true;
                break;
            }
            let path = String::from_utf8_lossy(record).into_owned();
            if seen.insert(path.clone()) {
                files.push(RepoCommitFile {
                    path,
                    old_path: None,
                    status: "?".into(),
                    additions: None,
                    deletions: None,
                    binary: false,
                });
            }
        }
    }

    let mut additions = 0u32;
    let mut deletions = 0u32;
    for file in &files {
        if let Some(a) = file.additions {
            additions = additions.saturating_add(a);
        }
        if let Some(d) = file.deletions {
            deletions = deletions.saturating_add(d);
        }
    }

    RepoWorktreeCompare {
        base_oid,
        commits,
        files,
        additions,
        deletions,
        truncated,
        error: None,
    }
}

fn resolve_merge_base(git: &Path, repo_root: &Path, base_ref: &str) -> Result<String, String> {
    if let Ok(output) = run_capture(
        git,
        Some(repo_root),
        &["merge-base", base_ref, "HEAD"],
        STATUS_TIMEOUT,
        4096,
    ) && output.status.success()
    {
        let oid = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if !oid.is_empty() {
            return Ok(oid);
        }
    }
    let spec = format!("{base_ref}^{{commit}}");
    let output = run_capture(
        git,
        Some(repo_root),
        &["rev-parse", "--verify", &spec],
        STATUS_TIMEOUT,
        4096,
    )?;
    if !output.status.success() {
        return Err(stderr_message(&output));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn read_commits_ahead(git: &Path, repo_root: &Path, base_oid: &str) -> Vec<RepoCommit> {
    let range = format!("{base_oid}..HEAD");
    let limit = format!("--max-count={MAX_COMPARE_COMMITS}");
    let Ok(output) = run_capture(
        git,
        Some(repo_root),
        &[
            "log",
            "--first-parent",
            "--no-color",
            "--no-show-signature",
            &limit,
            "--format=%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%ct%x1f%s%x1e",
            &range,
        ],
        LOG_TIMEOUT,
        MAX_STATUS_BYTES,
    ) else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut commits = Vec::new();
    for raw in text.split('\x1e') {
        let trimmed = raw.trim_start_matches(['\n', '\r']);
        if trimmed.is_empty() {
            continue;
        }
        let parts: Vec<&str> = trimmed.split('\x1f').collect();
        if parts.len() < 7 {
            continue;
        }
        let oid = parts[0].trim();
        if oid.is_empty() {
            continue;
        }
        commits.push(RepoCommit {
            oid: oid.to_string(),
            short: parts[1].trim().to_string(),
            parents: parts[2]
                .split_whitespace()
                .map(ToOwned::to_owned)
                .collect(),
            author: parts[3].to_string(),
            email: parts[4].to_string(),
            timestamp: parts[5].trim().parse().unwrap_or(0),
            refs: Vec::new(),
            ref_count: 0,
            subject: parts[6].trim_end_matches(['\n', '\r']).to_string(),
        });
    }
    commits
}
