//! Domain types for tree-sitter workspace symbol indexing and Search Everywhere
//! symbol streaming.

use crate::search::SearchRange;

/// Normalized symbol kind shared across all supported languages.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SymbolKind {
    Function,
    Method,
    Class,
    Struct,
    Enum,
    Interface,
    Type,
    Module,
    Constant,
    Macro,
}

impl SymbolKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Function => "function",
            Self::Method => "method",
            Self::Class => "class",
            Self::Struct => "struct",
            Self::Enum => "enum",
            Self::Interface => "interface",
            Self::Type => "type",
            Self::Module => "module",
            Self::Constant => "constant",
            Self::Macro => "macro",
        }
    }

    /// Higher specificity wins when two query patterns capture the same name span
    /// (e.g., `Method` beats `Function`, `Struct`/`Enum` beat `Type`/`Class`).
    pub(crate) const fn specificity(self) -> u8 {
        match self {
            Self::Method => 90,
            Self::Struct | Self::Enum | Self::Interface => 85,
            Self::Class => 75,
            Self::Function => 70,
            Self::Macro => 65,
            Self::Module => 60,
            Self::Type => 55,
            Self::Constant => 40,
        }
    }
}

/// One extracted symbol definition inside a single source file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileSymbol {
    pub name: String,
    pub kind: SymbolKind,
    /// 1-based line number of the identifier.
    pub line: u32,
    /// 1-based inclusive start line of the enclosing definition node.
    pub def_start_line: u32,
    /// 1-based inclusive end line of the enclosing definition node.
    pub def_end_line: u32,
    /// 1-based UTF-16 start column of the identifier.
    pub column: u32,
    /// 1-based UTF-16 exclusive end column of the identifier.
    pub end_column: u32,
    /// Enclosing container (e.g., `impl` type, class, trait, interface, module).
    pub container: Option<String>,
}

/// Options for workspace-wide fuzzy symbol search.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SymbolSearchOptions {
    pub include_hidden: bool,
    pub include_ignored: bool,
    pub limit: u32,
    pub prefer_prefixes: Vec<String>,
}

/// One ranked symbol hit returned to Search Everywhere.
#[derive(Clone, Debug, PartialEq)]
pub struct SymbolMatch {
    pub name: String,
    pub kind: String,
    pub path: String,
    pub line: u32,
    pub column: u32,
    pub end_column: u32,
    pub container: String,
    pub score: u32,
    /// Highlight ranges in UTF-16 units of `name`.
    pub ranges: Vec<SearchRange>,
}

/// Incremental ranked Top-K snapshot streamed by `Symbols::query_symbols_stream`.
#[derive(Clone, Debug, PartialEq)]
pub struct SymbolSearchStreamChunk {
    pub matches: Vec<SymbolMatch>,
    pub scanned: u32,
    pub done: bool,
    pub truncated: bool,
    pub timed_out: bool,
}
