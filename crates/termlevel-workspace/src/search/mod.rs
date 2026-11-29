//! Group-scoped text search over the Files tree.
//!
//! The walk, ignore rules and line scanning come from ripgrep's libraries.
//! Paths are relative to the canonical group root; the Files view re-checks
//! containment when it reads them.

mod matcher;
pub(crate) mod paths;
pub mod types;
mod walk;

#[cfg(test)]
mod tests;

use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use tokio::sync::mpsc;

use crate::admission::Pool;

pub use types::{
    PathMatch, PathSearchOptions, PathSearchResults, PathSearchStreamChunk, SearchMatch,
    SearchOptions, SearchRange, SearchResults, SearchStreamChunk,
};

const SLOTS: usize = 2;
static POOL: Pool = Pool::new(SLOTS);
static PATH_POOL: Pool = Pool::new(SLOTS);

pub(crate) fn diagnostics() -> ((u32, u32), (u32, u32), u32) {
    (
        POOL.stats(),
        PATH_POOL.stats(),
        paths::cache_entries() as u32,
    )
}

struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

async fn run_on<T: Send + 'static>(
    pool: &'static Pool,
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let permit = pool.acquire().await;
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

/// Workspace text and path search.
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
        run_on(&POOL, move || {
            walk::search_with_cancel(&root, &query, options, cancel)
        })
        .await
    }

    /// Streams file content matches incrementally as files are scanned.
    /// Dropping the returned receiver cancels the underlying walk promptly.
    pub fn query_stream(
        root: String,
        query: String,
        options: SearchOptions,
    ) -> mpsc::UnboundedReceiver<Result<SearchStreamChunk, String>> {
        let (tx, rx) = mpsc::unbounded_channel();
        let cancel = Arc::new(AtomicBool::new(false));
        let task_cancel = Arc::clone(&cancel);
        crate::runtime::runtime().spawn(async move {
            let permit = tokio::select! {
                biased;
                () = tx.closed() => {
                    task_cancel.store(true, Ordering::Release);
                    return;
                }
                permit = POOL.acquire() => permit,
            };
            if tx.is_closed() {
                task_cancel.store(true, Ordering::Release);
                return;
            }
            let tx_worker = tx.clone();
            let blocking = crate::runtime::spawn_blocking(move || {
                let _permit = permit;
                let tx_chunk = tx_worker.clone();
                let chunk_cancel = Arc::clone(&task_cancel);
                let res = walk::search_streaming(
                    &root,
                    &query,
                    options,
                    Arc::clone(&task_cancel),
                    move |batch| {
                        let chunk = SearchStreamChunk {
                            matches: batch,
                            done: false,
                            files: 0,
                            truncated: false,
                            timed_out: false,
                        };
                        if tx_chunk.send(Ok(chunk)).is_err() {
                            chunk_cancel.store(true, Ordering::Release);
                            return false;
                        }
                        true
                    },
                );
                let _ = tx_worker.send(res);
            });
            tokio::select! {
                biased;
                () = tx.closed() => {
                    cancel.store(true, Ordering::Release);
                }
                _ = blocking => {}
            }
        });
        rx
    }

    /// Fuzzy-search file paths under `root` respecting `.gitignore` rules.
    pub async fn query_paths(
        root: String,
        query: String,
        options: PathSearchOptions,
    ) -> Result<PathSearchResults, String> {
        paths::query_paths_async(&PATH_POOL, root, query, options).await
    }

    /// Streams incremental ranked path snapshots as the shared background scanner
    /// discovers files and directories under `root`.
    pub fn query_paths_stream(
        root: String,
        query: String,
        options: PathSearchOptions,
    ) -> mpsc::UnboundedReceiver<Result<PathSearchStreamChunk, String>> {
        paths::query_paths_stream(&PATH_POOL, root, query, options)
    }
}
