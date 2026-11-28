//! Shared filesystem watching engine backed by Tokio.
//!
//! Owns the OS watcher (`notify` `macos_kqueue`, non-recursive), inode identity
//! tracking for atomic-save re-attachment, Tokio-based event coalescing, and
//! executor-agnostic async delivery so TSX consumers await changes with zero
//! polling timers. Individual domains (`files::watch`, `files::file_watch`,
//! `git_discovery::watcher`) layer their own quotas, path confinement, and
//! event filtering on top.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

#[cfg(target_os = "macos")]
use std::os::unix::fs::MetadataExt;

#[cfg(target_os = "macos")]
use notify::Watcher;

use tokio::runtime::{Builder, Runtime};
use tokio::sync::{Notify, mpsc};
use tokio::time::{Instant, sleep_until};

#[cfg(target_os = "macos")]
pub(crate) type FileIdentity = (u64, u64);
#[cfg(not(target_os = "macos"))]
pub(crate) type FileIdentity = ();

static RUNTIME: OnceLock<Runtime> = OnceLock::new();

#[cfg(target_os = "macos")]
const TARGET_NOFILE: libc::rlim_t = 8192;

#[cfg(target_os = "macos")]
fn ensure_nofile_limit() {
    static RAISED: std::sync::Once = std::sync::Once::new();
    RAISED.call_once(|| {
        let mut limit = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        // SAFETY: `limit` is a valid mutable `libc::rlimit` pointer.
        if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
            return;
        }
        let desired = TARGET_NOFILE.min(limit.rlim_max);
        if limit.rlim_cur < desired {
            limit.rlim_cur = desired;
            // SAFETY: `limit` holds a soft limit <= `rlim_max`.
            let _ = unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &limit) };
        }
    });
}

pub(crate) fn runtime() -> &'static Runtime {
    RUNTIME.get_or_init(|| {
        #[cfg(target_os = "macos")]
        ensure_nofile_limit();
        Builder::new_multi_thread()
            .worker_threads(1)
            .thread_name("termlevel-fswatch")
            .enable_time()
            .build()
            .expect("create termlevel fs_watch tokio runtime")
    })
}

pub(crate) fn lock<'a, T>(mutex: &'a Mutex<T>) -> std::sync::MutexGuard<'a, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(target_os = "macos")]
pub(crate) fn file_identity(meta: &std::fs::Metadata) -> FileIdentity {
    (meta.dev(), meta.ino())
}

#[cfg(target_os = "macos")]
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
}

/// Non-recursive OS path watcher with incremental diffing and inode re-attach.
#[derive(Default)]
pub(crate) struct PathWatcher {
    #[cfg(target_os = "macos")]
    watcher: Option<notify::RecommendedWatcher>,
    #[cfg(target_os = "macos")]
    watched: HashMap<PathBuf, Option<FileIdentity>>,
}

impl PathWatcher {
    pub(crate) fn clear(&mut self) {
        #[cfg(target_os = "macos")]
        {
            self.watcher.take();
            self.watched.clear();
        }
    }

    /// Synchronizes the watched path set incrementally.
    ///
    /// Returns `Ok(failed)` with per-path watch errors, or `Err(reason)` if the
    /// OS watcher itself cannot be created (including on non-macOS platforms).
    #[cfg(target_os = "macos")]
    pub(crate) fn sync<F>(
        &mut self,
        wanted: &HashMap<PathBuf, Option<FileIdentity>>,
        make_handler: F,
    ) -> Result<Vec<(PathBuf, String)>, String>
    where
        F: FnOnce() -> Box<dyn Fn(notify::Result<notify::Event>) + Send + 'static>,
    {
        if wanted.is_empty() {
            self.clear();
            return Ok(Vec::new());
        }
        let created = self.watcher.is_none();
        if created {
            ensure_nofile_limit();
            let handler = make_handler();
            match notify::recommended_watcher(handler) {
                Ok(watcher) => self.watcher = Some(watcher),
                Err(error) => {
                    self.watched.clear();
                    return Err(error.to_string());
                }
            }
        }
        let watcher = self.watcher.as_mut().unwrap();
        if !created {
            for removed in self.watched.keys() {
                if !wanted.contains_key(removed) {
                    let _ = watcher.unwatch(removed);
                }
            }
        }
        let mut next_watched = HashMap::with_capacity(wanted.len());
        let mut failed = Vec::new();
        for (path, identity) in wanted {
            let prev = self.watched.get(path);
            let replaced = matches!((prev, identity), (Some(Some(old)), Some(new)) if old != new);
            if !created && replaced {
                let _ = watcher.unwatch(path);
            }
            if (created || prev.is_none() || replaced)
                && let Err(error) = watcher.watch(path, notify::RecursiveMode::NonRecursive)
            {
                failed.push((path.clone(), error.to_string()));
                continue;
            }
            next_watched.insert(path.clone(), *identity);
        }
        self.watched = next_watched;
        if self.watched.is_empty() {
            self.watcher.take();
        }
        Ok(failed)
    }

    #[cfg(not(target_os = "macos"))]
    pub(crate) fn sync<F>(
        &mut self,
        _wanted: &HashMap<PathBuf, Option<FileIdentity>>,
        _make_handler: F,
    ) -> Result<Vec<(PathBuf, String)>, String>
    where
        F: FnOnce() -> Box<dyn Fn(notify::Result<notify::Event>) + Send + 'static>,
    {
        Err("Directory watching is unavailable.".into())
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
        let task_notify = Arc::clone(&notify);

        runtime().spawn(async move {
            let mut pending: HashMap<String, Instant> = HashMap::new();
            loop {
                let earliest = pending.values().copied().min();
                let command = match earliest {
                    Some(deadline) => {
                        tokio::select! {
                            cmd = rx.recv() => cmd,
                            () = sleep_until(deadline) => {
                                flush_due(&mut pending, &task_ready, &task_notify);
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
        let batch = runtime().block_on(async {
            tokio::time::timeout(Duration::from_secs(2), queue.next())
                .await
                .expect("coalesced batch")
        });
        assert_eq!(batch, vec!["a", "b", "c"]);

        let q = Arc::clone(&queue);
        let waiter = runtime().spawn(async move { q.next().await });
        std::thread::sleep(Duration::from_millis(20));
        queue.close();
        let closed = runtime().block_on(async {
            tokio::time::timeout(Duration::from_secs(2), waiter)
                .await
                .expect("close wakes waiter")
                .unwrap()
        });
        assert!(closed.is_empty());
    }
}
