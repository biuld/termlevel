//! Arbitrary revision-to-revision and revision-to-working-tree comparisons.

use super::*;

fn resolve_commit_oid(
    git: &Path,
    repo_root: &Path,
    raw: &str,
    label: &str,
) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('-')
        || trimmed.contains('\0')
        || trimmed.chars().any(char::is_whitespace)
    {
        return Err(format!("Invalid {label} revision."));
    }
    let spec = format!("{trimmed}^{{commit}}");
    let out = run_capture(
        git,
        Some(repo_root),
        &["rev-parse", "--verify", "--quiet", &spec],
        STATUS_TIMEOUT,
        256,
    )?;
    if !out.status.success() {
        return Err(format!("Revision '{trimmed}' could not be resolved."));
    }
    let oid = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    if oid.is_empty() {
        return Err(format!("Revision '{trimmed}' could not be resolved."));
    }
    Ok(oid)
}

pub(super) fn compare_revisions_sync(
    root: &str,
    base_ref: &str,
    head_ref: &str,
) -> RepoRevisionCompare {
    let (git, repo_root) = match open_repository(root) {
        Ok(pair) => pair,
        Err(error) => return RepoRevisionCompare::failed(error),
    };
    let base_oid = match resolve_commit_oid(&git, &repo_root, base_ref, "base") {
        Ok(oid) => oid,
        Err(error) => return RepoRevisionCompare::failed(error),
    };
    let head_oid = if head_ref.trim().is_empty() {
        String::new()
    } else {
        match resolve_commit_oid(&git, &repo_root, head_ref, "target") {
            Ok(oid) => oid,
            Err(error) => return RepoRevisionCompare::failed(error),
        }
    };

    let mut args = vec![
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--raw",
        "--numstat",
        "-z",
        "--find-renames",
        base_oid.as_str(),
    ];
    if !head_oid.is_empty() {
        args.push(head_oid.as_str());
    }
    let diff_out = match run_capture(
        &git,
        Some(&repo_root),
        &args,
        DIFF_TIMEOUT,
        MAX_STATUS_BYTES,
    ) {
        Ok(output) if output.status.success() => output,
        Ok(output) => return RepoRevisionCompare::failed(stderr_message(&output)),
        Err(error) => return RepoRevisionCompare::failed(error),
    };

    let files = history::parse_raw_and_numstat_z(&diff_out.stdout);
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

    RepoRevisionCompare {
        base_oid,
        head_oid,
        files,
        additions,
        deletions,
        truncated: diff_out.truncated,
        error: None,
    }
}

pub(super) fn compare_file_content_sync(
    root: &str,
    base_ref: &str,
    head_ref: &str,
    path: &str,
) -> Result<RepoDiffContent, String> {
    let (git, repo_root) = open_repository(root)?;
    let path = safe_relative(path)?;
    let base_oid = resolve_commit_oid(&git, &repo_root, base_ref, "base")?;
    let head_oid = if head_ref.trim().is_empty() {
        None
    } else {
        Some(resolve_commit_oid(&git, &repo_root, head_ref, "target")?)
    };

    let mut args = vec![
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--unified=3",
        "--find-renames",
        base_oid.as_str(),
    ];
    if let Some(ref h) = head_oid {
        args.push(h.as_str());
    }
    args.push("--");
    args.push(path.as_str());

    let output = run_capture(&git, Some(&repo_root), &args, DIFF_TIMEOUT, MAX_DIFF_BYTES)?;
    if !output.status.success() {
        if head_oid.is_none() && is_untracked_file(&git, &repo_root, &path) {
            let patch = untracked_patch(&repo_root, &path)?;
            let new_text = read_worktree_text(&repo_root, &path, Some(MAX_UNTRACKED_LINES));
            return Ok(RepoDiffContent {
                patch,
                old_text: new_text.as_ref().map(|_| String::new()),
                new_text,
            });
        }
        return Err(stderr_message(&output));
    }
    if output.truncated {
        return Err("Diff is too large to display (over 2 MB). Open it in the terminal.".into());
    }
    if output.stdout.is_empty() && head_oid.is_none() && is_untracked_file(&git, &repo_root, &path)
    {
        let patch = untracked_patch(&repo_root, &path)?;
        let new_text = read_worktree_text(&repo_root, &path, Some(MAX_UNTRACKED_LINES));
        return Ok(RepoDiffContent {
            patch,
            old_text: new_text.as_ref().map(|_| String::new()),
            new_text,
        });
    }

    let patch = String::from_utf8_lossy(&output.stdout).into_owned();
    if patch.is_empty() || !patch_has_text_hunks(&patch) {
        return Ok(RepoDiffContent {
            patch,
            old_text: None,
            new_text: None,
        });
    }
    let Some((old_path, old_missing, new_missing)) = patch_side_paths(&patch, &path) else {
        return Ok(RepoDiffContent {
            patch,
            old_text: None,
            new_text: None,
        });
    };
    let old_text = if old_missing {
        Some(String::new())
    } else {
        read_git_blob(&git, &repo_root, &format!("{base_oid}:{old_path}"))
    };
    let new_text = if new_missing {
        Some(String::new())
    } else if let Some(ref h) = head_oid {
        read_git_blob(&git, &repo_root, &format!("{h}:{path}"))
    } else {
        read_worktree_text(&repo_root, &path, None)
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

pub(super) fn read_revision_text_sync(
    root: &str,
    revision: &str,
    path: &str,
) -> Result<String, String> {
    let (git, repo_root) = open_repository(root)?;
    let path = safe_relative(path)?;
    let oid = resolve_commit_oid(&git, &repo_root, revision, "file")?;
    let spec = format!("{oid}:{path}");
    let output = run_capture(
        &git,
        Some(&repo_root),
        &["cat-file", "-p", &spec],
        DIFF_TIMEOUT,
        MAX_DIFF_FULL_TEXT_BYTES + 1,
    )?;
    if !output.status.success() {
        return Err(stderr_message(&output));
    }
    if output.truncated || output.stdout.len() > MAX_DIFF_FULL_TEXT_BYTES {
        return Err("File at this revision exceeds the 512 KB preview limit.".into());
    }
    if output.stdout.iter().take(8192).any(|b| *b == 0) {
        return Err("File at this revision is binary.".into());
    }
    std::str::from_utf8(&output.stdout)
        .map(str::to_owned)
        .map_err(|_| "File at this revision is not valid UTF-8.".into())
}

#[cfg(test)]
mod compare_tests {
    use super::*;

    #[test]
    fn compares_two_commits_and_reads_historical_file_text() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "termlevel-git-compare-{}-{stamp}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let git = git_path().unwrap();
        let run = |args: &[&str]| {
            let out = Command::new(&git)
                .arg("-C")
                .arg(&dir)
                .args(args)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
            String::from_utf8_lossy(&out.stdout).trim().to_string()
        };
        run(&["init", "-q", "-b", "main"]);
        run(&["config", "user.name", "Test"]);
        run(&["config", "user.email", "test@example.com"]);
        std::fs::write(dir.join("app.rs"), "fn v1() {}\n").unwrap();
        run(&["add", "app.rs"]);
        run(&["commit", "-qm", "v1"]);
        let c1 = run(&["rev-parse", "HEAD"]);

        std::fs::write(dir.join("app.rs"), "fn v2() {\n    println!(\"hi\");\n}\n").unwrap();
        run(&["add", "app.rs"]);
        run(&["commit", "-qm", "v2"]);
        let c2 = run(&["rev-parse", "HEAD"]);

        let root = dir.to_str().unwrap();
        let cmp = compare_revisions_sync(root, &c1, &c2);
        assert!(cmp.error.is_none(), "{:?}", cmp.error);
        assert_eq!(cmp.files.len(), 1);
        assert_eq!(cmp.files[0].path, "app.rs");
        assert_eq!(cmp.additions, 3);
        assert_eq!(cmp.deletions, 1);

        let file_diff = compare_file_content_sync(root, &c1, &c2, "app.rs").unwrap();
        assert!(file_diff.patch.contains("+fn v2()"));
        assert_eq!(file_diff.old_text.as_deref(), Some("fn v1() {}\n"));
        assert!(file_diff.new_text.as_deref().unwrap().contains("fn v2()"));

        let old_src = read_revision_text_sync(root, &c1, "app.rs").unwrap();
        assert_eq!(old_src, "fn v1() {}\n");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
