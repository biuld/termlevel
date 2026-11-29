/// Matching options for one search.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SearchOptions {
    /// The query is a regular expression instead of a literal string.
    pub regex: bool,
    /// Match case. Otherwise the search ignores it.
    pub case_sensitive: bool,
    /// Matches must start and end at word boundaries.
    pub whole_word: bool,
    /// Include dot files and dot directories. `.git` stays excluded.
    pub include_hidden: bool,
    /// Include files and directories `.gitignore` and `.ignore` exclude.
    pub include_ignored: bool,
    /// Optional gitignore-style include glob patterns (e.g. `*.rs`, `src/**`).
    pub include_globs: Vec<String>,
    /// Optional gitignore-style exclude glob patterns (e.g. `*.lock`, `dist/**`).
    pub exclude_globs: Vec<String>,
    /// Maximum matching lines to return (`0` uses daemon default).
    pub max_matches: u32,
    /// Maximum matched files to return (`0` uses daemon default).
    pub max_files: u32,
    /// Maximum wall-clock scan budget in milliseconds (`0` uses daemon default).
    pub timeout_ms: u32,
}

/// One match inside a result line, in UTF-16 units of `text`.
#[derive(Clone, Debug, PartialEq)]
pub struct SearchRange {
    pub start: u32,
    pub end: u32,
}

/// One matching line.
#[derive(Clone, Debug, PartialEq)]
pub struct SearchMatch {
    /// Path relative to the group directory.
    pub path: String,
    /// 1-based line number.
    pub line: u32,
    /// 1-based UTF-16 column of the first match on the line.
    pub column: u32,
    /// The line, trimmed of its terminator and windowed when very long.
    pub text: String,
    /// Every match on `text`, in order.
    pub ranges: Vec<SearchRange>,
}

/// One query's bounded result.
#[derive(Clone, Debug, PartialEq)]
pub struct SearchResults {
    pub matches: Vec<SearchMatch>,
    /// Files with at least one match.
    pub files: u32,
    /// More matches, files or scanned files existed than this result keeps.
    pub truncated: bool,
    /// The scan stopped at its time limit.
    pub timed_out: bool,
}

/// One streamed chunk from `Search::query_stream`.
#[derive(Clone, Debug, PartialEq)]
pub struct SearchStreamChunk {
    pub matches: Vec<SearchMatch>,
    pub done: bool,
    pub files: u32,
    pub truncated: bool,
    pub timed_out: bool,
}

/// Options for fuzzy file path search.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PathSearchOptions {
    pub include_hidden: bool,
    pub include_ignored: bool,
    pub limit: u32,
    /// When true, matching directories are returned alongside files.
    pub include_dirs: bool,
    /// Optional root-relative directory prefixes ordered by locality priority
    /// (e.g. active terminal subdir, selected Git repo) for gentle tie-break boosting.
    pub prefer_prefixes: Vec<String>,
}

/// One fuzzy-matched file or directory path.
#[derive(Clone, Debug, PartialEq)]
pub struct PathMatch {
    /// Path relative to the group directory.
    pub path: String,
    /// Higher score ranks earlier.
    pub score: u32,
    /// Highlight ranges in UTF-16 units of `path`.
    pub ranges: Vec<SearchRange>,
    /// True when this hit represents a directory rather than a regular file.
    pub is_dir: bool,
}

/// Bounded fuzzy path search result.
#[derive(Clone, Debug, PartialEq)]
pub struct PathSearchResults {
    pub matches: Vec<PathMatch>,
    pub scanned: u32,
    pub truncated: bool,
    pub timed_out: bool,
}

/// One incremental ranked snapshot from `Search::query_paths_stream`.
#[derive(Clone, Debug, PartialEq)]
pub struct PathSearchStreamChunk {
    pub matches: Vec<PathMatch>,
    pub scanned: u32,
    pub done: bool,
    pub truncated: bool,
    pub timed_out: bool,
}
