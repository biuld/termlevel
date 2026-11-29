//! Bounded parallel walking content search with throttled streaming chunks.

use std::{
    ffi::OsStr,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

use grep_searcher::{BinaryDetection, Searcher, SearcherBuilder, Sink, SinkMatch};
use ignore::{WalkBuilder, WalkState, overrides::OverrideBuilder};

use super::matcher;
use super::types::{SearchMatch, SearchOptions, SearchResults, SearchStreamChunk};

/// The Files view cannot open a larger file, so a result in one could not open.
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const DEFAULT_MAX_MATCHES: usize = 200;
const HARD_MAX_MATCHES: usize = 5_000;
const DEFAULT_MAX_FILES: u32 = 100;
const HARD_MAX_FILES: u32 = 1_000;
/// Filesystem entries one query visits before it stops (safety valve).
const MAX_SCANNED_FILES: usize = 200_000;
const MAX_QUERY_CHARS: usize = 1024;
const DEFAULT_TIMEOUT_MS: u64 = 15_000;
const MIN_TIMEOUT_MS: u64 = 200;
const HARD_MAX_TIMEOUT_MS: u64 = 60_000;
const MAX_WALK_THREADS: usize = 4;
const STREAM_BATCH_MATCHES: usize = 24;
const STREAM_FLUSH_INTERVAL: Duration = Duration::from_millis(50);

#[cfg(test)]
pub(crate) fn search(
    root: &str,
    query: &str,
    options: SearchOptions,
) -> Result<SearchResults, String> {
    search_with_cancel(root, query, options, Arc::new(AtomicBool::new(false)))
}

pub(crate) fn search_with_cancel(
    root: &str,
    query: &str,
    options: SearchOptions,
    cancel: Arc<AtomicBool>,
) -> Result<SearchResults, String> {
    let mut all_matches = Vec::new();
    let final_chunk = search_streaming(root, query, options, cancel, |mut batch| {
        all_matches.append(&mut batch);
        true
    })?;
    all_matches.sort_by(|a, b| {
        a.path
            .cmp(&b.path)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
    });
    Ok(SearchResults {
        matches: all_matches,
        files: final_chunk.files,
        truncated: final_chunk.truncated,
        timed_out: final_chunk.timed_out,
    })
}

pub(crate) fn search_streaming(
    root: &str,
    query: &str,
    options: SearchOptions,
    cancel: Arc<AtomicBool>,
    mut emit: impl FnMut(Vec<SearchMatch>) -> bool,
) -> Result<SearchStreamChunk, String> {
    if query.trim().is_empty() {
        return Ok(done_chunk(0, false, false));
    }
    if query.chars().count() > MAX_QUERY_CHARS {
        return Err("The search text is too long.".into());
    }
    if cancel.load(Ordering::Acquire) {
        return Ok(done_chunk(0, false, false));
    }
    let root = root_path(root)?;
    let matcher = Arc::new(matcher::build(query, &options)?);
    let max_matches = if options.max_matches == 0 {
        DEFAULT_MAX_MATCHES
    } else {
        (options.max_matches as usize).clamp(1, HARD_MAX_MATCHES)
    };
    let max_files = if options.max_files == 0 {
        DEFAULT_MAX_FILES
    } else {
        options.max_files.clamp(1, HARD_MAX_FILES)
    };
    let timeout = if options.timeout_ms == 0 {
        Duration::from_millis(DEFAULT_TIMEOUT_MS)
    } else {
        Duration::from_millis(
            (options.timeout_ms as u64).clamp(MIN_TIMEOUT_MS, HARD_MAX_TIMEOUT_MS),
        )
    };
    let deadline = Instant::now() + timeout;

    let threads = std::thread::available_parallelism()
        .map_or(2, |n| n.get())
        .clamp(1, MAX_WALK_THREADS);
    let mut walker = WalkBuilder::new(&root);
    walker
        .threads(threads)
        .max_filesize(Some(MAX_FILE_BYTES))
        .follow_links(false)
        .hidden(!options.include_hidden);
    if options.include_ignored {
        walker
            .ignore(false)
            .git_ignore(false)
            .git_global(false)
            .git_exclude(false);
    } else {
        walker.require_git(false);
    }
    if options.include_hidden {
        walker.filter_entry(|entry| entry.file_name() != OsStr::new(".git"));
    }
    if !options.include_globs.is_empty() || !options.exclude_globs.is_empty() {
        let mut overrides = OverrideBuilder::new(&root);
        for glob in &options.include_globs {
            let trimmed = glob.trim();
            if trimmed.is_empty() {
                continue;
            }
            if trimmed.starts_with('!') {
                return Err("Include globs must not start with '!'.".into());
            }
            overrides
                .add(trimmed)
                .map_err(|e| format!("Invalid include glob `{trimmed}`: {e}"))?;
        }
        for glob in &options.exclude_globs {
            let trimmed = glob.trim().trim_start_matches('!');
            if trimmed.is_empty() {
                continue;
            }
            overrides
                .add(&format!("!{trimmed}"))
                .map_err(|e| format!("Invalid exclude glob `{trimmed}`: {e}"))?;
        }
        let built = overrides
            .build()
            .map_err(|e| format!("Invalid search glob overrides: {e}"))?;
        walker.overrides(built);
    }

    let stop = Arc::new(AtomicBool::new(false));
    let truncated = Arc::new(AtomicBool::new(false));
    let timed_out = Arc::new(AtomicBool::new(false));
    let scanned = Arc::new(AtomicUsize::new(0));
    let (tx, rx) = mpsc::channel::<Vec<SearchMatch>>();

    let mut files = 0u32;
    let mut emitted_matches = 0usize;

    std::thread::scope(|scope| {
        let walk_root = Arc::new(root);
        let walk_cancel = Arc::clone(&cancel);
        let walk_stop = Arc::clone(&stop);
        let walk_truncated = Arc::clone(&truncated);
        let walk_timed_out = Arc::clone(&timed_out);
        let walk_scanned = Arc::clone(&scanned);
        let walk_matcher = Arc::clone(&matcher);

        scope.spawn(move || {
            walker.build_parallel().run(|| {
                let root = Arc::clone(&walk_root);
                let cancel = Arc::clone(&walk_cancel);
                let stop = Arc::clone(&walk_stop);
                let truncated = Arc::clone(&walk_truncated);
                let timed_out = Arc::clone(&walk_timed_out);
                let scanned = Arc::clone(&walk_scanned);
                let matcher = Arc::clone(&walk_matcher);
                let tx = tx.clone();
                let mut searcher = SearcherBuilder::new()
                    .line_number(true)
                    .multi_line(false)
                    .binary_detection(BinaryDetection::quit(b'\0'))
                    .bom_sniffing(false)
                    .max_matches(Some(max_matches as u64))
                    .build();

                Box::new(move |entry| {
                    if cancel.load(Ordering::Acquire) || stop.load(Ordering::Acquire) {
                        return WalkState::Quit;
                    }
                    if Instant::now() >= deadline {
                        timed_out.store(true, Ordering::Release);
                        truncated.store(true, Ordering::Release);
                        stop.store(true, Ordering::Release);
                        return WalkState::Quit;
                    }
                    let Ok(entry) = entry else {
                        return WalkState::Continue;
                    };
                    if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                        return WalkState::Continue;
                    }
                    if scanned.fetch_add(1, Ordering::Relaxed) >= MAX_SCANNED_FILES {
                        truncated.store(true, Ordering::Release);
                        stop.store(true, Ordering::Release);
                        return WalkState::Quit;
                    }
                    let path = entry.path();
                    let Some(relative) = path
                        .strip_prefix(root.as_path())
                        .ok()
                        .and_then(Path::to_str)
                    else {
                        return WalkState::Continue;
                    };
                    let mut collector = FileCollector {
                        matcher: &matcher,
                        cancel: &cancel,
                        stop: &stop,
                        deadline,
                        path: relative.replace('\\', "/"),
                        file: Vec::new(),
                        max_matches,
                        binary: false,
                        timed_out: false,
                    };
                    if searcher
                        .search_path(matcher.as_ref(), path, &mut collector)
                        .is_err()
                    {
                        return WalkState::Continue;
                    }
                    if collector.timed_out {
                        timed_out.store(true, Ordering::Release);
                        truncated.store(true, Ordering::Release);
                        stop.store(true, Ordering::Release);
                        return WalkState::Quit;
                    }
                    if collector.binary || collector.file.is_empty() {
                        return WalkState::Continue;
                    }
                    if tx.send(collector.file).is_err() {
                        stop.store(true, Ordering::Release);
                        return WalkState::Quit;
                    }
                    WalkState::Continue
                })
            });
            drop(tx);
        });

        let mut pending: Vec<SearchMatch> = Vec::new();
        let mut sent_first = false;
        let mut last_flush = Instant::now();

        loop {
            if cancel.load(Ordering::Acquire) {
                stop.store(true, Ordering::Release);
                break;
            }
            let now = Instant::now();
            if now >= deadline {
                timed_out.store(true, Ordering::Release);
                truncated.store(true, Ordering::Release);
                stop.store(true, Ordering::Release);
                break;
            }
            let wait = if pending.is_empty() {
                deadline
                    .saturating_duration_since(now)
                    .min(STREAM_FLUSH_INTERVAL)
            } else {
                let until_flush =
                    STREAM_FLUSH_INTERVAL.saturating_sub(now.saturating_duration_since(last_flush));
                deadline.saturating_duration_since(now).min(until_flush)
            };

            match rx.recv_timeout(wait) {
                Ok(mut file_hits) => {
                    if files >= max_files || emitted_matches + pending.len() >= max_matches {
                        truncated.store(true, Ordering::Release);
                        stop.store(true, Ordering::Release);
                        break;
                    }
                    let remaining = max_matches.saturating_sub(emitted_matches + pending.len());
                    if file_hits.len() > remaining {
                        file_hits.truncate(remaining);
                        truncated.store(true, Ordering::Release);
                    }
                    if !file_hits.is_empty() {
                        files += 1;
                        pending.append(&mut file_hits);
                    }
                    let reached_cap =
                        files >= max_files || emitted_matches + pending.len() >= max_matches;
                    if reached_cap {
                        truncated.store(true, Ordering::Release);
                        stop.store(true, Ordering::Release);
                    }
                    let should_flush = reached_cap
                        || !sent_first
                        || pending.len() >= STREAM_BATCH_MATCHES
                        || Instant::now().duration_since(last_flush) >= STREAM_FLUSH_INTERVAL;
                    if should_flush && !pending.is_empty() {
                        let batch = std::mem::take(&mut pending);
                        emitted_matches += batch.len();
                        sent_first = true;
                        last_flush = Instant::now();
                        if !emit(batch) {
                            stop.store(true, Ordering::Release);
                            break;
                        }
                    }
                    if reached_cap {
                        break;
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if !pending.is_empty() {
                        let batch = std::mem::take(&mut pending);
                        emitted_matches += batch.len();
                        sent_first = true;
                        last_flush = Instant::now();
                        if !emit(batch) {
                            stop.store(true, Ordering::Release);
                            break;
                        }
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    if !pending.is_empty() {
                        let batch = std::mem::take(&mut pending);
                        emitted_matches += batch.len();
                        let _ = emit(batch);
                    }
                    break;
                }
            }
        }
        drop(rx);
    });

    let _ = emitted_matches;
    Ok(done_chunk(
        files,
        truncated.load(Ordering::Acquire),
        timed_out.load(Ordering::Acquire),
    ))
}

fn done_chunk(files: u32, truncated: bool, timed_out: bool) -> SearchStreamChunk {
    SearchStreamChunk {
        matches: Vec::new(),
        done: true,
        files,
        truncated,
        timed_out,
    }
}

fn root_path(root: &str) -> Result<PathBuf, String> {
    crate::paths::canonical_dir(
        root,
        |_, _| "The group folder is unavailable.".to_owned(),
        |_| "The group folder is unavailable.".to_owned(),
    )
}

struct FileCollector<'m> {
    matcher: &'m grep_regex::RegexMatcher,
    cancel: &'m AtomicBool,
    stop: &'m AtomicBool,
    deadline: Instant,
    path: String,
    file: Vec<SearchMatch>,
    max_matches: usize,
    binary: bool,
    timed_out: bool,
}

impl FileCollector<'_> {
    fn expired(&mut self) -> bool {
        if self.cancel.load(Ordering::Acquire) || self.stop.load(Ordering::Acquire) {
            return true;
        }
        if Instant::now() >= self.deadline {
            self.timed_out = true;
            return true;
        }
        false
    }
}

impl Sink for FileCollector<'_> {
    type Error = std::io::Error;

    fn matched(
        &mut self,
        _searcher: &Searcher,
        found: &SinkMatch<'_>,
    ) -> Result<bool, Self::Error> {
        if self.expired() {
            return Ok(false);
        }
        let line = matcher::line(
            self.matcher,
            found.bytes(),
            found.line_number().unwrap_or(0),
        )
        .map_err(std::io::Error::other)?;
        let Some(line) = line else {
            return Ok(true);
        };
        self.file.push(SearchMatch {
            path: self.path.clone(),
            line: line.line,
            column: line.column,
            text: line.text,
            ranges: line.ranges,
        });
        if self.file.len() >= self.max_matches {
            return Ok(false);
        }
        Ok(true)
    }

    fn binary_data(&mut self, _searcher: &Searcher, _offset: u64) -> Result<bool, Self::Error> {
        self.binary = true;
        Ok(false)
    }
}
