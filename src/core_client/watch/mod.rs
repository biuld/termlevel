//! Unified Tokio-backed Watch subsystem for low-frequency client subscriptions.
//!
//! Organized in three layers:
//! - **Core (`mod.rs` & `bidi.rs`)**: `WatchBuffer` coalescing trait,
//!   `WatchQueue` / `WatchHub` lost-wakeup-free Tokio delivery, and
//!   `BidiResource` / `BidiWatchRegistry` for settable bidirectional gRPC streams.
//! - **Resources**:
//!   - [`daemon`]: multi-host daemon state sync (sessions, groups, hosts, notifications).
//!   - [`fs`]: host-scoped filesystem directory & open-file watches (`WatchDirs` / `WatchFiles`).

mod bidi;
pub(crate) mod daemon;
pub(crate) mod fs;
#[cfg(test)]
mod tests;
pub(crate) mod worktrees;

pub(crate) use bidi::{BidiResource, BidiWatchRegistry};

use std::{
    collections::{BTreeSet, HashMap},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
};
use tokio::sync::Notify;

pub(crate) fn lock<'a, T>(mutex: &'a Mutex<T>) -> std::sync::MutexGuard<'a, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Coalescing strategy for one Watch resource's pending buffer.
pub(crate) trait WatchBuffer: Default + Send + 'static {
    type Batch: Default + Send + 'static;

    fn is_empty(&self) -> bool;
    fn take_batch(&mut self) -> Self::Batch;
    fn clear(&mut self);
}

/// Deduplicated sorted-string coalescing buffer (used by directory and file watches).
#[derive(Default)]
pub(crate) struct SetBuffer(BTreeSet<String>);

impl SetBuffer {
    pub(crate) fn extend<I: IntoIterator<Item = String>>(&mut self, items: I) {
        self.0.extend(items);
    }
}

impl WatchBuffer for SetBuffer {
    type Batch = Vec<String>;

    fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    fn take_batch(&mut self) -> Vec<String> {
        std::mem::take(&mut self.0).into_iter().collect()
    }

    fn clear(&mut self) {
        self.0.clear();
    }
}

/// Single-subscription Tokio push queue with lost-wakeup-free `next()`.
pub(crate) struct WatchQueue<B: WatchBuffer> {
    closed: AtomicBool,
    pending: Mutex<B>,
    notify: Notify,
}

impl<B: WatchBuffer> Default for WatchQueue<B> {
    fn default() -> Self {
        Self {
            closed: AtomicBool::new(false),
            pending: Mutex::new(B::default()),
            notify: Notify::new(),
        }
    }
}

impl<B: WatchBuffer> WatchQueue<B> {
    pub(crate) fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }

    pub(crate) fn update(&self, apply: impl FnOnce(&mut B)) {
        if self.is_closed() {
            return;
        }
        let has_data = {
            let mut pending = lock(&self.pending);
            apply(&mut pending);
            !pending.is_empty()
        };
        if has_data {
            self.notify.notify_waiters();
        }
    }

    pub(crate) fn close(&self) {
        self.closed.store(true, Ordering::Release);
        lock(&self.pending).clear();
        self.notify.notify_waiters();
    }

    /// Awaits the next non-empty coalesced batch without polling.
    /// Returns `B::Batch::default()` once closed.
    pub(crate) async fn next(&self) -> B::Batch {
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            {
                let mut pending = lock(&self.pending);
                if !pending.is_empty() {
                    return pending.take_batch();
                }
            }
            if self.is_closed() {
                return B::Batch::default();
            }
            notified.await;
        }
    }
}

/// Multi-subscriber broadcast hub backed by per-subscriber `WatchQueue<B>`.
pub(crate) struct WatchHub<B: WatchBuffer> {
    next_id: AtomicU32,
    slots: Mutex<HashMap<u32, Arc<WatchQueue<B>>>>,
}

impl<B: WatchBuffer> Default for WatchHub<B> {
    fn default() -> Self {
        Self {
            next_id: AtomicU32::new(1),
            slots: Mutex::new(HashMap::new()),
        }
    }
}

impl<B: WatchBuffer> WatchHub<B> {
    pub(crate) fn open(&self) -> u32 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        lock(&self.slots).insert(id, Arc::new(WatchQueue::default()));
        id
    }

    pub(crate) fn close(&self, id: u32) {
        if let Some(slot) = lock(&self.slots).remove(&id) {
            slot.close();
        }
    }

    pub(crate) async fn next(&self, id: u32) -> B::Batch {
        let Some(slot) = lock(&self.slots).get(&id).cloned() else {
            return B::Batch::default();
        };
        slot.next().await
    }

    pub(crate) fn broadcast(&self, mut apply: impl FnMut(&mut B)) {
        let active: Vec<Arc<WatchQueue<B>>> = lock(&self.slots).values().cloned().collect();
        for slot in active {
            slot.update(|pending| apply(pending));
        }
    }
}
