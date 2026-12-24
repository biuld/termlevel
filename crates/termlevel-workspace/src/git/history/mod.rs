mod commit;
mod parse;
#[cfg(test)]
mod tests;

pub(super) use commit::{commit_file_content_sync, commit_file_diff_sync, commit_sync};
#[cfg(test)]
pub(super) use parse::parse_name_status;
pub(in crate::git) use parse::parse_raw_and_numstat_z;

use super::*;

const LOG_FORMAT_ARG: &str = "--format=%H%x00%h%x00%P%x00%an%x00%ae%x00%at%x00%x00%s";

#[cfg(test)]
pub(super) fn log_sync(root: &str, scope: &str, limit: u32, skip: u32) -> RepoLog {
    log_sync_pinned(root, scope, &LogFilter::default(), limit, skip, None)
}

#[cfg(test)]
pub(super) fn log_sync_filtered(
    root: &str,
    scope: &str,
    filter: &LogFilter,
    limit: u32,
    skip: u32,
) -> RepoLog {
    log_sync_pinned(root, scope, filter, limit, skip, None)
}

fn clean_filter_text(raw: &str, label: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.contains('\0') || trimmed.contains('\n') || trimmed.contains('\r') {
        return Err(format!("Invalid {label} filter."));
    }
    Ok(trimmed.to_owned())
}

fn looks_like_revision_token(text: &str) -> bool {
    let len = text.len();
    (4..=128).contains(&len) && !text.starts_with('-') && !text.chars().any(char::is_whitespace)
}

fn lookup_direct_commit(
    git: &Path,
    repo_root: &Path,
    token: &str,
    clean_path: Option<&str>,
    filter: &LogFilter,
) -> Option<RepoCommit> {
    if !looks_like_revision_token(token) {
        return None;
    }
    let spec = format!("{token}^{{commit}}");
    let verified = run_capture(
        git,
        Some(repo_root),
        &["rev-parse", "--verify", "--quiet", &spec],
        VERSION_TIMEOUT,
        256,
    )
    .ok()?;
    if !verified.status.success() {
        return None;
    }
    let oid = String::from_utf8_lossy(&verified.stdout).trim().to_owned();
    if oid.is_empty() {
        return None;
    }
    if let Some(path) = clean_path {
        // Confirm the commit actually touches `path` when path filter is active.
        let touches = run_capture(
            git,
            Some(repo_root),
            &["log", "-n", "1", "--format=%H", &oid, "--", path],
            VERSION_TIMEOUT,
            256,
        )
        .ok()?;
        if !touches.status.success() || String::from_utf8_lossy(&touches.stdout).trim() != oid {
            return None;
        }
    }
    let out = run_capture(
        git,
        Some(repo_root),
        &[
            "show",
            "-s",
            "--no-color",
            "--no-show-signature",
            LOG_FORMAT_ARG,
            &oid,
        ],
        VERSION_TIMEOUT,
        64 * 1024,
    )
    .ok()?;
    if !out.status.success() {
        return None;
    }
    let commit = parse_log(&out.stdout).into_iter().next()?;
    if filter.no_merges && commit.parents.len() > 1 {
        return None;
    }
    if filter.since > 0 && commit.timestamp < filter.since {
        return None;
    }
    let author_needle = filter.author.trim().to_lowercase();
    if !author_needle.is_empty()
        && !commit.author.to_lowercase().contains(&author_needle)
        && !commit.email.to_lowercase().contains(&author_needle)
    {
        return None;
    }
    Some(commit)
}

pub(super) fn log_sync_pinned(
    root: &str,
    scope: &str,
    filter: &LogFilter,
    limit: u32,
    skip: u32,
    tips: Option<&[String]>,
) -> RepoLog {
    let (git, repo_root) = match open_repository(root) {
        Ok(repository) => repository,
        Err(error) => return RepoLog::failed(error),
    };
    if !scope.is_empty() && (!scope.starts_with("refs/") || scope.chars().any(char::is_whitespace))
    {
        return RepoLog::failed("The history scope must be a full Git ref.".into());
    }
    let clean_path = if filter.path.trim().is_empty() {
        None
    } else {
        match safe_relative(filter.path.trim()) {
            Ok(p) => Some(p),
            Err(error) => return RepoLog::failed(error),
        }
    };
    let grep = match clean_filter_text(&filter.grep, "search") {
        Ok(v) => v,
        Err(error) => return RepoLog::failed(error),
    };
    let pickaxe = match clean_filter_text(&filter.pickaxe, "code search") {
        Ok(v) => v,
        Err(error) => return RepoLog::failed(error),
    };
    let author = match clean_filter_text(&filter.author, "author") {
        Ok(v) => v,
        Err(error) => return RepoLog::failed(error),
    };
    if filter.line_start > 0 && clean_path.is_none() {
        return RepoLog::failed("Selection history requires a file path.".into());
    }

    let limit = limit.clamp(1, MAX_LOG_PAGE);
    let line_mode = filter.line_start > 0;
    let is_file_follow = !line_mode
        && clean_path
            .as_ref()
            .is_some_and(|p| !repo_root.join(p).is_dir());

    let mut args: Vec<String> = vec![
        "log".into(),
        "--no-color".into(),
        "--no-show-signature".into(),
    ];
    if line_mode {
        // `-L` prints diff hunks by default; `-s` suppresses patches so output matches `parse_log`.
        args.push("-s".into());
    } else {
        args.push("--topo-order".into());
    }
    args.push(format!("--max-count={}", limit + 1));
    args.push(format!("--skip={skip}"));
    args.push(LOG_FORMAT_ARG.into());

    if filter.no_merges {
        args.push("--no-merges".into());
    }
    if filter.since > 0 {
        args.push(format!("--since=@{}", filter.since));
    }
    let mut fixed_ci = false;
    if !author.is_empty() {
        args.push(format!("--author={author}"));
        fixed_ci = true;
    }
    if !grep.is_empty() {
        args.push(format!("--grep={grep}"));
        fixed_ci = true;
    }
    if fixed_ci {
        args.push("--regexp-ignore-case".into());
        args.push("--fixed-strings".into());
    }
    if !pickaxe.is_empty() && !line_mode {
        args.push(format!("-S{pickaxe}"));
    }

    // `-L` and `--follow` operate on a single starting revision rather than `--stdin`/`--all`.
    let use_stdin = !line_mode && !is_file_follow && tips.is_some();
    if line_mode {
        let path = clean_path.as_deref().unwrap_or("");
        let end = filter.line_end.max(filter.line_start);
        args.push(format!("-L{},{}:{}", filter.line_start, end, path));
        args.push(if scope.is_empty() {
            "HEAD".into()
        } else {
            scope.to_string()
        });
    } else if is_file_follow {
        args.push("--follow".into());
        args.push(if scope.is_empty() {
            "HEAD".into()
        } else {
            scope.to_string()
        });
        if let Some(ref path) = clean_path {
            args.push("--".into());
            args.push(path.clone());
        }
    } else {
        if use_stdin {
            args.push("--stdin".into());
        } else if scope.is_empty() {
            args.push("--all".into());
        } else {
            args.push(scope.to_string());
        }
        if let Some(ref path) = clean_path {
            args.push("--".into());
            args.push(path.clone());
        }
    }

    let arguments: Vec<&str> = args.iter().map(String::as_str).collect();
    let output = if use_stdin {
        let Some(tips) = tips else {
            return RepoLog::default();
        };
        if tips.is_empty() {
            return RepoLog::default();
        }
        run_capture_input(
            &git,
            Some(&repo_root),
            &arguments,
            LOG_TIMEOUT,
            MAX_DIFF_BYTES,
            format!("{}\n", tips.join("\n")).into_bytes(),
        )
    } else {
        run_capture(
            &git,
            Some(&repo_root),
            &arguments,
            LOG_TIMEOUT,
            MAX_DIFF_BYTES,
        )
    };
    let output = match output {
        Ok(output) if output.status.success() => output,
        Ok(output) => {
            let message = stderr_message(&output);
            let empty = message.contains("does not have any commits yet")
                || message.contains("bad revision")
                || message.contains("unknown revision");
            return if empty {
                RepoLog::default()
            } else {
                RepoLog::failed(message)
            };
        }
        Err(error) => return RepoLog::failed(error),
    };
    let complete = if output.truncated {
        let end = output
            .stdout
            .iter()
            .rposition(|byte| *byte == b'\n')
            .map_or(0, |end| end + 1);
        &output.stdout[..end]
    } else {
        &output.stdout
    };
    let mut commits = parse_log(complete);
    if skip == 0
        && !line_mode
        && !grep.is_empty()
        && pickaxe.is_empty()
        && let Some(direct) =
            lookup_direct_commit(&git, &repo_root, &grep, clean_path.as_deref(), filter)
        && !commits.iter().any(|c| c.oid == direct.oid)
    {
        commits.insert(0, direct);
    }
    if output.truncated && commits.is_empty() {
        return RepoLog {
            error: Some("A commit exceeds the history output limit.".into()),
            truncated: true,
            ..Default::default()
        };
    }
    let has_more = commits.len() > limit as usize;
    if has_more {
        commits.truncate(limit as usize);
    }
    RepoLog {
        commits,
        has_more: has_more || output.truncated,
        truncated: output.truncated,
        error: None,
        ..Default::default()
    }
}

pub(super) fn parse_commit_fields(fields: &[&str]) -> Option<RepoCommit> {
    if fields.len() < 8 {
        return None;
    }
    let oid = fields[0].trim();
    if oid.is_empty() {
        return None;
    }
    let refs = parse_refs(fields[6]);
    let ref_count = refs.len() as u32;
    Some(RepoCommit {
        oid: oid.to_string(),
        short: fields[1].trim().to_string(),
        parents: fields[2].split_whitespace().map(str::to_string).collect(),
        author: fields[3].to_string(),
        email: fields[4].to_string(),
        timestamp: fields[5].trim().parse().unwrap_or(0),
        refs,
        ref_count,
        subject: fields[7].to_string(),
    })
}

pub(super) fn parse_log(bytes: &[u8]) -> Vec<RepoCommit> {
    let text = String::from_utf8_lossy(bytes);
    let mut commits = Vec::new();
    for line in text.lines() {
        let fields: Vec<&str> = line.split('\0').collect();
        if let Some(commit) = parse_commit_fields(&fields) {
            commits.push(commit);
        }
    }
    commits
}

pub(super) fn parse_refs(value: &str) -> Vec<String> {
    value
        .split(',')
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(str::to_string)
        .collect()
}
