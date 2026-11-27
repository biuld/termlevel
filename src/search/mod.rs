//! Group-scoped text search over the Files tree.
//!
//! The walk, ignore rules and line scanning come from ripgrep's libraries.
//! Paths are relative to the canonical group root; the Files view re-checks
//! containment when it reads them.

mod matcher;
pub(crate) mod output;
pub(crate) mod types;
mod walk;

#[cfg(test)]
mod tests;

use crate::admission::Pool;
use nsh_core::prelude::*;

pub use types::{SearchOptions, SearchResults};

const SLOTS: usize = 2;
static POOL: Pool = Pool::new(SLOTS);

async fn off_thread<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let permit = POOL.acquire().await;
    match blocking(move || {
        let _permit = permit;
        work()
    })
    .await
    {
        Ok(result) => result,
        Err(_) => Err("The search task failed.".into()),
    }
}

/// Workspace text search.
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
    ) -> Result<SearchResults, String> {
        // Supersede any in-flight or queued search immediately before awaiting admission.
        let token = walk::next_generation();
        off_thread(move || walk::search_with_token(&root, &query, options, token)).await
    }
}
