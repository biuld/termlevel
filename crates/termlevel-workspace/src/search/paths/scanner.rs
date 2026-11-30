//! Shared background incremental directory scanner for fuzzy path search.
//!
//! Each `(root, include_hidden, include_ignored)` key owns at most one active or
//! cached `ScanSession`. Queries attach to the live session and incrementally
//! score newly discovered entries as they arrive, so typing does not restart
//! disk traversal from scratch.

use std::{
    collections::HashMap,
    ffi::OsStr,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use ignore::{WalkBuilder, WalkState};
use tokio::sync::watch;

use crate::admission::Pool;

/// Generous safety-valve limits (prevents unbounded scans on `/` or hung mounts).
pub(super) const MAX_SCANNED_ENTRIES: usize = 500_000;
pub(super) const SHALLOW_DEPTH: usize = 3;
pub(super) const SAFETY_TIMEOUT: Duration = Duration::from_secs(45);
/// Grace window before abandoning an in-progress background scan with zero active
/// subscribers: bridges typing debounce without restarting while stopping promptly
/// after panel close, host/scope switch, or explicit Stop.
const UNSUBSCRIBED_GRACE_MS: u64 = 2_000;
const COMPLETE_CACHE_TTL: Duration = Duration::from_secs(30);
const PARTIAL_CACHE_TTL: Duration = Duration::from_secs(10);
const MAX_CACHED_ROOTS: usize = 8;
const MAX_SCAN_CACHE_BYTES: usize = 64 * 1024 * 1024;
const MAX_WALK_THREADS: usize = 4;
const FLUSH_BATCH_SIZE: usize = 256;

pub(super) struct PathEntry {
    pub(super) path: String,
    pub(super) is_dir: bool,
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

pub(super) struct ScanSession {
    state: Mutex<ScanState>,
    version_tx: watch::Sender<u64>,
    cancel: Arc<AtomicBool>,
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

    pub(super) fn subscribe(&self) -> watch::Receiver<u64> {
        self.version_tx.subscribe()
    }

    fn has_subscribers(&self) -> bool {
        self.version_tx.receiver_count() > 0
    }

    pub(super) fn read_since(
        &self,
        cursor: usize,
    ) -> (Vec<Arc<PathEntry>>, usize, bool, bool, bool) {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        guard.last_used = Instant::now();
        let slice = if cursor < guard.entries.len() {
            guard.entries[cursor..].to_vec()
        } else {
            Vec::new()
        };
        let next_cursor = guard.entries.len();
        (
            slice,
            next_cursor,
            guard.done,
            guard.truncated,
            guard.timed_out,
        )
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

    fn push_batch(&self, items: &mut Vec<Arc<PathEntry>>) -> bool {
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
            guard.truncated = truncated;
            guard.timed_out = timed_out;
            guard.completed_at = Some(Instant::now());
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
pub(super) fn get_or_start_scan(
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
            return;
        }
        let abandoned = crate::runtime::spawn_blocking(move || {
            let _permit = permit;
            run_two_phase_walk(&bg, &root, include_hidden, include_ignored)
        })
        .await
        .unwrap_or(false);
        if abandoned {
            let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
            if guard
                .get(&bg_key)
                .is_some_and(|current| Arc::ptr_eq(current, &bg_check))
            {
                guard.remove(&bg_key);
            }
        }
    });

    session
}

fn build_walker(
    root: &Path,
    include_hidden: bool,
    include_ignored: bool,
    max_depth: Option<usize>,
) -> WalkBuilder {
    let threads = std::thread::available_parallelism()
        .map_or(2, |n| n.get())
        .clamp(1, MAX_WALK_THREADS);
    let mut walker = WalkBuilder::new(root);
    walker
        .threads(threads)
        .max_depth(max_depth)
        .follow_links(false)
        .hidden(!include_hidden);
    if include_ignored {
        walker
            .ignore(false)
            .git_ignore(false)
            .git_global(false)
            .git_exclude(false);
    } else {
        walker.require_git(false);
    }
    if include_hidden {
        walker.filter_entry(|entry| entry.file_name() != OsStr::new(".git"));
    }
    walker
}

fn run_two_phase_walk(
    session: &Arc<ScanSession>,
    root: &Path,
    include_hidden: bool,
    include_ignored: bool,
) -> bool {
    let started = Instant::now();
    let deadline = started + SAFETY_TIMEOUT;
    let shared_root = Arc::new(root.to_path_buf());
    let count = Arc::new(AtomicUsize::new(0));
    let truncated = Arc::new(AtomicBool::new(false));
    let timed_out = Arc::new(AtomicBool::new(false));
    let abandoned = Arc::new(AtomicBool::new(false));
    let last_active_ms = Arc::new(AtomicU64::new(0));

    struct LocalBatch {
        session: Arc<ScanSession>,
        truncated: Arc<AtomicBool>,
        items: Vec<Arc<PathEntry>>,
    }

    impl LocalBatch {
        fn push(&mut self, entry: PathEntry) -> bool {
            self.items.push(Arc::new(entry));
            if self.items.len() >= FLUSH_BATCH_SIZE {
                let hit_budget = self.session.push_batch(&mut self.items);
                if hit_budget {
                    self.truncated.store(true, Ordering::Release);
                    return true;
                }
            }
            false
        }
    }

    impl Drop for LocalBatch {
        fn drop(&mut self) {
            if self.session.push_batch(&mut self.items) {
                self.truncated.store(true, Ordering::Release);
            }
        }
    }

    let run_pass = |max_depth: Option<usize>, min_depth: usize| {
        let walker = build_walker(root, include_hidden, include_ignored, max_depth);
        walker.build_parallel().run(|| {
            let root = Arc::clone(&shared_root);
            let count = Arc::clone(&count);
            let cancel = Arc::clone(&session.cancel);
            let truncated = Arc::clone(&truncated);
            let timed_out = Arc::clone(&timed_out);
            let abandoned = Arc::clone(&abandoned);
            let last_active_ms = Arc::clone(&last_active_ms);
            let session_ref = Arc::clone(session);
            let mut local = LocalBatch {
                session: Arc::clone(session),
                truncated: Arc::clone(&truncated),
                items: Vec::with_capacity(FLUSH_BATCH_SIZE),
            };
            let mut ticks = 0u32;

            Box::new(move |result| {
                ticks = ticks.wrapping_add(1);
                if cancel.load(Ordering::Acquire) || abandoned.load(Ordering::Acquire) {
                    return WalkState::Quit;
                }
                if (ticks & 63) == 0 {
                    let now = Instant::now();
                    if now >= deadline {
                        timed_out.store(true, Ordering::Release);
                        truncated.store(true, Ordering::Release);
                        return WalkState::Quit;
                    }
                    let elapsed = now.duration_since(started).as_millis() as u64;
                    if session_ref.has_subscribers() {
                        last_active_ms.store(elapsed, Ordering::Relaxed);
                    } else if elapsed.saturating_sub(last_active_ms.load(Ordering::Relaxed))
                        >= UNSUBSCRIBED_GRACE_MS
                    {
                        abandoned.store(true, Ordering::Release);
                        return WalkState::Quit;
                    }
                }
                let Ok(entry) = result else {
                    return WalkState::Continue;
                };
                if entry.depth() < min_depth {
                    return WalkState::Continue;
                }
                let Some(kind) = entry.file_type() else {
                    return WalkState::Continue;
                };
                let is_dir = kind.is_dir();
                if !is_dir && !kind.is_file() {
                    return WalkState::Continue;
                }
                if count.fetch_add(1, Ordering::Relaxed) >= MAX_SCANNED_ENTRIES {
                    truncated.store(true, Ordering::Release);
                    return WalkState::Quit;
                }
                let Some(relative) = entry
                    .path()
                    .strip_prefix(root.as_path())
                    .ok()
                    .and_then(Path::to_str)
                else {
                    return WalkState::Continue;
                };
                if local.push(PathEntry {
                    path: relative.replace('\\', "/"),
                    is_dir,
                }) {
                    return WalkState::Quit;
                }
                WalkState::Continue
            })
        });
    };

    run_pass(Some(SHALLOW_DEPTH), 1);

    if !session.cancel.load(Ordering::Acquire)
        && !abandoned.load(Ordering::Acquire)
        && !truncated.load(Ordering::Acquire)
        && !timed_out.load(Ordering::Acquire)
    {
        run_pass(None, SHALLOW_DEPTH + 1);
    }

    let was_abandoned = abandoned.load(Ordering::Acquire);
    session.finish(
        truncated.load(Ordering::Acquire) || was_abandoned,
        timed_out.load(Ordering::Acquire),
    );
    was_abandoned
}
