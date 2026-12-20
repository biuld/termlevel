//! Shared background incremental directory scanner for fuzzy path search.
//!
//! Each `(root, include_hidden, include_ignored)` key owns at most one active or
//! cached `ScanSession`. Queries attach to the live session and incrementally
//! score newly discovered entries as they arrive, so typing does not restart
//! disk traversal from scratch.

mod walk;

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use tokio::sync::watch;

use crate::admission::Pool;

const COMPLETE_CACHE_TTL: Duration = Duration::from_secs(30);
const PARTIAL_CACHE_TTL: Duration = Duration::from_secs(10);
const MAX_CACHED_ROOTS: usize = 8;
const MAX_SCAN_CACHE_BYTES: usize = 64 * 1024 * 1024;

pub(in crate::search::paths) struct PathEntry {
    pub(in crate::search::paths) path: String,
    pub(in crate::search::paths) is_dir: bool,
}

impl PathEntry {
    fn approx_bytes(&self) -> usize {
        std::mem::size_of::<Self>() + std::mem::size_of::<Arc<Self>>() + self.path.capacity() + 16
    }
}

#[derive(Clone, Hash, PartialEq, Eq)]
struct CacheKey {
    root: PathBuf,
    include_hidden: bool,
    include_ignored: bool,
}

struct ScanState {
    entries: Vec<Arc<PathEntry>>,
    approx_bytes: usize,
    done: bool,
    truncated: bool,
    timed_out: bool,
    completed_at: Option<Instant>,
    last_used: Instant,
}

pub(in crate::search::paths) struct ScanSession {
    state: Mutex<ScanState>,
    version_tx: watch::Sender<u64>,
    pub(super) cancel: Arc<AtomicBool>,
}

impl ScanSession {
    fn new() -> Self {
        let now = Instant::now();
        let (version_tx, _) = watch::channel(0u64);
        Self {
            state: Mutex::new(ScanState {
                entries: Vec::new(),
                approx_bytes: 0,
                done: false,
                truncated: false,
                timed_out: false,
                completed_at: None,
                last_used: now,
            }),
            version_tx,
            cancel: Arc::new(AtomicBool::new(false)),
        }
    }

    pub(in crate::search::paths) fn subscribe(&self) -> watch::Receiver<u64> {
        self.version_tx.subscribe()
    }

    pub(super) fn has_subscribers(&self) -> bool {
        self.version_tx.receiver_count() > 0
    }

    #[cfg(test)]
    pub(in crate::search::paths) fn read_since(
        &self,
        cursor: usize,
    ) -> (Vec<Arc<PathEntry>>, usize, bool, bool, bool) {
        self.read_chunk(cursor, usize::MAX)
    }

    pub(in crate::search::paths) fn read_chunk(
        &self,
        cursor: usize,
        max_items: usize,
    ) -> (Vec<Arc<PathEntry>>, usize, bool, bool, bool) {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        guard.last_used = Instant::now();
        let len = guard.entries.len();
        let end = cursor.saturating_add(max_items).min(len);
        let slice = if cursor < end {
            guard.entries[cursor..end].to_vec()
        } else {
            Vec::new()
        };
        let done = guard.done && end >= len;
        (slice, end, done, guard.truncated, guard.timed_out)
    }

    fn is_fresh(&self, now: Instant) -> bool {
        if self.cancel.load(Ordering::Acquire) {
            return false;
        }
        let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if !guard.done {
            return true;
        }
        let Some(completed) = guard.completed_at else {
            return false;
        };
        let ttl = if guard.truncated || guard.timed_out {
            PARTIAL_CACHE_TTL
        } else {
            COMPLETE_CACHE_TTL
        };
        now.duration_since(completed) < ttl
    }

    fn last_used(&self) -> Instant {
        self.state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .last_used
    }

    fn approx_bytes(&self) -> usize {
        self.state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .approx_bytes
    }

    pub(super) fn push_batch(&self, items: &mut Vec<Arc<PathEntry>>) -> bool {
        if items.is_empty() {
            return false;
        }
        let hit_budget = {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let mut hit_budget = false;
            for item in items.drain(..) {
                let bytes = item.approx_bytes();
                if guard.approx_bytes.saturating_add(bytes) > MAX_SCAN_CACHE_BYTES {
                    hit_budget = true;
                    break;
                }
                guard.approx_bytes += bytes;
                guard.entries.push(item);
            }
            hit_budget
        };
        self.version_tx.send_modify(|v| *v = v.wrapping_add(1));
        hit_budget
    }

    fn finish(&self, truncated: bool, timed_out: bool) {
        {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            guard.done = true;
            guard.truncated |= truncated;
            guard.timed_out |= timed_out;
            if guard.completed_at.is_none() {
                guard.completed_at = Some(Instant::now());
            }
        }
        self.version_tx.send_modify(|v| *v = v.wrapping_add(1));
    }

    fn cancel(&self) {
        self.cancel.store(true, Ordering::Release);
        self.finish(true, false);
    }
}

static SCAN_CACHE: OnceLock<Mutex<HashMap<CacheKey, Arc<ScanSession>>>> = OnceLock::new();

fn cache() -> &'static Mutex<HashMap<CacheKey, Arc<ScanSession>>> {
    SCAN_CACHE.get_or_init(Default::default)
}

pub(crate) fn cache_entries() -> usize {
    cache().lock().unwrap_or_else(|e| e.into_inner()).len()
}

/// Invalidates cached or active scan sessions overlapping `root` (or all when `None`).
pub(crate) fn invalidate_cache(root: Option<&Path>) {
    let removed: Vec<Arc<ScanSession>> = {
        let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
        let mut evicted = Vec::new();
        match root {
            Some(target) => {
                guard.retain(|key, session| {
                    let overlaps = key.root == target
                        || key.root.starts_with(target)
                        || target.starts_with(&key.root);
                    if overlaps {
                        evicted.push(Arc::clone(session));
                        false
                    } else {
                        true
                    }
                });
            }
            None => {
                for (_, session) in guard.drain() {
                    evicted.push(session);
                }
            }
        }
        evicted
    };
    for session in removed {
        session.cancel();
    }
}

/// Returns an existing fresh/active `ScanSession` for `(root, flags)` or spawns
/// a new two-phase background walk on `pool`.
pub(in crate::search::paths) fn get_or_start_scan(
    pool: &'static Pool,
    root: PathBuf,
    include_hidden: bool,
    include_ignored: bool,
) -> Arc<ScanSession> {
    let key = CacheKey {
        root: root.clone(),
        include_hidden,
        include_ignored,
    };
    let now = Instant::now();
    let mut evicted: Vec<Arc<ScanSession>> = Vec::new();
    let session = {
        let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = guard.get(&key)
            && existing.is_fresh(now)
        {
            return Arc::clone(existing);
        }
        guard.retain(|_, s| {
            if s.is_fresh(now) {
                true
            } else {
                evicted.push(Arc::clone(s));
                false
            }
        });
        let mut total_bytes: usize = guard.values().map(|s| s.approx_bytes()).sum();
        while guard.len() >= MAX_CACHED_ROOTS
            || (!guard.is_empty() && total_bytes >= MAX_SCAN_CACHE_BYTES)
        {
            let Some(oldest_key) = guard
                .iter()
                .min_by_key(|(_, s)| s.last_used())
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some(old) = guard.remove(&oldest_key) {
                total_bytes = total_bytes.saturating_sub(old.approx_bytes());
                evicted.push(old);
            }
        }
        let fresh = Arc::new(ScanSession::new());
        guard.insert(key.clone(), Arc::clone(&fresh));
        fresh
    };
    for old in evicted {
        old.cancel();
    }

    let bg = Arc::clone(&session);
    let bg_check = Arc::clone(&session);
    let bg_key = key.clone();
    crate::runtime::runtime().spawn(async move {
        let permit = pool.acquire().await;
        if bg.cancel.load(Ordering::Acquire) {
            bg.finish(true, false);
            return;
        }
        let outcome = crate::runtime::spawn_blocking(move || {
            let _permit = permit;
            walk::run_two_phase_walk(&bg, &root, include_hidden, include_ignored)
        })
        .await;
        match outcome {
            Ok((truncated, timed_out, abandoned)) => {
                if abandoned {
                    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
                    if guard
                        .get(&bg_key)
                        .is_some_and(|current| Arc::ptr_eq(current, &bg_check))
                    {
                        guard.remove(&bg_key);
                    }
                    drop(guard);
                    bg_check.finish(true, false);
                } else {
                    bg_check.finish(truncated, timed_out);
                    trim_path_cache_budget(&bg_key);
                }
            }
            Err(_) => {
                bg_check.finish(true, false);
            }
        }
    });

    session
}

fn trim_path_cache_budget(keep: &CacheKey) {
    let evicted: Vec<Arc<ScanSession>> = {
        let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
        let mut evicted = Vec::new();
        let mut total_bytes: usize = guard.values().map(|s| s.approx_bytes()).sum();
        while guard.len() > MAX_CACHED_ROOTS
            || (guard.len() > 1 && total_bytes > MAX_SCAN_CACHE_BYTES)
        {
            let Some(oldest_key) = guard
                .iter()
                .filter(|(k, s)| *k != keep && !s.has_subscribers())
                .min_by_key(|(_, s)| s.last_used())
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some(old) = guard.remove(&oldest_key) {
                total_bytes = total_bytes.saturating_sub(old.approx_bytes());
                evicted.push(old);
            }
        }
        evicted
    };
    for old in evicted {
        old.cancel();
    }
}
