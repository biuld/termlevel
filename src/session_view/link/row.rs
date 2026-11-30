//! Row-level text reconstruction and OSC 8 span lookup for link resolution.

use super::{Candidate, LinkHost, Rules, from_uri_candidate, is_delimiter};
use crate::terminal::GridRun;
use std::path::Path;
use unicode_width::UnicodeWidthChar;

pub(super) fn hyperlink_at(runs: &[GridRun], col: u16) -> Option<(&str, u16, u16)> {
    let col = col as usize;
    let index = runs
        .iter()
        .position(|run| run.col <= col && col < run.col + run.cells)?;
    let uri = runs[index].hyperlink.as_deref()?;
    let mut start = runs[index].col;
    let mut end = runs[index].col + runs[index].cells;
    for run in runs[..index].iter().rev() {
        if run.hyperlink.as_deref() != Some(uri) || run.col + run.cells != start {
            break;
        }
        start = run.col;
    }
    for run in &runs[index + 1..] {
        if run.hyperlink.as_deref() != Some(uri) || run.col != end {
            break;
        }
        end = run.col + run.cells;
    }
    Some((uri, start as u16, end as u16))
}

/// One visible row as text plus a column-to-byte map. Runs are joined so a
/// token split by SGR styling is still one token.
pub(super) struct RowText {
    pub(super) text: String,
    starts: Vec<Option<usize>>,
}

impl RowText {
    pub(super) fn new(runs: &[GridRun], cols: usize) -> Self {
        let mut text = String::new();
        let mut starts = vec![None; cols];
        let mut col = 0usize;
        for span in runs {
            let end = span.col.saturating_add(span.cells).min(cols);
            while col < span.col && col < cols {
                starts[col] = Some(text.len());
                text.push(' ');
                col += 1;
            }
            if span.run.style.hidden {
                while col < end {
                    starts[col] = Some(text.len());
                    text.push(' ');
                    col += 1;
                }
                continue;
            }
            if span.run.text.is_ascii() {
                for ch in span.run.text.chars() {
                    let start = text.len();
                    text.push(ch);
                    if col < end {
                        starts[col] = Some(start);
                        col += 1;
                    }
                }
                while col < end {
                    starts[col] = Some(text.len());
                    text.push(' ');
                    col += 1;
                }
            } else if span.cells <= 2 {
                // Single non-ASCII grapheme from Ghostty: bind all owned cells
                // (1 or 2) directly to the grapheme's byte offset without
                // inserting spaces or letting unicode_width drift past `end`.
                let start = text.len();
                text.push_str(&span.run.text);
                while col < end {
                    starts[col] = Some(start);
                    col += 1;
                }
            } else {
                let mut last_start = text.len();
                for ch in span.run.text.chars() {
                    let start = text.len();
                    text.push(ch);
                    let width = ch.width().unwrap_or(0);
                    if width == 0 {
                        continue;
                    }
                    last_start = start;
                    for _ in 0..width {
                        if col >= end {
                            break;
                        }
                        starts[col] = Some(start);
                        col += 1;
                    }
                }
                while col < end {
                    starts[col] = Some(last_start);
                    col += 1;
                }
            }
        }
        Self { text, starts }
    }

    pub(super) fn byte_at(&self, col: usize) -> Option<usize> {
        self.starts.get(col).copied().flatten()
    }

    pub(super) fn token_range_at(&self, byte: usize) -> Option<(usize, usize)> {
        let text = &self.text;
        if byte >= text.len() || !text.is_char_boundary(byte) {
            return None;
        }
        if text[byte..].chars().next().is_some_and(is_delimiter) {
            return None;
        }
        let start = text[..byte]
            .char_indices()
            .rev()
            .find(|(_, ch)| is_delimiter(*ch))
            .map_or(0, |(index, ch)| index + ch.len_utf8());
        let end = text[byte..]
            .char_indices()
            .find(|(_, ch)| is_delimiter(*ch))
            .map_or(text.len(), |(index, _)| byte + index);
        Some((start, end))
    }

    /// The window columns covering bytes `start..end`, end exclusive.
    pub(super) fn span(&self, start: usize, end: usize) -> Option<(u16, u16)> {
        let mut first = None;
        let mut last = None;
        for (col, byte) in self.starts.iter().enumerate() {
            let Some(byte) = *byte else {
                continue;
            };
            if byte >= start && byte < end {
                first.get_or_insert(col);
                last = Some(col);
            }
        }
        Some((
            u16::try_from(first?).ok()?,
            u16::try_from(last?.checked_add(1)?).ok()?,
        ))
    }

    /// A custom rule whose match contains `byte`. Rules see the whole row, so a
    /// pattern can include spaces that token detection would split.
    pub(super) fn rule_at(
        &self,
        byte: usize,
        cwd: &Path,
        rules: &Rules,
        host: LinkHost<'_>,
    ) -> Option<Candidate> {
        for rule in &rules.rules {
            for captures in rule.regex.captures_iter(&self.text) {
                let Some(matched) = captures.get(0) else {
                    continue;
                };
                if matched.start() > byte || byte >= matched.end() {
                    continue;
                }
                let mut expanded = String::new();
                captures.expand(&rule.template, &mut expanded);
                if expanded.is_empty() {
                    expanded.push_str(matched.as_str());
                }
                if expanded.len() > 16 * 1024 {
                    continue;
                }
                let Some(mut candidate) = from_uri_candidate(&expanded, cwd, rules, true, host)
                else {
                    continue;
                };
                let (start, end) = self.span(matched.start(), matched.end())?;
                match &mut candidate {
                    Candidate::Resolved(resolved) => {
                        (resolved.start, resolved.end) = (start, end);
                    }
                    Candidate::Path(path) => {
                        (path.start, path.end) = (start, end);
                    }
                }
                return Some(candidate);
            }
        }
        None
    }
}
