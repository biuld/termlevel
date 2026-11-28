//! NSH `Search` module forwarding group file text search to `termleveld` via gRPC,
//! alongside `output::OutputSearch` for daemon-backed terminal output search.

pub(crate) mod output;
pub(crate) mod types;

use crate::core_client::workspace::search as rpc;
use nsh_core::prelude::*;

pub use types::{SearchOptions, SearchResults};

/// Workspace text search backed by `termleveld`.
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
}
