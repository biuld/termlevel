use std::collections::HashMap;
use std::path::PathBuf;

use super::*;

const MAX_EXPORT_COMMITS: usize = 256;
const MAX_EXPORT_PATCH_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct FileLineStat {
    pub additions: Option<u32>,
    pub deletions: Option<u32>,
    pub binary: bool,
}

/// Parse `git show --numstat -z --find-renames` output keyed by destination path.
pub(super) fn parse_numstat_z(bytes: &[u8]) -> HashMap<String, FileLineStat> {
    let mut stats = HashMap::new();
    let mut parts = bytes.split(|byte| *byte == 0);
    while let Some(raw) = parts.next() {
        let entry = String::from_utf8_lossy(raw);
        let trimmed = entry.trim_start_matches(['\n', '\r']);
        if trimmed.is_empty() {
            continue;
        }
        let mut fields = trimmed.splitn(3, '\t');
        let Some(added_raw) = fields.next() else {
            continue;
        };
        let Some(deleted_raw) = fields.next() else {
            continue;
        };
        let Some(path_raw) = fields.next() else {
            continue;
        };
        let path = if path_raw.is_empty() {
            // In `-z --numstat`, renames/copies emit `<add>\t<del>\t\0<old>\0<new>\0`.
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
            FileLineStat {
                additions: None,
                deletions: None,
                binary: true,
            }
        } else {
            FileLineStat {
                additions: added_raw.trim().parse::<u32>().ok(),
                deletions: deleted_raw.trim().parse::<u32>().ok(),
                binary: false,
            }
        };
        stats.insert(path, stat);
    }
    stats
}

/// Generate a combined `git format-patch` mbox document for one or more commits.
/// Callers pass `oids` in apply order (oldest first).
pub(super) fn format_patch_sync(root: &str, oids: &[String]) -> Result<String, String> {
    if oids.is_empty() {
        return Err("Select at least one commit to export.".into());
    }
    if oids.len() > MAX_EXPORT_COMMITS {
        return Err(format!(
            "Export at most {MAX_EXPORT_COMMITS} commits at once."
        ));
    }
    for oid in oids {
        if oid.len() < 4
            || oid.len() > 64
            || !oid.chars().all(|character| character.is_ascii_hexdigit())
        {
            return Err("Not a commit hash.".into());
        }
    }
    let (git, repo_root) = open_repository(root)?;
    let mut combined = String::new();
    for oid in oids {
        let remaining = MAX_EXPORT_PATCH_BYTES.saturating_sub(combined.len());
        if remaining == 0 {
            return Err("The exported patch exceeds the 16 MiB limit.".into());
        }
        let output = run_capture(
            &git,
            Some(&repo_root),
            &[
                "format-patch",
                "-1",
                "--stdout",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--first-parent",
                "-m",
                oid,
            ],
            LOG_TIMEOUT,
            remaining,
        )?;
        if !output.status.success() {
            return Err(stderr_message(&output));
        }
        if output.truncated {
            return Err("The exported patch exceeds the 16 MiB limit.".into());
        }
        let chunk = String::from_utf8_lossy(&output.stdout);
        if !combined.is_empty() && !combined.ends_with('\n') && !chunk.is_empty() {
            combined.push('\n');
        }
        combined.push_str(&chunk);
    }
    if combined.trim().is_empty() {
        return Err("No patch content was produced for the selected commits.".into());
    }
    Ok(combined)
}

pub(super) fn write_patch_file(path: &PathBuf, patch: &str) -> Result<String, String> {
    std::fs::write(path, patch.as_bytes())
        .map_err(|error| format!("Could not write the patch file: {error}"))?;
    Ok(path.to_string_lossy().into_owned())
}
