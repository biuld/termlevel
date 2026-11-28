//! The bounded walking search: ignore rules, one file at a time, early stop.

use std::{
    ffi::OsStr,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};

use grep_searcher::{BinaryDetection, Searcher, SearcherBuilder, Sink, SinkMatch};
use ignore::WalkBuilder;

use super::matcher;
use super::types::{SearchMatch, SearchOptions, SearchResults};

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

/// The newest query's token. Older walks stop at their next check.
static GENERATION: AtomicU64 = AtomicU64::new(0);

pub(super) fn next_generation() -> u64 {
    GENERATION.fetch_add(1, Ordering::SeqCst) + 1
}

#[cfg(test)]
pub(crate) fn search(
    root: &str,
    query: &str,
    options: SearchOptions,
) -> Result<SearchResults, String> {
    search_with_token(root, query, options, next_generation())
}

pub(crate) fn search_with_token(
    root: &str,
    query: &str,
    options: SearchOptions,
    token: u64,
) -> Result<SearchResults, String> {
    if query.trim().is_empty() {
        return Ok(empty());
    }
    if query.chars().count() > MAX_QUERY_CHARS {
        return Err("The search text is too long.".into());
    }
    if GENERATION.load(Ordering::Relaxed) != token {
        return Ok(empty());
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
        token,
        deadline: Instant::now() + TIMEOUT,
        path: String::new(),
        matches: Vec::new(),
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
        collector.matches.append(&mut collector.file);
        if collector.matches.len() >= MAX_MATCHES || collector.files >= MAX_FILES {
            collector.truncated = true;
            break;
        }
    }
    collector.matches.sort_by(|a, b| {
        a.path
            .cmp(&b.path)
            .then(a.line.cmp(&b.line))
            .then(a.column.cmp(&b.column))
    });
    Ok(SearchResults {
        matches: collector.matches,
        files: collector.files,
        truncated: collector.truncated,
        timed_out: collector.timed_out,
    })
}

fn empty() -> SearchResults {
    SearchResults {
        matches: Vec::new(),
        files: 0,
        truncated: false,
        timed_out: false,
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
    token: u64,
    deadline: Instant,
    path: String,
    matches: Vec<SearchMatch>,
    file: Vec<SearchMatch>,
    files: u32,
    binary: bool,
    truncated: bool,
    timed_out: bool,
}

impl Collector<'_> {
    /// True when a newer query replaced this one or its time is up.
    fn expired(&mut self) -> bool {
        if GENERATION.load(Ordering::Relaxed) != self.token {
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
        if self.matches.len() + self.file.len() >= MAX_MATCHES {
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
