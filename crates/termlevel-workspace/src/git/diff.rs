use super::*;

pub(super) fn diff_sync(root: &str, path: &str, mode: &str) -> Result<String, String> {
    let (git, repo_root) = open_repository(root)?;
    let path = safe_relative(path)?;
    match mode {
        "staged" | "unstaged" | "head" => {
            let mut args = vec![
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--unified=3",
                "--submodule=short",
            ];
            if mode == "staged" {
                args.push("--cached");
            }
            // Working tree against HEAD. The added side matches the open file,
            // including changes that are already staged.
            if mode == "head" {
                args.push("HEAD");
            }
            args.push("--");
            args.push(path.as_str());
            let output = run_capture(&git, Some(&repo_root), &args, DIFF_TIMEOUT, MAX_DIFF_BYTES)?;
            if !output.status.success() {
                if mode == "head" && is_untracked_file(&git, &repo_root, &path) {
                    return untracked_patch(&repo_root, &path);
                }
                return Err(stderr_message(&output));
            }
            if output.truncated {
                return Err(
                    "Diff is too large to display (over 2 MB). Open it in the terminal.".into(),
                );
            }
            if output.stdout.is_empty()
                && matches!(mode, "head" | "unstaged")
                && is_untracked_file(&git, &repo_root, &path)
            {
                return untracked_patch(&repo_root, &path);
            }
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        }
        "untracked" => untracked_patch(&repo_root, &path),
        other if other.starts_with("base:") => {
            let base = &other["base:".len()..];
            if !(7..=64).contains(&base.len()) || !base.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("Invalid base revision.".into());
            }
            let effective_base = run_capture(
                &git,
                Some(&repo_root),
                &["merge-base", base, "HEAD"],
                STATUS_TIMEOUT,
                4096,
            )
            .ok()
            .filter(|out| out.status.success())
            .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
            .filter(|oid| !oid.is_empty())
            .unwrap_or_else(|| base.to_string());
            let args = [
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--unified=3",
                "--submodule=short",
                effective_base.as_str(),
                "--",
                path.as_str(),
            ];
            let output = run_capture(&git, Some(&repo_root), &args, DIFF_TIMEOUT, MAX_DIFF_BYTES)?;
            if !output.status.success() {
                if is_untracked_file(&git, &repo_root, &path) {
                    return untracked_patch(&repo_root, &path);
                }
                return Err(stderr_message(&output));
            }
            if output.truncated {
                return Err(
                    "Diff is too large to display (over 2 MB). Open it in the terminal.".into(),
                );
            }
            if output.stdout.is_empty() && is_untracked_file(&git, &repo_root, &path) {
                return untracked_patch(&repo_root, &path);
            }
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        }
        _ => Err("Unknown diff mode.".into()),
    }
}

fn is_untracked_file(git: &Path, repo_root: &Path, path: &str) -> bool {
    let args = ["ls-files", "--others", "--exclude-standard", "--", path];
    matches!(
        run_capture(git, Some(repo_root), &args, DIFF_TIMEOUT, 4096),
        Ok(out) if out.status.success() && !String::from_utf8_lossy(&out.stdout).trim().is_empty()
    )
}

pub(super) fn untracked_patch(repo_root: &Path, path: &str) -> Result<String, String> {
    let canonical_root = canonical_path(repo_root);
    let file = canonical_root.join(path);
    // Reject symlinks in parent directories that would escape the repository.
    if let Some(parent) = file.parent() {
        let canonical_parent = parent
            .canonicalize()
            .map_err(|error| format!("Could not read {path}: {error}"))?;
        if !crate::paths::within(&canonical_root, &canonical_parent) {
            return Err("Path must stay inside the repository.".into());
        }
    }
    let metadata = std::fs::symlink_metadata(&file)
        .map_err(|error| format!("Could not read {path}: {error}"))?;
    if metadata.file_type().is_symlink() {
        return Err("Symbolic link. Open it in the terminal.".into());
    }
    if !metadata.is_file() {
        return Err("Not a regular file.".into());
    }
    if metadata.len() > MAX_UNTRACKED_BYTES {
        return Err("New file is too large to preview (over 512 KB).".into());
    }
    let opened =
        std::fs::File::open(&file).map_err(|error| format!("Could not read {path}: {error}"))?;
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    opened
        .take(MAX_UNTRACKED_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("Could not read {path}: {error}"))?;
    if bytes.len() as u64 > MAX_UNTRACKED_BYTES {
        return Err("New file is too large to preview (over 512 KB).".into());
    }
    if bytes.iter().take(8192).any(|byte| *byte == 0) {
        return Err("Binary file. Open it in the terminal.".into());
    }
    let text = String::from_utf8_lossy(&bytes);
    let mut lines: Vec<&str> = text.lines().take(MAX_UNTRACKED_LINES).collect();
    let truncated = text.lines().nth(MAX_UNTRACKED_LINES).is_some();
    let mut patch = String::with_capacity(bytes.len() + 128);
    patch.push_str("--- /dev/null\n");
    patch.push_str(&format!("+++ b/{path}\n"));
    if lines.is_empty() {
        patch.push_str("@@ -0,0 +1,1 @@\n+\n");
        return Ok(patch);
    }
    patch.push_str(&format!("@@ -0,0 +1,{} @@\n", lines.len()));
    for line in lines.drain(..) {
        patch.push('+');
        patch.push_str(line);
        patch.push('\n');
    }
    if truncated {
        patch.push_str("+… (preview truncated)\n");
    } else if !text.ends_with('\n') {
        patch.push_str("\\ No newline at end of file\n");
    }
    Ok(patch)
}

pub(super) fn safe_relative(path: &str) -> Result<String, String> {
    if path.is_empty() {
        return Err("Empty path.".into());
    }
    let candidate = Path::new(path);
    if candidate.is_absolute()
        || candidate
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("Path must stay inside the repository.".into());
    }
    Ok(path.to_string())
}

pub(crate) fn resolve_root(root: &str) -> Result<PathBuf, String> {
    crate::paths::canonical_dir(
        root,
        |expanded, error| format!("Cannot open {}: {error}", expanded.display()),
        |path| format!("Not a directory: {}", path.display()),
    )
}

pub(crate) fn expand_path(root: &str) -> PathBuf {
    crate::paths::expand_trimmed(root)
}
