//! Group-scoped text search over the Files tree.
//!
//! The walk, ignore rules and line scanning come from ripgrep's libraries.
//! Paths are relative to the canonical group root; the Files view re-checks
//! containment when it reads them.

mod matcher;
pub(crate) mod output;
mod types;
mod walk;

#[cfg(test)]
mod tests;

use std::sync::{Condvar, Mutex};

use nsh_core::prelude::*;

pub use types::{SearchOptions, SearchResults};

const SLOTS: usize = 2;
static ADMISSION: Mutex<usize> = Mutex::new(0);
static WAKE: Condvar = Condvar::new();

struct Permit;
fn admit() -> Permit {
    let mut active = ADMISSION.lock().unwrap();
    while *active >= SLOTS {
        active = WAKE.wait(active).unwrap();
    }
    *active += 1;
    Permit
}
impl Drop for Permit {
    fn drop(&mut self) {
        *ADMISSION.lock().unwrap() -= 1;
        WAKE.notify_one();
    }
}

async fn off_thread<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    match blocking(move || {
        let _permit = admit();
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
        off_thread(move || walk::search(&root, &query, options)).await
    }
}
