//! Shared filesystem watching engine backed by Tokio and a multiplexed OS watcher.
//!
//! Owns the process-wide shared OS watcher (`notify` `macos_kqueue` on macOS,
//! `inotify` on Linux, `ReadDirectoryChangesW` on Windows — all non-recursive),
//! inode identity tracking for atomic-save re-attachment, Tokio-based event
//! coalescing, and executor-agnostic async delivery.

mod multiplexer;

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

#[cfg(unix)]
use std::os::unix::fs::MetadataExt;

use tokio::sync::{Notify, mpsc};
use tokio::time::{Instant, sleep_until};

pub(crate) use multiplexer::{PathWatcher, shared_watcher_stats};

#[cfg(unix)]
pub(crate) type FileIdentity = (u64, u64);
#[cfg(not(unix))]
pub(crate) type FileIdentity = ();

pub(crate) fn lock<'a, T>(mutex: &'a Mutex<T>) -> std::sync::MutexGuard<'a, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(unix)]
pub(crate) fn file_identity(meta: &std::fs::Metadata) -> FileIdentity {
    (meta.dev(), meta.ino())
}

#[cfg(not(unix))]
#[allow(dead_code)]
pub(crate) fn file_identity(_meta: &std::fs::Metadata) -> FileIdentity {}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
pub(crate) fn is_noise(event: &notify::Event) -> bool {
    matches!(
        event.kind,
        notify::EventKind::Access(_)
            | notify::EventKind::Modify(notify::event::ModifyKind::Metadata(_))
    )
}

/// Thread-safe handle registry shared by watch subscription modules.
pub(crate) struct SlotRegistry<T> {
    next: AtomicU32,
    slots: OnceLock<Mutex<HashMap<u32, Arc<T>>>>,
}

impl<T> SlotRegistry<T> {
    pub(crate) const fn new() -> Self {
        Self {
            next: AtomicU32::new(1),
            slots: OnceLock::new(),
        }
    }

    pub(crate) fn insert(&self, value: Arc<T>) -> u32 {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let map = self.slots.get_or_init(Default::default);
        lock(map).insert(id, value);
        id
    }

    pub(crate) fn get(&self, id: u32) -> Option<Arc<T>> {
        let map = self.slots.get_or_init(Default::default);
        lock(map).get(&id).cloned()
    }

    pub(crate) fn remove(&self, id: u32) -> Option<Arc<T>> {
        let map = self.slots.get_or_init(Default::default);
        lock(map).remove(&id)
    }

    pub(crate) fn len(&self) -> usize {
        self.slots.get().map_or(0, |map| lock(map).len())
    }
}

enum QueueCommand {
    Mark(Vec<String>),
    Retain(HashSet<String>),
    Close,
}

/// Tokio-coalesced event queue with executor-agnostic async `next()` delivery.
pub(crate) struct EventQueue {
    closed: AtomicBool,
    tx: mpsc::UnboundedSender<QueueCommand>,
    ready: Arc<Mutex<BTreeSet<String>>>,
    notify: Arc<Notify>,
}

impl EventQueue {
    pub(crate) fn new(window: Duration) -> Self {
        let (tx, mut rx) = mpsc::unbounded_channel::<QueueCommand>();
        let ready = Arc::new(Mutex::new(BTreeSet::new()));
        let notify = Arc::new(Notify::new());
        let task_ready = Arc::clone(&ready);
        let task_notify = Arc::new(());
        let _ = task_notify;
        let wake = Arc::clone(&notify);

        crate::runtime::runtime().spawn(async move {
            let mut pending: HashMap<String, Instant> = HashMap::new();
            loop {
                let earliest = pending.values().copied().min();
                let command = match earliest {
                    Some(deadline) => {
                        tokio::select! {
                            cmd = rx.recv() => cmd,
                            () = sleep_until(deadline) => {
                                flush_due(&mut pending, &task_ready, &wake);
                                continue;
                            }
                        }
                    }
                    None => rx.recv().await,
                };
                match command {
                    Some(QueueCommand::Mark(ids)) => {
                        let due = Instant::now() + window;
                        for id in ids {
                            pending.entry(id).or_insert(due);
                        }
                    }
                    Some(QueueCommand::Retain(active)) => {
                        pending.retain(|id, _| active.contains(id));
                    }
                    Some(QueueCommand::Close) | None => break,
                }
            }
        });

        Self {
            closed: AtomicBool::new(false),
            tx,
            ready,
            notify,
        }
    }

    /// Enqueues IDs for coalesced delivery (non-blocking, safe from OS watcher callbacks).
    pub(crate) fn mark(&self, ids: Vec<String>) {
        if ids.is_empty() || self.closed.load(Ordering::Acquire) {
            return;
        }
        let _ = self.tx.send(QueueCommand::Mark(ids));
    }

    /// Drops pending and ready entries that are no longer part of the active watch set.
    pub(crate) fn retain_active(&self, active: HashSet<String>) {
        lock(&self.ready).retain(|id| active.contains(id));
        let _ = self.tx.send(QueueCommand::Retain(active));
    }

    /// Non-blocking drain of already-coalesced IDs (used by synchronous unit tests).
    #[cfg(test)]
    pub(crate) fn drain_ready(&self) -> Vec<String> {
        std::mem::take(&mut *lock(&self.ready))
            .into_iter()
            .collect()
    }

    /// Awaits the next coalesced batch without polling. Returns empty when closed.
    pub(crate) async fn next(&self) -> Vec<String> {
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            {
                let mut ready = lock(&self.ready);
                if !ready.is_empty() {
                    return std::mem::take(&mut *ready).into_iter().collect();
                }
            }
            if self.closed.load(Ordering::Acquire) {
                return Vec::new();
            }
            notified.await;
        }
    }

    pub(crate) fn close(&self) {
        self.closed.store(true, Ordering::Release);
        lock(&self.ready).clear();
        let _ = self.tx.send(QueueCommand::Close);
        self.notify.notify_waiters();
    }
}

fn flush_due(
    pending: &mut HashMap<String, Instant>,
    ready: &Mutex<BTreeSet<String>>,
    notify: &Notify,
) {
    let now = Instant::now();
    let due_keys: Vec<String> = pending
        .iter()
        .filter(|(_, due)| **due <= now)
        .map(|(id, _)| id.clone())
        .collect();
    if due_keys.is_empty() {
        return;
    }
    let mut out = lock(ready);
    for id in due_keys {
        pending.remove(&id);
        out.insert(id);
    }
    drop(out);
    notify.notify_waiters();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_queue_coalesces_on_tokio_and_wakes_on_close() {
        let queue = Arc::new(EventQueue::new(Duration::from_millis(40)));
        queue.mark(vec!["b".into(), "a".into()]);
        queue.mark(vec!["a".into(), "c".into()]);
        let batch = crate::runtime::runtime().block_on(async {
            tokio::time::timeout(Duration::from_secs(2), queue.next())
                .await
                .expect("coalesced batch")
        });
        assert_eq!(batch, vec!["a", "b", "c"]);

        let q = Arc::clone(&queue);
        let waiter = crate::runtime::runtime().spawn(async move { q.next().await });
        std::thread::sleep(Duration::from_millis(20));
        queue.close();
        let closed = crate::runtime::runtime().block_on(async {
            tokio::time::timeout(Duration::from_secs(2), waiter)
                .await
                .expect("close wakes waiter")
                .unwrap()
        });
        assert!(closed.is_empty());
    }
}
