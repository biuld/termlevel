//! Workspace queries are owned independently of mounted terminal surfaces.
use super::{matcher, types::SearchRange};
use crate::{
    sessions::{Session, manager},
    terminal::output::{OutputLine, OutputScan},
};
use nsh_core::prelude::*;
use regex::RegexBuilder;
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

const PER_SESSION_ROWS: usize = 8_192;
const WORKSPACE_ROWS: usize = 32_768;
const PER_SESSION_HITS: usize = 20;
const WORKSPACE_HITS: usize = 80;
const SESSIONS: usize = 128;
const TURN_ROWS: usize = 24;
const TIME: Duration = Duration::from_secs(1);

static GENERATION: AtomicU64 = AtomicU64::new(0);
static KEY: AtomicU64 = AtomicU64::new(1);
static SCAN: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct OutputMatch {
    pub id: String,
    pub session_id: String,
    pub text: String,
    pub ranges: Vec<SearchRange>,
}

#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct OutputResults {
    pub matches: Vec<OutputMatch>,
    pub partial: bool,
}

/// Search the retained text in existing workspace sessions.
#[module]
pub struct OutputSearch;

#[module]
impl OutputSearch {
    /// Scan terminal buffers off the engine thread.
    pub async fn query(ids: Vec<String>, query: String) -> Result<OutputResults, String> {
        let run = GENERATION.fetch_add(1, Ordering::Relaxed) + 1;
        if query.trim().is_empty() {
            return Ok(OutputResults::default());
        }
        if query.chars().count() > 1_024 {
            return Err("Search text is limited to 1,024 characters.".into());
        }
        blocking(move || scan(ids, &query, run))
            .await
            .map_err(|_| "The terminal output scan failed.".to_owned())?
    }

    /// Supersede the current workspace output scan.
    pub fn cancel() {
        GENERATION.fetch_add(1, Ordering::Relaxed);
    }

    /// Validate an opaque hit and ask its surface to reveal it on the next capture.
    pub fn reveal(id: String, hit: String) -> Result<(), String> {
        let session = manager().lock().unwrap().get(&id)?;
        let key = hit
            .parse()
            .map_err(|_| "Invalid output result.".to_owned())?;
        let emulator = session.emulator.lock().unwrap();
        emulator.queue_output_reveal(key, session.input_epoch.load(Ordering::Acquire))?;
        session.revision.fetch_add(1, Ordering::Release);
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

/// Ensures `stop_output_scan` runs for every started session even on early return or panic.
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

fn scan(ids: Vec<String>, query: &str, run: u64) -> Result<OutputResults, String> {
    let _slot = SCAN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut result = OutputResults::default();
    let regex = RegexBuilder::new(&regex::escape(query))
        .case_insensitive(true)
        .build()
        .map_err(|e| e.to_string())?;
    if GENERATION.load(Ordering::Relaxed) != run {
        return Ok(result);
    }
    let deadline = Instant::now() + TIME;
    let cursors = {
        let manager = manager().lock().unwrap();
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
        cursor.session.emulator.lock().unwrap().start_output_scan();
    }
    let mut guard = ScanGuard { cursors };
    'rounds: while remaining > 0 {
        for cursor in guard.cursors.iter_mut().filter(|cursor| !cursor.done) {
            let turn_start = cursor.rows;
            // Acquire the emulator lock once per turn (up to TURN_ROWS) instead of per row.
            let emulator = cursor.session.emulator.lock().unwrap();
            while cursor.rows - turn_start < TURN_ROWS {
                if GENERATION.load(Ordering::Relaxed) != run {
                    break 'rounds;
                }
                if rows >= WORKSPACE_ROWS || hits >= WORKSPACE_HITS || Instant::now() >= deadline {
                    result.partial = true;
                    break 'rounds;
                }
                if cursor.rows >= PER_SESSION_ROWS || cursor.hits.len() >= PER_SESSION_HITS {
                    result.partial = true;
                    cursor.done = true;
                    break;
                }
                let key = KEY.fetch_add(1, Ordering::Relaxed);
                match emulator.scan_output_line(&regex, key) {
                    OutputScan::Done => {
                        cursor.done = true;
                        break;
                    }
                    OutputScan::Unavailable => {
                        result.partial = true;
                        cursor.done = true;
                        break;
                    }
                    OutputScan::Line {
                        rows: count,
                        cut,
                        hit,
                    } => {
                        cursor.rows += count;
                        rows += count;
                        result.partial |= cut;
                        if let Some(hit) = hit {
                            cursor.hits.push(excerpt(&cursor.id, hit));
                            hits += 1;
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

fn excerpt(id: &str, line: OutputLine) -> OutputMatch {
    let (text, ranges, _) = matcher::excerpt_utf16(&line.text, &line.ranges);
    OutputMatch {
        id: line.key.to_string(),
        session_id: id.to_owned(),
        text,
        ranges,
    }
}
