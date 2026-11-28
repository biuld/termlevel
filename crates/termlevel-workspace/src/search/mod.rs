//! Group-scoped text search over the Files tree.
//!
//! The walk, ignore rules and line scanning come from ripgrep's libraries.
//! Paths are relative to the canonical group root; the Files view re-checks
//! containment when it reads them.

mod matcher;
pub mod types;
mod walk;

#[cfg(test)]
mod tests;

use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use crate::admission::Pool;

pub use types::{SearchMatch, SearchOptions, SearchRange, SearchResults};

const SLOTS: usize = 2;
static POOL: Pool = Pool::new(SLOTS);

struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

async fn off_thread<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let permit = POOL.acquire().await;
    match crate::runtime::spawn_blocking(move || {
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
pub struct Search;

impl Search {
    /// Search file contents under `root`. Results use paths relative to the
    /// group directory, 1-based lines, and UTF-16 columns.
    ///
    /// Dropping the returned future cancels the in-flight walk without
    /// interrupting independent concurrent queries.
    pub async fn query(
        root: String,
        query: String,
        options: SearchOptions,
    ) -> Result<SearchResults, String> {
        let cancel = Arc::new(AtomicBool::new(false));
        let _guard = CancelOnDrop(Arc::clone(&cancel));
        off_thread(move || walk::search_with_cancel(&root, &query, options, cancel)).await
    }
}
