use super::*;

#[cfg(test)]
pub(super) fn log_sync(root: &str, scope: &str, limit: u32, skip: u32) -> RepoLog {
    log_sync_pinned(root, scope, limit, skip, None)
}

pub(super) fn log_sync_pinned(
    root: &str,
    scope: &str,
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
    let limit = limit.clamp(1, MAX_LOG_PAGE);
    let format_arg = "--format=%H%x00%h%x00%P%x00%an%x00%ae%x00%at%x00%x00%s";
    let mut args: Vec<String> = vec![
        "log".into(),
        "--no-color".into(),
        "--no-show-signature".into(),
        "--topo-order".into(),
        format!("--max-count={}", limit + 1),
        format!("--skip={skip}"),
        format_arg.into(),
    ];
    if tips.is_some() {
        args.push("--stdin".into());
    } else if scope.is_empty() {
        args.push("--all".into());
    } else {
        args.push(scope.to_string());
    }
    let arguments: Vec<&str> = args.iter().map(String::as_str).collect();
    let output = if let Some(tips) = tips {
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
                || message.contains("bad revision");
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

fn parse_commit_fields(fields: &[&str]) -> Option<RepoCommit> {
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

pub(super) fn commit_sync(root: &str, oid: &str) -> RepoCommitDetail {
    let (git, repo_root) = match open_repository(root) {
        Ok(repository) => repository,
        Err(error) => return RepoCommitDetail::failed(oid.to_string(), error),
    };
    if oid.is_empty()
        || oid.len() > 64
        || !oid.chars().all(|character| character.is_ascii_hexdigit())
    {
        return RepoCommitDetail::failed(oid.to_string(), "Not a commit hash.".into());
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
    let mut files = run_capture(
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
    let patch = match run_capture(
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
    ) {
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

/// Unified patch for a single file in a commit against its first parent.
pub(super) fn commit_file_diff_sync(root: &str, oid: &str, path: &str) -> Result<String, String> {
    let (git, repo_root) = open_repository(root)?;
    if oid.is_empty()
        || oid.len() > 64
        || !oid.chars().all(|character| character.is_ascii_hexdigit())
    {
        return Err("Not a commit hash.".into());
    }
    let path = safe_relative(path)?;
    let output = run_capture(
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
    )?;
    if !output.status.success() {
        return Err(stderr_message(&output));
    }
    if output.truncated {
        return Err("Diff is too large to display (over 2 MB). Open it in the terminal.".into());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Parses combined `git show --raw --numstat -z --find-renames` output in one pass.
pub(in crate::git) fn parse_raw_and_numstat_z(bytes: &[u8]) -> Vec<RepoCommitFile> {
    let mut files = Vec::new();
    let mut stats = std::collections::HashMap::new();
    let mut parts = bytes.split(|byte| *byte == 0);
    while let Some(raw) = parts.next() {
        let text = String::from_utf8_lossy(raw);
        let trimmed = text.trim_start_matches(['\n', '\r']);
        if trimmed.is_empty() {
            continue;
        }
        if let Some(header) = trimmed.strip_prefix(':') {
            let status_token = header.split_whitespace().last().unwrap_or("");
            let status = status_token.chars().next().unwrap_or('?').to_string();
            let Some(first) = parts.next() else { break };
            if status == "R" || status == "C" {
                let Some(second) = parts.next() else { break };
                files.push(RepoCommitFile {
                    path: String::from_utf8_lossy(second).into_owned(),
                    old_path: Some(String::from_utf8_lossy(first).into_owned()),
                    status,
                    additions: None,
                    deletions: None,
                    binary: false,
                });
            } else {
                files.push(RepoCommitFile {
                    path: String::from_utf8_lossy(first).into_owned(),
                    old_path: None,
                    status,
                    additions: None,
                    deletions: None,
                    binary: false,
                });
            }
            continue;
        }
        let mut fields = trimmed.splitn(3, '\t');
        let (Some(added_raw), Some(deleted_raw), Some(path_raw)) =
            (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        let path = if path_raw.is_empty() {
            let Some(_old) = parts.next() else { break };
            let Some(new) = parts.next() else { break };
            String::from_utf8_lossy(new).into_owned()
        } else {
            path_raw.to_string()
        };
        if path.is_empty() {
            continue;
        }
        let stat = if added_raw == "-" || deleted_raw == "-" {
            patch::FileLineStat {
                additions: None,
                deletions: None,
                binary: true,
            }
        } else {
            patch::FileLineStat {
                additions: added_raw.trim().parse::<u32>().ok(),
                deletions: deleted_raw.trim().parse::<u32>().ok(),
                binary: false,
            }
        };
        stats.insert(path, stat);
    }
    for file in &mut files {
        if let Some(stat) = stats.get(&file.path) {
            file.additions = stat.additions;
            file.deletions = stat.deletions;
            file.binary = stat.binary;
        }
    }
    files
}

#[cfg(test)]
pub(super) fn parse_name_status(bytes: &[u8]) -> Vec<RepoCommitFile> {
    if bytes.contains(&0) {
        return parse_name_status_z(bytes);
    }
    let text = String::from_utf8_lossy(bytes);
    let mut files = Vec::new();
    for line in text.lines() {
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.len() < 2 {
            continue;
        }
        let status = fields[0].chars().next().unwrap_or('?').to_string();
        if (status == "R" || status == "C") && fields.len() >= 3 {
            files.push(RepoCommitFile {
                path: fields[2].to_string(),
                old_path: Some(fields[1].to_string()),
                status,
                additions: None,
                deletions: None,
                binary: false,
            });
        } else {
            files.push(RepoCommitFile {
                path: fields[1].to_string(),
                old_path: None,
                status,
                additions: None,
                deletions: None,
                binary: false,
            });
        }
    }
    files
}

#[cfg(test)]
fn parse_name_status_z(bytes: &[u8]) -> Vec<RepoCommitFile> {
    let mut parts = bytes.split(|byte| *byte == 0);
    let mut files = Vec::new();
    while let Some(raw_status) = parts.next() {
        let status_str = String::from_utf8_lossy(raw_status);
        let status_trimmed = status_str.trim();
        if status_trimmed.is_empty() {
            continue;
        }
        let status = status_trimmed.chars().next().unwrap_or('?').to_string();
        let Some(first) = parts.next() else { break };
        if status == "R" || status == "C" {
            let Some(second) = parts.next() else { break };
            files.push(RepoCommitFile {
                path: String::from_utf8_lossy(second).into_owned(),
                old_path: Some(String::from_utf8_lossy(first).into_owned()),
                status,
                additions: None,
                deletions: None,
                binary: false,
            });
        } else {
            files.push(RepoCommitFile {
                path: String::from_utf8_lossy(first).into_owned(),
                old_path: None,
                status,
                additions: None,
                deletions: None,
                binary: false,
            });
        }
    }
    files
}
