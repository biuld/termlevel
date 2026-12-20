//! Two-phase shallow-first parallel filesystem walker for fuzzy path search.

use std::{
    ffi::OsStr,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use ignore::{WalkBuilder, WalkState};

use super::{PathEntry, ScanSession};

/// Generous safety-valve limits (prevents unbounded scans on `/` or hung mounts).
const MAX_SCANNED_ENTRIES: usize = 500_000;
const SHALLOW_DEPTH: usize = 3;
const SAFETY_TIMEOUT: Duration = Duration::from_secs(45);
/// Grace window before abandoning an in-progress background scan with zero active
/// subscribers: bridges typing debounce without restarting while stopping promptly
/// after panel close, host/scope switch, or explicit Stop.
const UNSUBSCRIBED_GRACE_MS: u64 = 2_000;
const MAX_WALK_THREADS: usize = 4;
const FLUSH_BATCH_SIZE: usize = 256;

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
        walker.filter_entry(|entry| entry.depth() == 0 || entry.file_name() != OsStr::new(".git"));
    }
    walker
}

pub(super) fn run_two_phase_walk(
    session: &Arc<ScanSession>,
    root: &Path,
    include_hidden: bool,
    include_ignored: bool,
) -> (bool, bool, bool) {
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
    let was_cancelled = session.cancel.load(Ordering::Acquire);
    (
        truncated.load(Ordering::Acquire) || was_cancelled,
        timed_out.load(Ordering::Acquire),
        was_abandoned,
    )
}
