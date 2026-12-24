//! Read-only `git stash list` query.

use super::{
    LOG_TIMEOUT, MAX_DIFF_BYTES, RepoStash, RepoStashes, open_repository, run_capture,
    stderr_message,
};

const MAX_STASHES: usize = 100;

pub(crate) fn stashes_sync(root: &str) -> RepoStashes {
    let (git, repo_root) = match open_repository(root) {
        Ok(pair) => pair,
        Err(error) => return RepoStashes::failed(error),
    };
    let output = match run_capture(
        &git,
        Some(&repo_root),
        &[
            "stash",
            "list",
            "--max-count=100",
            "--format=%gd%x00%gs%x00%ct%x1e",
        ],
        LOG_TIMEOUT,
        MAX_DIFF_BYTES,
    ) {
        Ok(out) => out,
        Err(error) => return RepoStashes::failed(error),
    };
    if !output.status.success() {
        return RepoStashes::failed(stderr_message(&output));
    }

    let raw = String::from_utf8_lossy(&output.stdout);
    let mut stashes = Vec::new();
    for record in raw.split('\x1e') {
        let trimmed = record.trim_matches(['\r', '\n']);
        if trimmed.is_empty() {
            continue;
        }
        let mut fields = trimmed.split('\0');
        let reference = fields.next().unwrap_or("").trim();
        let message = fields.next().unwrap_or("").trim();
        let ts_raw = fields.next().unwrap_or("0").trim();
        if reference.is_empty() {
            continue;
        }
        let index = reference
            .strip_prefix("stash@{")
            .and_then(|s| s.strip_suffix('}'))
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(stashes.len() as u32);
        let timestamp = ts_raw.parse::<i64>().unwrap_or(0);
        stashes.push(RepoStash {
            index,
            reference: reference.to_owned(),
            message: message.to_owned(),
            timestamp,
        });
        if stashes.len() >= MAX_STASHES {
            break;
        }
    }
    RepoStashes {
        stashes,
        error: None,
    }
}
