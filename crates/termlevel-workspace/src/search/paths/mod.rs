//! Fast gitignore-aware two-phase (shallow-first) parallel file and directory
//! path search with per-root caching and locality tie-breaking.

mod score;
#[cfg(test)]
mod tests;

use std::{
    collections::HashMap,
    ffi::OsStr,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use ignore::{WalkBuilder, WalkState};

use super::types::{PathMatch, PathSearchOptions, PathSearchResults};

const MAX_SCANNED_ENTRIES: usize = 100_000;
const SHALLOW_DEPTH: usize = 3;
const DEFAULT_LIMIT: usize = 50;
const MAX_LIMIT: usize = 200;
const MAX_QUERY_CHARS: usize = 256;
const TIMEOUT: Duration = Duration::from_secs(3);
const CACHE_TTL: Duration = Duration::from_secs(15);
const PARTIAL_CACHE_TTL: Duration = Duration::from_secs(5);
const MAX_CACHED_ROOTS: usize = 8;
const MAX_WALK_THREADS: usize = 4;

#[derive(Clone)]
struct PathEntry {
    path: String,
    is_dir: bool,
}

#[derive(Clone, Hash, PartialEq, Eq)]
struct CacheKey {
    root: PathBuf,
    include_hidden: bool,
    include_ignored: bool,
}

struct CachedPaths {
    entries: Arc<Vec<PathEntry>>,
    truncated: bool,
    captured: Instant,
    last_used: Instant,
}

static PATH_CACHE: OnceLock<Mutex<HashMap<CacheKey, CachedPaths>>> = OnceLock::new();

fn cache() -> &'static Mutex<HashMap<CacheKey, CachedPaths>> {
    PATH_CACHE.get_or_init(Default::default)
}

#[allow(dead_code)]
pub(crate) fn cache_entries() -> usize {
    cache().lock().unwrap_or_else(|e| e.into_inner()).len()
}

/// Invalidates cached path lists overlapping `root` (or all roots when `None`).
pub(crate) fn invalidate_cache(root: Option<&Path>) {
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    match root {
        Some(target) => guard.retain(|key, _| {
            !(key.root == target || key.root.starts_with(target) || target.starts_with(&key.root))
        }),
        None => guard.clear(),
    }
}

fn normalize_prefer_prefixes(raw: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for item in raw {
        let cleaned = item.trim().replace('\\', "/").trim_matches('/').to_owned();
        if !cleaned.is_empty() && !out.contains(&cleaned) {
            out.push(cleaned);
        }
    }
    out
}

fn locality_boost(path: &str, prefixes: &[String]) -> u32 {
    for (idx, prefix) in prefixes.iter().enumerate() {
        if path == prefix
            || (path.len() > prefix.len()
                && path.starts_with(prefix.as_str())
                && path.as_bytes()[prefix.len()] == b'/')
        {
            return match idx {
                0 => 24,
                1 => 14,
                _ => 8,
            };
        }
    }
    0
}

pub(crate) fn query_paths_with_cancel(
    root: &str,
    query: &str,
    options: PathSearchOptions,
    cancel: Arc<AtomicBool>,
) -> Result<PathSearchResults, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(empty());
    }
    if trimmed.chars().count() > MAX_QUERY_CHARS {
        return Err("The search text is too long.".into());
    }
    if cancel.load(Ordering::Acquire) {
        return Ok(empty());
    }
    let root = crate::paths::canonical_dir(
        root,
        |_, _| "The group folder is unavailable.".to_owned(),
        |_| "The group folder is unavailable.".to_owned(),
    )?;
    let limit = if options.limit == 0 {
        DEFAULT_LIMIT
    } else {
        (options.limit as usize).min(MAX_LIMIT)
    };
    let deadline = Instant::now() + TIMEOUT;
    let (entries, scan_truncated, timed_out) = collect_paths(
        &root,
        options.include_hidden,
        options.include_ignored,
        &cancel,
        deadline,
    );
    let scanned = entries.len() as u32;
    if cancel.load(Ordering::Acquire) {
        return Ok(empty());
    }

    let prefer_prefixes = normalize_prefer_prefixes(&options.prefer_prefixes);
    let mut hits = Vec::new();
    for (idx, entry) in entries.iter().enumerate() {
        if (idx & 255) == 0 && cancel.load(Ordering::Acquire) {
            return Ok(empty());
        }
        if entry.is_dir && !options.include_dirs {
            continue;
        }
        if let Some((score, ranges)) = score::score_path(&entry.path, trimmed, entry.is_dir) {
            let boosted = score.saturating_add(locality_boost(&entry.path, &prefer_prefixes));
            hits.push(PathMatch {
                path: entry.path.clone(),
                score: boosted,
                ranges,
                is_dir: entry.is_dir,
            });
        }
    }
    hits.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.path.len().cmp(&b.path.len()))
            .then_with(|| a.path.cmp(&b.path))
    });
    let truncated = scan_truncated || hits.len() > limit;
    if hits.len() > limit {
        hits.truncate(limit);
    }
    Ok(PathSearchResults {
        matches: hits,
        scanned,
        truncated,
        timed_out,
    })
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

fn cache_ttl_for(truncated: bool) -> Duration {
    if truncated {
        PARTIAL_CACHE_TTL
    } else {
        CACHE_TTL
    }
}

fn collect_paths(
    root: &Path,
    include_hidden: bool,
    include_ignored: bool,
    cancel: &Arc<AtomicBool>,
    deadline: Instant,
) -> (Arc<Vec<PathEntry>>, bool, bool) {
    let key = CacheKey {
        root: root.to_path_buf(),
        include_hidden,
        include_ignored,
    };
    let now = Instant::now();
    {
        let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = guard.get_mut(&key)
            && now.duration_since(entry.captured) < cache_ttl_for(entry.truncated)
        {
            entry.last_used = now;
            return (Arc::clone(&entry.entries), entry.truncated, false);
        }
    }

    let shared_root = Arc::new(root.to_path_buf());
    let shared_out = Arc::new(Mutex::new(Vec::<PathEntry>::new()));
    let count = Arc::new(AtomicUsize::new(0));
    let truncated = Arc::new(AtomicBool::new(false));
    let timed_out = Arc::new(AtomicBool::new(false));

    struct LocalBatch {
        out: Arc<Mutex<Vec<PathEntry>>>,
        items: Vec<PathEntry>,
    }

    impl LocalBatch {
        fn push(&mut self, entry: PathEntry) {
            self.items.push(entry);
            if self.items.len() >= 256 {
                self.flush();
            }
        }

        fn flush(&mut self) {
            if self.items.is_empty() {
                return;
            }
            self.out
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .append(&mut self.items);
        }
    }

    impl Drop for LocalBatch {
        fn drop(&mut self) {
            self.flush();
        }
    }

    let run_pass = |max_depth: Option<usize>, min_depth: usize| {
        let walker = build_walker(root, include_hidden, include_ignored, max_depth);
        walker.build_parallel().run(|| {
            let root = Arc::clone(&shared_root);
            let count = Arc::clone(&count);
            let cancel = Arc::clone(cancel);
            let truncated = Arc::clone(&truncated);
            let timed_out = Arc::clone(&timed_out);
            let mut local = LocalBatch {
                out: Arc::clone(&shared_out),
                items: Vec::with_capacity(256),
            };
            let mut ticks = 0u32;

            Box::new(move |result| {
                ticks = ticks.wrapping_add(1);
                if cancel.load(Ordering::Acquire) {
                    return WalkState::Quit;
                }
                if (ticks & 63) == 0 && Instant::now() >= deadline {
                    timed_out.store(true, Ordering::Release);
                    truncated.store(true, Ordering::Release);
                    return WalkState::Quit;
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
                local.push(PathEntry {
                    path: relative.replace('\\', "/"),
                    is_dir,
                });
                WalkState::Continue
            })
        });
    };

    // Phase 1: fast shallow walk so every sibling project's top levels are indexed
    // before any single deep monorepo can exhaust the entry or time budget.
    run_pass(Some(SHALLOW_DEPTH), 1);

    // Phase 2: full-depth walk collecting entries strictly deeper than SHALLOW_DEPTH.
    if !cancel.load(Ordering::Acquire)
        && !truncated.load(Ordering::Acquire)
        && !timed_out.load(Ordering::Acquire)
    {
        run_pass(None, SHALLOW_DEPTH + 1);
    }

    let was_timed_out = timed_out.load(Ordering::Acquire);
    let was_truncated = truncated.load(Ordering::Acquire);
    let collected = match Arc::try_unwrap(shared_out) {
        Ok(mutex) => mutex.into_inner().unwrap_or_else(|e| e.into_inner()),
        Err(arc) => arc.lock().unwrap_or_else(|e| e.into_inner()).clone(),
    };
    let entries = Arc::new(collected);

    if !was_timed_out && !cancel.load(Ordering::Acquire) {
        let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        guard
            .retain(|_, entry| now.duration_since(entry.captured) < cache_ttl_for(entry.truncated));
        if guard.len() >= MAX_CACHED_ROOTS
            && let Some(oldest) = guard
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(k, _)| k.clone())
        {
            guard.remove(&oldest);
        }
        guard.insert(
            key,
            CachedPaths {
                entries: Arc::clone(&entries),
                truncated: was_truncated,
                captured: now,
                last_used: now,
            },
        );
    }
    (entries, was_truncated, was_timed_out)
}

fn empty() -> PathSearchResults {
    PathSearchResults {
        matches: Vec::new(),
        scanned: 0,
        truncated: false,
        timed_out: false,
    }
}
