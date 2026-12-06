//! NSH `Search` module forwarding group file text and path search to `termleveld` via gRPC,
//! alongside `output::OutputSearch` for daemon-backed terminal output search.

pub(crate) mod output;
pub(crate) mod types;

use crate::core_client::workspace::search as rpc;
use nsh_core::prelude::*;

pub use types::{
    FileSymbolSpan, PathSearchOptions, PathSearchResults, PathSearchStreamChunk, SearchOptions,
    SearchResults, SearchStreamChunk, SymbolSearchOptions, SymbolSearchStreamChunk,
};

/// Workspace text and path search backed by `termleveld`.
#[module]
pub struct Search;

#[module]
impl Search {
    /// Search file contents under `root`. Results use paths relative to the
    /// group directory, 1-based lines, and UTF-16 columns.
    pub async fn query(
        root: String,
        query: String,
        options: SearchOptions,
        host_id: Option<String>,
    ) -> Result<SearchResults, String> {
        rpc::query(root, query, options, host_id).await
    }

    /// Start a streaming content search under `root` and return its stream handle ID.
    pub fn start_stream(
        root: String,
        query: String,
        options: SearchOptions,
        host_id: Option<String>,
    ) -> u32 {
        rpc::start_stream(root, query, options, host_id)
    }

    /// Await the next batched chunk from an active content search stream.
    pub async fn next_stream_chunk(id: u32) -> Result<SearchStreamChunk, String> {
        rpc::next_stream_chunk(id).await
    }

    /// Cancel an active content search stream and drop its gRPC stream promptly.
    pub fn cancel_stream(id: u32) {
        rpc::cancel_stream(id);
    }

    /// Fuzzy-search file and directory paths under `root` respecting `.gitignore` rules.
    pub async fn query_paths(
        root: String,
        query: String,
        options: PathSearchOptions,
        host_id: Option<String>,
    ) -> Result<PathSearchResults, String> {
        rpc::query_paths(root, query, options, host_id).await
    }

    /// Start a cancelable path search under `root` and return its request handle ID.
    pub fn start_path_query(
        root: String,
        query: String,
        options: PathSearchOptions,
        host_id: Option<String>,
    ) -> u32 {
        rpc::start_path_query(root, query, options, host_id)
    }

    /// Await a cancelable path search started by `start_path_query`.
    pub async fn await_path_query(id: u32) -> Result<PathSearchResults, String> {
        rpc::await_path_query(id).await
    }

    /// Cancel an in-flight path search and drop its gRPC future promptly.
    pub fn cancel_path_query(id: u32) {
        rpc::cancel_path_query(id);
    }

    /// Start a streaming fuzzy path search under `root` and return its stream handle ID.
    pub fn start_path_stream(
        root: String,
        query: String,
        options: PathSearchOptions,
        host_id: Option<String>,
    ) -> u32 {
        rpc::start_path_stream(root, query, options, host_id)
    }

    /// Await the next ranked snapshot chunk from an active path search stream.
    pub async fn next_path_stream_chunk(id: u32) -> Result<PathSearchStreamChunk, String> {
        rpc::next_path_stream_chunk(id).await
    }

    /// Cancel an active path search stream and drop its gRPC stream promptly.
    pub fn cancel_path_stream(id: u32) {
        rpc::cancel_path_stream(id);
    }

    /// Start a streaming fuzzy workspace symbol search under `root`.
    pub fn start_symbol_stream(
        root: String,
        query: String,
        options: SymbolSearchOptions,
        host_id: Option<String>,
    ) -> u32 {
        rpc::start_symbol_stream(root, query, options, host_id)
    }

    /// Await the next ranked snapshot chunk from an active symbol search stream.
    pub async fn next_symbol_stream_chunk(id: u32) -> Result<SymbolSearchStreamChunk, String> {
        rpc::next_symbol_stream_chunk(id).await
    }

    /// Cancel an active symbol search stream and drop its gRPC stream promptly.
    pub fn cancel_symbol_stream(id: u32) {
        rpc::cancel_symbol_stream(id);
    }

    /// Extract tree-sitter symbol definitions and line ranges for one file under `root`.
    pub async fn file_symbols(
        root: String,
        path: String,
        host_id: Option<String>,
    ) -> Result<Vec<FileSymbolSpan>, String> {
        rpc::file_symbols(root, path, host_id).await
    }
}
