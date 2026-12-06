use nsh_core::prelude::*;

/// Matching options for one search.
#[derive(Clone, Debug, PartialEq, JsObject)]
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
    /// Optional gitignore-style include glob patterns.
    pub include_globs: Option<Vec<String>>,
    /// Optional gitignore-style exclude glob patterns.
    pub exclude_globs: Option<Vec<String>>,
    /// Optional match count cap (`None` or `0` uses daemon default).
    pub max_matches: Option<u32>,
    /// Optional matched file cap (`None` or `0` uses daemon default).
    pub max_files: Option<u32>,
    /// Optional scan timeout in ms (`None` or `0` uses daemon default).
    pub timeout_ms: Option<u32>,
}

/// One match inside a result line, in UTF-16 units of `text`.
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct SearchRange {
    pub start: u32,
    pub end: u32,
}

/// One matching line.
#[derive(Clone, Debug, PartialEq, JsObject)]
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
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct SearchResults {
    pub matches: Vec<SearchMatch>,
    /// Files with at least one match.
    pub files: u32,
    /// More matches, files or scanned files existed than this result keeps.
    pub truncated: bool,
    /// The scan stopped at its time limit.
    pub timed_out: bool,
}

/// One streamed chunk from `Search.nextStreamChunk`.
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct SearchStreamChunk {
    pub matches: Vec<SearchMatch>,
    pub done: bool,
    pub files: u32,
    pub truncated: bool,
    pub timed_out: bool,
}

/// Options for fuzzy file and directory path search.
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PathSearchOptions {
    pub include_hidden: bool,
    pub include_ignored: bool,
    pub limit: Option<u32>,
    pub include_dirs: Option<bool>,
    pub prefer_prefixes: Option<Vec<String>>,
}

/// One fuzzy-matched file or directory path.
#[derive(Clone, Debug, PartialEq, JsObject)]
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
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PathSearchResults {
    pub matches: Vec<PathMatch>,
    pub scanned: u32,
    pub truncated: bool,
    pub timed_out: bool,
}

/// One incremental ranked snapshot from `Search.nextPathStreamChunk`.
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct PathSearchStreamChunk {
    pub matches: Vec<PathMatch>,
    pub scanned: u32,
    pub done: bool,
    pub truncated: bool,
    pub timed_out: bool,
}

/// Options for workspace-wide fuzzy symbol search.
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct SymbolSearchOptions {
    pub include_hidden: bool,
    pub include_ignored: bool,
    pub limit: Option<u32>,
    pub prefer_prefixes: Option<Vec<String>>,
}

/// One fuzzy-matched workspace symbol definition.
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct SymbolMatch {
    pub name: String,
    pub kind: String,
    pub path: String,
    pub line: u32,
    pub column: u32,
    pub end_column: u32,
    pub container: String,
    pub score: u32,
    pub ranges: Vec<SearchRange>,
}

/// One incremental ranked snapshot from `Search.nextSymbolStreamChunk`.
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct SymbolSearchStreamChunk {
    pub matches: Vec<SymbolMatch>,
    pub scanned: u32,
    pub done: bool,
    pub truncated: bool,
    pub timed_out: bool,
}

/// One tree-sitter symbol definition and its enclosing line range inside a file.
#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct FileSymbolSpan {
    pub name: String,
    pub kind: String,
    pub line: u32,
    pub def_start_line: u32,
    pub def_end_line: u32,
    pub container: String,
}
