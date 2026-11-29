//! File-path candidate extraction, local filesystem verification, remote
//! hostname matching for `file://` URIs, and remote probe finalization.

use super::{Candidate, LinkHost, PathCandidate, Resolved, Target, format_file_target};
use crate::hosts::link_probe::ProbedPath;
use std::path::{Path, PathBuf};
use url::Url;

fn normalize_hostname(value: &str) -> &str {
    let trimmed = value.trim().trim_end_matches('.');
    trimmed
        .strip_suffix(".local")
        .or_else(|| trimmed.strip_suffix(".LOCAL"))
        .unwrap_or(trimmed)
}

pub(super) fn host_matches_file_uri(uri_host: &str, host: LinkHost<'_>) -> bool {
    if uri_host.is_empty() || uri_host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    let Some(expected) = host.hostname else {
        return false;
    };
    if uri_host.eq_ignore_ascii_case(expected) {
        return true;
    }
    let a = normalize_hostname(uri_host);
    let b = normalize_hostname(expected);
    !a.is_empty() && a.eq_ignore_ascii_case(b)
}

pub(super) fn file_candidate(url: &Url, cwd: &Path, host: LinkHost<'_>) -> Option<Candidate> {
    let uri_host = url.host_str().unwrap_or("");
    if !host_matches_file_uri(uri_host, host) {
        return None;
    }
    let original = if uri_host.is_empty() || uri_host.eq_ignore_ascii_case("localhost") {
        url.to_file_path().ok()?
    } else {
        // Re-host to `localhost` so `url::Url::to_file_path` decodes percent-escapes
        // and extracts the POSIX path cleanly for a matched remote host.
        let mut local_url = url.clone();
        local_url.set_host(Some("localhost")).ok()?;
        local_url.to_file_path().ok()?
    };
    let original_str = original.to_string_lossy().into_owned();
    let mut probes = Vec::with_capacity(2);
    if let Some(text) = original.to_str() {
        let (raw, line, column) = split_suffix(text);
        if line.is_some() {
            probes.push((raw.to_owned(), line, column));
            probes.push((original_str, None, None));
        } else {
            probes.push((original_str, None, None));
        }
    } else {
        probes.push((original_str, None, None));
    }
    Some(Candidate::Path(PathCandidate {
        cwd: cwd.to_path_buf(),
        probes,
        start: 0,
        end: 0,
        at: (0, 0),
    }))
}

pub(super) fn path_candidate(token: &str, cwd: &Path) -> Option<Candidate> {
    let (raw, line, column) = split_suffix(token);
    if !looks_like_path(raw, line) {
        return None;
    }
    let mut probes = Vec::with_capacity(2);
    probes.push((raw.to_owned(), line, column));
    if line.is_some() {
        // A real filename may contain `:12`; prefer the whole token when the
        // stripped path does not exist.
        probes.push((token.to_owned(), None, None));
    }
    Some(Candidate::Path(PathCandidate {
        cwd: cwd.to_path_buf(),
        probes,
        start: 0,
        end: 0,
        at: (0, 0),
    }))
}

/// Resolves a path candidate synchronously against the local filesystem.
pub(in crate::session_view) fn resolve_local_candidate(
    candidate: PathCandidate,
) -> Option<Resolved> {
    for (raw, line, column) in &candidate.probes {
        if let Some(path) = resolve_path(raw, &candidate.cwd)
            && let Some(mut found) = finish_path(path, *line, *column)
        {
            found.start = candidate.start;
            found.end = candidate.end;
            found.at = candidate.at;
            return Some(found);
        }
    }
    None
}

/// Finalizes a remote daemon probe reply into a `Resolved` file target.
pub(in crate::session_view) fn finish_probed(
    candidate: &PathCandidate,
    probed: &ProbedPath,
) -> Option<Resolved> {
    let (_, line, column) = candidate.probes.get(probed.matched_index)?;
    if line.is_some() && probed.is_dir {
        return None;
    }
    let hint = format_file_target(&probed.resolved_path, *line, *column);
    let mut resolved = Resolved::new(
        Target::File {
            path: probed.resolved_path.clone(),
            line: *line,
            column: *column,
            is_dir: probed.is_dir,
        },
        hint,
    );
    resolved.start = candidate.start;
    resolved.end = candidate.end;
    resolved.at = candidate.at;
    Some(resolved)
}

fn looks_like_path(raw: &str, line: Option<u32>) -> bool {
    if raw.is_empty() || raw.starts_with("//") {
        return false;
    }
    raw.starts_with('/')
        || raw == "~"
        || raw.starts_with("~/")
        || raw.starts_with("./")
        || raw.starts_with("../")
        || raw.contains('/')
        || line.is_some()
}

fn resolve_path(raw: &str, cwd: &Path) -> Option<PathBuf> {
    if raw.is_empty() || raw.contains('\0') {
        return None;
    }
    if raw == "~" {
        return home();
    }
    if let Some(rest) = raw.strip_prefix("~/") {
        return Some(home()?.join(rest));
    }
    if raw.starts_with('~') {
        return None;
    }
    let path = Path::new(raw);
    Some(if path.is_absolute() {
        path.to_path_buf()
    } else {
        cwd.join(path)
    })
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|home| !home.is_empty())
        .map(PathBuf::from)
}

fn finish_path(path: PathBuf, line: Option<u32>, column: Option<u32>) -> Option<Resolved> {
    if !path.is_absolute() {
        return None;
    }
    let meta = std::fs::metadata(&path).ok()?;
    if line.is_some() && !meta.is_file() {
        return None;
    }
    let hint = format_file_target(&path, line, column);
    Some(Resolved::new(
        Target::File {
            path,
            line,
            column,
            is_dir: meta.is_dir(),
        },
        hint,
    ))
}

/// Splits an optional `:line` or `:line:column` suffix. A non-numeric suffix
/// stays part of the path.
fn split_suffix(input: &str) -> (&str, Option<u32>, Option<u32>) {
    let mut end = input.len();
    let mut line = None;
    let mut column = None;
    for _ in 0..2 {
        let Some(colon) = input[..end].rfind(':') else {
            break;
        };
        let tail = &input[colon + 1..end];
        if tail.is_empty() || !tail.bytes().all(|b| b.is_ascii_digit()) {
            break;
        }
        let Ok(number) = tail.parse::<u32>() else {
            break;
        };
        if line.is_none() {
            line = Some(number);
        } else {
            column = line.take();
            line = Some(number);
        }
        end = colon;
    }
    (&input[..end], line, column)
}
