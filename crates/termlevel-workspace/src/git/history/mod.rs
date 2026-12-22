mod commit;
mod parse;
#[cfg(test)]
mod tests;

pub(super) use commit::{commit_file_content_sync, commit_file_diff_sync, commit_sync};
#[cfg(test)]
pub(super) use parse::parse_name_status;
pub(in crate::git) use parse::parse_raw_and_numstat_z;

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
