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
