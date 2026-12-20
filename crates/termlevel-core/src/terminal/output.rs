//! Bounded text access and tracked result positions for workspace search.

use super::{GhosttyEmulator, State};
use regex::Regex;
use std::{collections::HashMap, ops::Range};
use termlevel_ghostty_vt::SearchTextRow;
use termlevel_protocol::pb::SearchHit;

const CURSOR: u64 = 0;
const LINE_ROWS: usize = 16;

#[derive(Default)]
pub(crate) struct OutputState {
    matches: HashMap<u64, String>,
    focus: Option<Focus>,
}

struct Focus {
    key: u64,
    text: String,
    input_epoch: u64,
    last_size: Option<(u16, u16)>,
}

pub struct ExtractedLine {
    text: String,
    spans: Vec<Span>,
}

impl ExtractedLine {
    /// Run regex matching outside the emulator mutex and return the first span
    /// to track alongside the full text and match ranges.
    pub fn find_matches(&self, regex: &Regex) -> Option<(u16, usize, String, Vec<Range<usize>>)> {
        let ranges: Vec<_> = regex.find_iter(&self.text).map(|hit| hit.range()).collect();
        let first = ranges.first()?;
        let span = self.span_at(first.start)?;
        let byte_start = span.byte;
        let byte_end = self.byte_end_at(first.end);
        Some((
            span.col,
            span.row,
            self.text[byte_start..byte_end].to_owned(),
            ranges,
        ))
    }

    pub fn into_text(self) -> String {
        self.text
    }

    fn span_at(&self, byte: usize) -> Option<&Span> {
        let end = self.spans.partition_point(|span| span.byte <= byte);
        self.spans.get(end.checked_sub(1)?)
    }

    fn byte_end_at(&self, range_end: usize) -> usize {
        let next = self.spans.partition_point(|span| span.byte < range_end);
        self.spans
            .get(next)
            .map_or(self.text.len(), |span| span.byte)
    }
}

pub enum OutputLineStep {
    Line {
        rows: usize,
        cut: bool,
        line: ExtractedLine,
    },
    Done,
    Unavailable,
}

pub struct OutputLine {
    pub text: String,
    pub ranges: Vec<Range<usize>>,
    pub key: u64,
}

struct Span {
    byte: usize,
    row: usize,
    col: u16,
    width: u16,
}

#[derive(Default)]
struct LogicalLine {
    text: String,
    spans: Vec<Span>,
}

impl LogicalLine {
    fn append(&mut self, row: usize, text_row: &SearchTextRow, min_col: Option<u16>) {
        if let Some(min_col) = min_col {
            let start_idx = text_row
                .spans
                .partition_point(|&(_, column, _)| column < min_col);
            let Some(&(byte_offset, _, _)) = text_row.spans.get(start_idx) else {
                return;
            };
            let base = self.text.len();
            self.text.push_str(&text_row.text[byte_offset..]);
            self.spans.reserve(text_row.spans.len() - start_idx);
            for &(byte, col, width) in &text_row.spans[start_idx..] {
                self.spans.push(Span {
                    byte: base + (byte - byte_offset),
                    row,
                    col,
                    width,
                });
            }
        } else {
            let base = self.text.len();
            self.text.push_str(&text_row.text);
            self.spans.reserve(text_row.spans.len());
            for &(byte, col, width) in &text_row.spans {
                self.spans.push(Span {
                    byte: base + byte,
                    row,
                    col,
                    width,
                });
            }
        }
    }

    fn hits_before(&self, end: usize, retained_start: usize) -> Vec<SearchHit> {
        let mut hits: Vec<SearchHit> = Vec::new();
        for span in self.spans.iter().take_while(|span| span.byte < end) {
            let line = span.row - retained_start;
            let col = usize::from(span.col);
            let end_col = col + usize::from(span.width);
            if let Some(hit) = hits.last_mut().filter(|hit| hit.line == line as u64) {
                hit.cols = (end_col - hit.col as usize) as u32;
            } else {
                hits.push(SearchHit {
                    line: line as u64,
                    col: col as u32,
                    cols: (end_col - col) as u32,
                });
            }
        }
        hits
    }
}

impl State {
    fn searchable(&self) -> bool {
        self.terminal.render_hold().is_none()
            && matches!(self.terminal.alternate_screen(), Ok(false))
    }

    fn output_hits(&self, key: u64, expected: &str) -> Option<Vec<SearchHit>> {
        let (col, first) = self.terminal.search_point(key).ok()??;
        if !self.range.contains(&first) {
            return None;
        }
        let mut line = LogicalLine::default();
        for row in first..self.range.end.min(first + LINE_ROWS) {
            let text_row = self.terminal.screen_search_row(row).ok()?;
            if row != first && !text_row.continued {
                break;
            }
            line.append(row, &text_row, (row == first).then_some(col));
            if line.text.len() >= expected.len() || !text_row.wrapped {
                break;
            }
        }
        line.text
            .starts_with(expected)
            .then(|| line.hits_before(expected.len(), self.range.start))
    }

    fn drop_output_focus(&mut self) {
        if let Some(focus) = self.output.focus.take() {
            self.terminal.forget_search_point(focus.key);
        }
    }
}

impl GhosttyEmulator {
    pub fn start_output_scan(&self) {
        let mut state = self.state.borrow_mut();
        let state = &mut *state;
        for (key, _) in state.output.matches.drain() {
            state.terminal.forget_search_point(key);
        }
        state.terminal.forget_search_point(CURSOR);
        if state.searchable()
            && let Some(last) = state.range.clone().next_back()
        {
            let _ = state.terminal.track_search_point(CURSOR, 0, last);
        }
    }

    /// Extract the next logical line under the emulator lock so regex matching
    /// can execute without blocking PTY ingestion or viewport rendering.
    pub fn next_output_line(&self) -> OutputLineStep {
        let mut state = self.state.borrow_mut();
        if !state.searchable() {
            return OutputLineStep::Unavailable;
        }
        let Ok(Some((_, last))) = state.terminal.search_point(CURSOR) else {
            return OutputLineStep::Done;
        };
        if !state.range.contains(&last) {
            return OutputLineStep::Done;
        }
        let mut rows = Vec::new();
        let mut first = last;
        let cut = loop {
            let Ok(text_row) = state.terminal.screen_search_row(first) else {
                return OutputLineStep::Unavailable;
            };
            let continued = text_row.continued;
            rows.push((first, text_row));
            if !continued || first == state.range.start {
                break false;
            }
            if rows.len() == LINE_ROWS {
                break true;
            }
            first -= 1;
        };
        let count = rows.len();
        if first > state.range.start {
            if state
                .terminal
                .track_search_point(CURSOR, 0, first - 1)
                .is_err()
            {
                return OutputLineStep::Unavailable;
            }
        } else {
            state.terminal.forget_search_point(CURSOR);
        }
        let mut line = LogicalLine::default();
        for (row, text_row) in rows.into_iter().rev() {
            line.append(row, &text_row, None);
        }
        line.text.truncate(line.text.trim_end().len());
        OutputLineStep::Line {
            rows: count,
            cut,
            line: ExtractedLine {
                text: line.text,
                spans: line.spans,
            },
        }
    }

    /// Track one matched output hit under a brief emulator lock after off-lock matching.
    pub fn track_output_hit(&self, key: u64, col: u16, row: usize, expected: String) -> bool {
        let mut state = self.state.borrow_mut();
        if !state.searchable() || !state.range.contains(&row) {
            return false;
        }
        if state.terminal.track_search_point(key, col, row).is_err() {
            return false;
        }
        state.output.matches.insert(key, expected);
        true
    }

    pub fn stop_output_scan(&self) {
        self.state.borrow_mut().terminal.forget_search_point(CURSOR);
    }

    pub fn queue_output_reveal(&self, key: u64, input_epoch: u64) -> Result<(), String> {
        let mut state = self.state.borrow_mut();
        if !state.searchable() {
            return Err(
                "The terminal is changing screens. Try again after it returns to its main screen."
                    .into(),
            );
        }
        let Some(text) = state.output.matches.get(&key) else {
            return Err("This output is no longer available. Search again.".into());
        };
        if state.output_hits(key, text).is_none() {
            return Err("This output changed or scrolled out of the buffer.".into());
        }
        let text = state.output.matches.remove(&key).unwrap();
        state.drop_output_focus();
        state.output.focus = Some(Focus {
            key,
            text,
            input_epoch,
            last_size: None,
        });
        Ok(())
    }

    pub fn output_focus(&self, input_epoch: u64) -> (bool, Vec<SearchHit>) {
        let mut state = self.state.borrow_mut();
        if !state.searchable() {
            return (false, Vec::new());
        }
        let Some(focus) = &state.output.focus else {
            return (false, Vec::new());
        };
        if focus.input_epoch != input_epoch {
            state.drop_output_focus();
            return (false, Vec::new());
        }
        let hits = state.output_hits(focus.key, &focus.text);
        let Some(hits) = hits else {
            state.drop_output_focus();
            return (false, Vec::new());
        };
        let size = (state.size.cols, state.size.rows);
        let before = state.output.focus.as_mut().unwrap().last_size.replace(size);
        (before != Some(size), hits)
    }

    pub fn output_geometry(&self) -> (usize, usize, u16) {
        let state = self.state.borrow();
        (state.range.len(), state.size.rows.into(), state.size.cols)
    }

    pub fn clear_output_focus(&self) {
        self.state.borrow_mut().drop_output_focus();
    }
}
