//! The bounded walking search: ignore rules, one file at a time, early stop.

use std::{
    ffi::OsStr,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use grep_searcher::{BinaryDetection, Searcher, SearcherBuilder, Sink, SinkMatch};
use ignore::{WalkBuilder, overrides::OverrideBuilder};

use super::matcher;
use super::types::{SearchMatch, SearchOptions, SearchResults, SearchStreamChunk};

/// The Files view cannot open a larger file, so a result in one could not open.
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// Matching lines this result keeps.
const MAX_MATCHES: usize = 200;
/// Files with matches this result keeps.
const MAX_FILES: u32 = 100;
/// Filesystem entries one query visits before it stops.
const MAX_SCANNED_FILES: usize = 50_000;
const MAX_QUERY_CHARS: usize = 1024;
const TIMEOUT: Duration = Duration::from_secs(3);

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
    let matcher = matcher::build(query, &options)?;
    let mut searcher = SearcherBuilder::new()
        .line_number(true)
        .multi_line(false)
        .binary_detection(BinaryDetection::quit(b'\0'))
        .bom_sniffing(false)
        .max_matches(Some(MAX_MATCHES as u64))
        .build();
    let mut collector = Collector {
        matcher: &matcher,
        cancel,
        deadline: Instant::now() + TIMEOUT,
        path: String::new(),
        emitted_matches: 0,
        file: Vec::new(),
        files: 0,
        binary: false,
        truncated: false,
        timed_out: false,
    };
    let mut walker = WalkBuilder::new(&root);
    walker
        .max_filesize(Some(MAX_FILE_BYTES))
        .follow_links(false)
        .hidden(!options.include_hidden);
    if options.include_ignored {
        walker
            .ignore(false)
            .git_ignore(false)
            .git_global(false)
            .git_exclude(false);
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
    let mut scanned = 0usize;
    for entry in walker.build() {
        if collector.expired() {
            break;
        }
        let Ok(entry) = entry else { continue };
        if !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        scanned += 1;
        if scanned > MAX_SCANNED_FILES {
            collector.truncated = true;
            break;
        }
        let path = entry.path();
        let Some(relative) = path.strip_prefix(&root).ok().and_then(Path::to_str) else {
            continue;
        };
        collector.path = relative.replace('\\', "/");
        collector.file.clear();
        collector.binary = false;
        // An unreadable file is skipped; the rest of the group still searches.
        if searcher
            .search_path(&matcher, path, &mut collector)
            .is_err()
        {
            continue;
        }
        if collector.binary || collector.file.is_empty() {
            continue;
        }
        collector.files += 1;
        let batch = std::mem::take(&mut collector.file);
        collector.emitted_matches += batch.len();
        if !emit(batch) {
            break;
        }
        if collector.emitted_matches >= MAX_MATCHES || collector.files >= MAX_FILES {
            collector.truncated = true;
            break;
        }
    }
    Ok(done_chunk(
        collector.files,
        collector.truncated,
        collector.timed_out,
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

struct Collector<'m> {
    matcher: &'m grep_regex::RegexMatcher,
    cancel: Arc<AtomicBool>,
    deadline: Instant,
    path: String,
    emitted_matches: usize,
    file: Vec<SearchMatch>,
    files: u32,
    binary: bool,
    truncated: bool,
    timed_out: bool,
}

impl Collector<'_> {
    /// True when this request was cancelled or its time budget elapsed.
    fn expired(&mut self) -> bool {
        if self.cancel.load(Ordering::Acquire) {
            return true;
        }
        if Instant::now() >= self.deadline {
            self.timed_out = true;
            self.truncated = true;
            return true;
        }
        false
    }
}

impl Sink for Collector<'_> {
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
        if self.emitted_matches + self.file.len() >= MAX_MATCHES {
            self.truncated = true;
            return Ok(false);
        }
        Ok(true)
    }

    fn binary_data(&mut self, _searcher: &Searcher, _offset: u64) -> Result<bool, Self::Error> {
        self.binary = true;
        Ok(false)
    }
}
