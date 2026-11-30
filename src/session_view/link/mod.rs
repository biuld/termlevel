//! Resolve the link under a pointer cell.
//!
//! OSC 8 is authoritative: a cell that carries a hyperlink never falls back to
//! its printed text. Other cells are scanned only for the token under the
//! pointer, against the already published window, so this stays a hover-time
//! operation and never rescans the viewport per frame.
//!
//! Resolution splits into pure lexical extraction (`extract`) and host-side
//! existence probing (`resolve_local_candidate` for local hosts, or
//! `hosts::link_probe` + `finish_probed` for remote SSH hosts).
use crate::terminal::{GridRun, WindowSnap};
use std::{
    fmt::Write as _,
    path::{Path, PathBuf},
};
use url::Url;

mod path;
mod row;
mod rules;
use path::{file_candidate, path_candidate};
pub(super) use path::{finish_probed, resolve_local_candidate};
use row::{RowText, hyperlink_at};
pub(crate) use rules::Rules;

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct LinkHost<'a> {
    pub(super) hostname: Option<&'a str>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Target {
    Url(String),
    File {
        path: PathBuf,
        line: Option<u32>,
        column: Option<u32>,
        is_dir: bool,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Resolved {
    pub target: Target,
    pub hint: String,
    /// Window columns the link covers, end exclusive: the hover underline.
    pub start: u16,
    pub end: u16,
    /// Window cell under the pointer: the tooltip's trigger.
    pub at: (u16, usize),
}

impl Resolved {
    pub(super) fn new(target: Target, hint: String) -> Self {
        Self {
            target,
            hint,
            start: 0,
            end: 0,
            at: (0, 0),
        }
    }
}

/// A lexically valid file-path candidate waiting for host existence verification.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct PathCandidate {
    pub(super) cwd: PathBuf,
    /// Ordered probe candidates paired with optional 1-based `(line, column)`.
    pub(super) probes: Vec<(String, Option<u32>, Option<u32>)>,
    pub(super) start: u16,
    pub(super) end: u16,
    pub(super) at: (u16, usize),
}

impl PathCandidate {
    pub(super) fn probe_paths(&self) -> Vec<String> {
        self.probes.iter().map(|(raw, _, _)| raw.clone()).collect()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Candidate {
    Resolved(Resolved),
    Path(PathCandidate),
}

impl Candidate {
    fn set_span(&mut self, start: u16, end: u16, at: (u16, usize)) {
        match self {
            Self::Resolved(resolved) => {
                resolved.start = start;
                resolved.end = end;
                resolved.at = at;
            }
            Self::Path(path) => {
                path.start = start;
                path.end = end;
                path.at = at;
            }
        }
    }
}

pub(super) async fn open_url(url: String) -> bool {
    nsh_core::element::open_url(url).await
}

/// Validates an external URL against NSH's safe-URL floor and the shared
/// `Settings → Links` allowed-scheme list.
pub(crate) fn check_external_url(uri: &str, allowed_schemes: Option<&str>) -> Result<(), String> {
    let uri = uri.trim();
    if uri.is_empty() {
        return Err("The URL is empty.".into());
    }
    let parsed = Url::parse(uri).map_err(|_| "The URL is not valid.".to_owned())?;
    if parsed.scheme().eq_ignore_ascii_case("file") {
        return Err("File URLs cannot be opened as external links.".into());
    }
    nsh_core::open_url::check_url(uri)
        .map_err(|_| format!("The '{}' URL scheme cannot be opened.", parsed.scheme()))?;
    if !Rules::allows_scheme_list(allowed_schemes, parsed.scheme()) {
        return Err(format!(
            "The '{}' scheme is not allowed in Settings → Links.",
            parsed.scheme()
        ));
    }
    Ok(())
}

pub(super) fn format_file_target(path: &Path, line: Option<u32>, column: Option<u32>) -> String {
    let mut text = path.display().to_string();
    if let Some(line) = line {
        let _ = write!(text, ":{line}");
        if let Some(column) = column {
            let _ = write!(text, ":{column}");
        }
    }
    text
}

/// The text Copy Link Address puts on the clipboard.
pub(super) fn target_text(target: &Target) -> String {
    match target {
        Target::Url(url) => url.clone(),
        Target::File {
            path, line, column, ..
        } => format_file_target(path, *line, *column),
    }
}

/// Pure lexical extraction (no filesystem I/O). URLs return immediately as
/// `Candidate::Resolved`; path-like targets return `Candidate::Path`.
pub(super) fn extract(
    snap: &WindowSnap,
    col: u16,
    row: usize,
    cwd: &Path,
    rules: &Rules,
    host: LinkHost<'_>,
) -> Option<Candidate> {
    let runs = snap.rows.get(row)?;
    extract_runs(runs, col, row, snap.frame.cols, cwd, rules, host)
}

/// Synchronous local resolution (used for unit tests).
#[cfg(test)]
pub(super) fn resolve(
    snap: &WindowSnap,
    col: u16,
    row: usize,
    cwd: &Path,
    rules: &Rules,
) -> Option<Resolved> {
    let runs = snap.rows.get(row)?;
    resolve_runs(runs, col, row, snap.frame.cols, cwd, rules)
}

#[cfg(test)]
fn resolve_runs(
    runs: &[GridRun],
    col: u16,
    row: usize,
    cols: u16,
    cwd: &Path,
    rules: &Rules,
) -> Option<Resolved> {
    match extract_runs(runs, col, row, cols, cwd, rules, LinkHost::default())? {
        Candidate::Resolved(resolved) => Some(resolved),
        Candidate::Path(path) => resolve_local_candidate(path),
    }
}

fn extract_runs(
    runs: &[GridRun],
    col: u16,
    row: usize,
    cols: u16,
    cwd: &Path,
    rules: &Rules,
    host: LinkHost<'_>,
) -> Option<Candidate> {
    if let Some((uri, start, end)) = hyperlink_at(runs, col) {
        // An OSC 8 target is still a target when this resolver refuses it.
        // Falling through would let the printed label open something else.
        let mut candidate = from_uri_candidate(uri, cwd, rules, true, host)?;
        candidate.set_span(start, end, (col, row));
        return Some(candidate);
    }
    let text = RowText::new(runs, cols as usize);
    let byte = text.byte_at(col as usize)?;
    if let Some(mut candidate) = text.rule_at(byte, cwd, rules, host) {
        match &mut candidate {
            Candidate::Resolved(r) => r.at = (col, row),
            Candidate::Path(p) => p.at = (col, row),
        }
        return Some(candidate);
    }
    let (raw_start, raw_end) = text.token_range_at(byte)?;
    let (trim_start, trim_end) = trim_span(&text.text[raw_start..raw_end]);
    let start = raw_start + trim_start;
    let end = raw_start + trim_end;
    if start >= end {
        return None;
    }
    let token = &text.text[start..end];
    let (link_start, link_end) = text.span(start, end)?;
    let mut candidate = if looks_like_text_url(token, rules) {
        from_uri_candidate(token, cwd, rules, rules.paths, host)?
    } else if rules.paths && !token.contains("://") {
        path_candidate(token, cwd)?
    } else {
        return None;
    };
    candidate.set_span(link_start, link_end, (col, row));
    Some(candidate)
}

pub(super) fn from_uri_candidate(
    uri: &str,
    cwd: &Path,
    rules: &Rules,
    allow_file: bool,
    host: LinkHost<'_>,
) -> Option<Candidate> {
    let uri = uri.trim();
    if uri.is_empty() {
        return None;
    }
    if let Ok(url) = Url::parse(uri) {
        if url.scheme().eq_ignore_ascii_case("file") {
            return allow_file
                .then(|| file_candidate(&url, cwd, host))
                .flatten();
        }
        if nsh_core::open_url::check_url(uri).is_ok() && rules.allows_scheme(url.scheme()) {
            return Some(Candidate::Resolved(Resolved::new(
                Target::Url(uri.to_owned()),
                url_hint(uri),
            )));
        }
        return None;
    }
    path_candidate(uri, cwd)
}

fn url_hint(uri: &str) -> String {
    nsh_core::open_url::hint_url(uri, 120)
        .map(|(head, rest)| format!("{head}{rest}"))
        .unwrap_or_else(|| uri.to_owned())
}

/// Only tokens that spell a scheme and either use `scheme://` or the two
/// address-like schemes are eligible for plain-text URL detection. This keeps
/// prose such as `Note: value` from becoming a link.
fn looks_like_text_url(token: &str, rules: &Rules) -> bool {
    let Some((scheme, rest)) = token.split_once(':') else {
        return false;
    };
    if !rules::is_valid_scheme(scheme) {
        return false;
    }
    if scheme.eq_ignore_ascii_case("file") {
        return rules.paths && rest.starts_with("//");
    }
    if !rules.urls || !rules.allows_scheme(&scheme.to_ascii_lowercase()) {
        return false;
    }
    rest.starts_with("//")
        || scheme.eq_ignore_ascii_case("mailto")
        || scheme.eq_ignore_ascii_case("tel")
}

fn is_delimiter(c: char) -> bool {
    c.is_whitespace()
        || matches!(
            c,
            '<' | '>'
                | '"'
                | '\''
                | '`'
                | '|'
                | '“'
                | '”'
                | '‘'
                | '’'
                | '，'
                | '。'
                | '、'
                | '；'
                | '：'
                | '！'
                | '？'
                | '（'
                | '）'
                | '【'
                | '】'
                | '《'
                | '》'
                | '「'
                | '」'
                | '『'
                | '』'
                | '〔'
                | '〕'
                | '〈'
                | '〉'
        )
}

fn trim_span(token: &str) -> (usize, usize) {
    let mut start = 0;
    while let Some(ch) = token[start..].chars().next() {
        if matches!(
            ch,
            '(' | '['
                | '{'
                | '<'
                | '\''
                | '"'
                | '`'
                | '“'
                | '”'
                | '‘'
                | '’'
                | '（'
                | '【'
                | '《'
                | '「'
                | '『'
                | '〔'
                | '〈'
        ) {
            start += ch.len_utf8();
        } else {
            break;
        }
    }
    let mut end = token.len();
    while let Some(last) = token[start..end].chars().next_back() {
        let visible = &token[start..end];
        let trim = match last {
            '.' | ',' | ';' | '!' | '?' | ':' | '\'' | '"' | '`' | '“' | '”' | '‘' | '’' => {
                true
            }
            ')' => count(visible, '(') < count(visible, ')'),
            ']' => count(visible, '[') < count(visible, ']'),
            '}' => count(visible, '{') < count(visible, '}'),
            '>' => true,
            '。' | '，' | '；' | '：' | '！' | '？' | '、' | '）' | '】' | '》' | '」' | '』'
            | '〕' | '〉' => true,
            _ => false,
        };
        if !trim {
            break;
        }
        end -= last.len_utf8();
    }
    (start, end)
}

fn count(text: &str, c: char) -> usize {
    text.chars().filter(|&x| x == c).count()
}

#[cfg(test)]
mod tests;
