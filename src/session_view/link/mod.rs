//! Resolve the link under a pointer cell.
//!
//! OSC 8 is authoritative: a cell that carries a hyperlink never falls back to
//! its printed text. Other cells are scanned only for the token under the
//! pointer, against the already published window, so this stays a hover-time
//! operation and never rescans the viewport per frame.
use crate::terminal::{GridRun, WindowSnap};
use std::{
    fmt::Write as _,
    path::{Path, PathBuf},
};
use url::Url;

mod row;
mod rules;
use row::{RowText, hyperlink_at};
pub(crate) use rules::Rules;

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
    fn new(target: Target, hint: String) -> Self {
        Self {
            target,
            hint,
            start: 0,
            end: 0,
            at: (0, 0),
        }
    }
}

pub(super) async fn open_url(url: String) -> bool {
    nsh_core::element::open_url(url).await
}

fn format_file_target(path: &Path, line: Option<u32>, column: Option<u32>) -> String {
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

fn resolve_runs(
    runs: &[GridRun],
    col: u16,
    row: usize,
    cols: u16,
    cwd: &Path,
    rules: &Rules,
) -> Option<Resolved> {
    if let Some((uri, start, end)) = hyperlink_at(runs, col) {
        // An OSC 8 target is still a target when this resolver refuses it.
        // Falling through would let the printed label open something else.
        let mut resolved = from_uri(uri, cwd, rules, true)?;
        (resolved.start, resolved.end, resolved.at) = (start, end, (col, row));
        return Some(resolved);
    }
    let text = RowText::new(runs, cols as usize);
    let byte = text.byte_at(col as usize)?;
    if let Some(mut resolved) = text.rule_at(byte, cwd, rules) {
        resolved.at = (col, row);
        return Some(resolved);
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
    let mut resolved = if looks_like_text_url(token, rules) {
        from_uri(token, cwd, rules, rules.paths)?
    } else if rules.paths && !token.contains("://") {
        path_target(token, cwd)?
    } else {
        return None;
    };
    (resolved.start, resolved.end, resolved.at) = (link_start, link_end, (col, row));
    Some(resolved)
}

fn from_uri(uri: &str, cwd: &Path, rules: &Rules, allow_file: bool) -> Option<Resolved> {
    let uri = uri.trim();
    if uri.is_empty() {
        return None;
    }
    if let Ok(url) = Url::parse(uri) {
        if url.scheme().eq_ignore_ascii_case("file") {
            return allow_file.then(|| file_target(&url)).flatten();
        }
        if nsh_core::open_url::check_url(uri).is_ok() && rules.allows_scheme(url.scheme()) {
            return Some(Resolved::new(Target::Url(uri.to_owned()), url_hint(uri)));
        }
        return None;
    }
    path_target(uri, cwd)
}

fn url_hint(uri: &str) -> String {
    nsh_core::open_url::hint_url(uri, 120)
        .map(|(head, rest)| format!("{head}{rest}"))
        .unwrap_or_else(|| uri.to_owned())
}

fn file_target(url: &Url) -> Option<Resolved> {
    let host = url.host_str().unwrap_or("");
    if !host.is_empty() && !host.eq_ignore_ascii_case("localhost") {
        return None;
    }
    let original = url.to_file_path().ok()?;
    let (path, line, column) = match original.to_str() {
        Some(text) => {
            let (raw, line, column) = split_suffix(text);
            (PathBuf::from(raw), line, column)
        }
        None => (original.clone(), None, None),
    };
    finish_path(path, line, column).or_else(|| {
        line.is_some()
            .then(|| finish_path(original, None, None))
            .flatten()
    })
}

fn path_target(token: &str, cwd: &Path) -> Option<Resolved> {
    let (raw, line, column) = split_suffix(token);
    if !looks_like_path(raw, line) {
        return None;
    }
    if let Some(path) = resolve_path(raw, cwd)
        && let Some(found) = finish_path(path, line, column)
    {
        return Some(found);
    }
    if line.is_some() {
        // A real filename may contain `:12`; prefer the whole token when the
        // stripped path does not exist.
        if let Some(path) = resolve_path(token, cwd) {
            return finish_path(path, None, None);
        }
    }
    None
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
            '<' | '>' | '"' | '\'' | '`' | '|' | '“' | '”' | '‘' | '’'
        )
}

fn trim_span(token: &str) -> (usize, usize) {
    let mut start = 0;
    while let Some(ch) = token[start..].chars().next() {
        if matches!(
            ch,
            '(' | '[' | '{' | '<' | '\'' | '"' | '`' | '“' | '”' | '‘' | '’'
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
            '。' | '，' | '；' | '：' | '！' | '？' | '、' | '）' | '】' | '》' => true,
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

#[cfg(test)]
mod tests;
