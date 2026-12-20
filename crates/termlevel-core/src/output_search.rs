//! Bounded workspace search across open terminal buffers, independent of UI views.

use crate::{
    sessions::{Session, SessionManager},
    terminal::output::{OutputLine, OutputLineStep},
};
use regex::RegexBuilder;
use std::{
    ops::Range,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use termlevel_protocol::pb::{OutputMatch, OutputResults, SearchRange};

const PER_SESSION_ROWS: usize = 8_192;
const WORKSPACE_ROWS: usize = 32_768;
const PER_SESSION_HITS: usize = 20;
const WORKSPACE_HITS: usize = 80;
const SESSIONS: usize = 128;
const TURN_ROWS: usize = 24;
const TIME: Duration = Duration::from_secs(1);

const WINDOW_UTF16: usize = 240;
const LEAD_UTF16: usize = 60;

#[derive(Default)]
pub struct OutputSearcher {
    generation: AtomicU64,
    key: AtomicU64,
    scan: Mutex<()>,
}

impl OutputSearcher {
    pub fn cancel(&self) {
        self.generation.fetch_add(1, Ordering::Relaxed);
    }

    pub fn query(
        &self,
        manager: &Mutex<SessionManager>,
        ids: Vec<String>,
        query: &str,
    ) -> Result<OutputResults, String> {
        let run = self.generation.fetch_add(1, Ordering::Relaxed) + 1;
        if query.trim().is_empty() {
            return Ok(OutputResults::default());
        }
        if query.chars().count() > 1_024 {
            return Err("Search text is limited to 1,024 characters.".into());
        }
        let _slot = self
            .scan
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut result = OutputResults::default();
        if self.generation.load(Ordering::Relaxed) != run {
            return Ok(result);
        }
        let regex = RegexBuilder::new(&regex::escape(query))
            .case_insensitive(true)
            .build()
            .map_err(|e| e.to_string())?;
        if self.generation.load(Ordering::Relaxed) != run {
            return Ok(result);
        }
        let deadline = Instant::now() + TIME;
        let cursors = {
            let manager = manager.lock().unwrap_or_else(|p| p.into_inner());
            result.partial = ids.len() > SESSIONS;
            ids.into_iter()
                .take(SESSIONS)
                .filter_map(|id| {
                    let session = manager.get(&id).ok()?;
                    Some(Cursor {
                        id,
                        session,
                        rows: 0,
                        done: false,
                        hits: Vec::new(),
                    })
                })
                .collect::<Vec<_>>()
        };
        let (mut rows, mut hits) = (0, 0);
        let mut remaining = cursors.len();
        for cursor in &cursors {
            cursor
                .session
                .emulator
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .start_output_scan();
        }
        let mut guard = ScanGuard { cursors };
        'rounds: while remaining > 0 {
            for cursor in guard.cursors.iter_mut().filter(|cursor| !cursor.done) {
                let turn_start = cursor.rows;
                while cursor.rows - turn_start < TURN_ROWS {
                    if self.generation.load(Ordering::Relaxed) != run {
                        break 'rounds;
                    }
                    if rows >= WORKSPACE_ROWS
                        || hits >= WORKSPACE_HITS
                        || Instant::now() >= deadline
                    {
                        result.partial = true;
                        break 'rounds;
                    }
                    if cursor.rows >= PER_SESSION_ROWS || cursor.hits.len() >= PER_SESSION_HITS {
                        result.partial = true;
                        cursor.done = true;
                        break;
                    }
                    // Extract one logical line under a brief lock, then run regex
                    // matching off-lock so PTY ingestion and rendering stay responsive.
                    let step = {
                        let emulator = cursor
                            .session
                            .emulator
                            .lock()
                            .unwrap_or_else(|p| p.into_inner());
                        emulator.next_output_line()
                    };
                    match step {
                        OutputLineStep::Done => {
                            cursor.done = true;
                            break;
                        }
                        OutputLineStep::Unavailable => {
                            result.partial = true;
                            cursor.done = true;
                            break;
                        }
                        OutputLineStep::Line {
                            rows: count,
                            cut,
                            line,
                        } => {
                            cursor.rows += count;
                            rows += count;
                            result.partial |= cut;
                            if let Some((col, row, expected, ranges)) = line.find_matches(&regex) {
                                let key = self.key.fetch_add(1, Ordering::Relaxed) + 1;
                                let tracked = {
                                    let emulator = cursor
                                        .session
                                        .emulator
                                        .lock()
                                        .unwrap_or_else(|p| p.into_inner());
                                    emulator.track_output_hit(key, col, row, expected)
                                };
                                if tracked {
                                    cursor.hits.push(excerpt(
                                        &cursor.id,
                                        OutputLine {
                                            text: line.into_text(),
                                            ranges,
                                            key,
                                        },
                                    ));
                                    hits += 1;
                                }
                            }
                        }
                    }
                }
                if cursor.done {
                    remaining -= 1;
                }
            }
        }
        for cursor in &mut guard.cursors {
            result.matches.append(&mut cursor.hits);
        }
        Ok(result)
    }

    pub fn reveal(manager: &Mutex<SessionManager>, id: &str, hit: &str) -> Result<(), String> {
        let session = manager.lock().unwrap_or_else(|p| p.into_inner()).get(id)?;
        let key = hit
            .parse()
            .map_err(|_| "Invalid output result.".to_owned())?;
        let emulator = session.emulator.lock().unwrap_or_else(|p| p.into_inner());
        emulator.queue_output_reveal(key, session.input_epoch.load(Ordering::Acquire))?;
        drop(emulator);
        session.bump_screen();
        Ok(())
    }
}

struct Cursor {
    id: String,
    session: Arc<Session>,
    rows: usize,
    done: bool,
    hits: Vec<OutputMatch>,
}

struct ScanGuard {
    cursors: Vec<Cursor>,
}

impl Drop for ScanGuard {
    fn drop(&mut self) {
        for cursor in &self.cursors {
            cursor
                .session
                .emulator
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .stop_output_scan();
        }
    }
}

fn excerpt(id: &str, line: OutputLine) -> OutputMatch {
    let (text, ranges) = excerpt_utf16(&line.text, &line.ranges);
    OutputMatch {
        id: line.key.to_string(),
        session_id: id.to_owned(),
        text,
        ranges,
    }
}

fn excerpt_utf16(text: &str, byte_ranges: &[Range<usize>]) -> (String, Vec<SearchRange>) {
    let ranges = byte_ranges_to_utf16(text, byte_ranges);
    window(text, &ranges)
}

fn byte_ranges_to_utf16(text: &str, byte_ranges: &[Range<usize>]) -> Vec<SearchRange> {
    let mut out = Vec::with_capacity(byte_ranges.len());
    let mut cursor_byte = 0usize;
    let mut cursor_utf16 = 0usize;
    for range in byte_ranges {
        let start_byte = range.start.min(text.len());
        let end_byte = range.end.min(text.len());
        if start_byte < cursor_byte {
            let start = text[..start_byte].encode_utf16().count();
            let end = start + text[start_byte..end_byte].encode_utf16().count();
            out.push(SearchRange {
                start: start as u32,
                end: end as u32,
            });
            continue;
        }
        cursor_utf16 += text[cursor_byte..start_byte].encode_utf16().count();
        let start_u16 = cursor_utf16;
        cursor_utf16 += text[start_byte..end_byte].encode_utf16().count();
        cursor_byte = end_byte;
        out.push(SearchRange {
            start: start_u16 as u32,
            end: cursor_utf16 as u32,
        });
    }
    out
}

fn window(text: &str, ranges: &[SearchRange]) -> (String, Vec<SearchRange>) {
    if utf16_len(text) <= WINDOW_UTF16 {
        return (text.to_owned(), ranges.to_vec());
    }
    let first = ranges.first().map_or(0, |range| range.start as usize);
    let start_byte = byte_at_utf16(text, first.saturating_sub(LEAD_UTF16));
    let start = utf16_len(&text[..start_byte]);
    let mut end_byte = text.len();
    let mut width = 0;
    for (offset, ch) in text[start_byte..].char_indices() {
        if width + ch.len_utf16() > WINDOW_UTF16 {
            end_byte = start_byte + offset;
            break;
        }
        width += ch.len_utf16();
    }
    let prefix = if start_byte > 0 { "…" } else { "" };
    let suffix = if end_byte < text.len() { "…" } else { "" };
    let lead = utf16_len(prefix);
    let content_end = lead + utf16_len(&text[start_byte..end_byte]);
    let mut shifted = Vec::with_capacity(ranges.len());
    for range in ranges {
        let from = (range.start as usize).saturating_sub(start) + lead;
        let to = (range.end as usize).saturating_sub(start) + lead;
        if to <= lead || from >= content_end {
            continue;
        }
        shifted.push(SearchRange {
            start: from.clamp(lead, content_end) as u32,
            end: to.clamp(lead, content_end) as u32,
        });
    }
    (
        format!("{prefix}{}{suffix}", &text[start_byte..end_byte]),
        shifted,
    )
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn byte_at_utf16(text: &str, offset: usize) -> usize {
    let mut seen = 0;
    for (byte, ch) in text.char_indices() {
        if seen + ch.len_utf16() > offset {
            return byte;
        }
        seen += ch.len_utf16();
    }
    text.len()
}
