//! Shared background incremental tree-sitter symbol indexer and bounded LRU cache.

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

use super::{languages::SupportedLanguage, types::FileSymbol};

pub(crate) use walk::read_and_extract;

const COMPLETE_CACHE_TTL: Duration = Duration::from_secs(120);
const PARTIAL_CACHE_TTL: Duration = Duration::from_secs(15);
const MAX_CACHED_ROOTS: usize = 6;
const MAX_CACHE_BYTES: usize = 64 * 1024 * 1024;

pub(crate) struct IndexedFile {
    pub(crate) path: String,
    pub(crate) symbols: Vec<FileSymbol>,
}

impl IndexedFile {
    fn approx_bytes(&self) -> usize {
        let sym_bytes: usize = self
            .symbols
            .iter()
            .map(|s| {
                std::mem::size_of::<FileSymbol>()
                    + s.name.capacity()
                    + s.container.as_ref().map_or(0, String::capacity)
            })
            .sum();
        std::mem::size_of::<Self>() + self.path.capacity() + sym_bytes + 32
    }
}

#[derive(Clone, Hash, PartialEq, Eq)]
struct CacheKey {
    root: PathBuf,
    include_hidden: bool,
    include_ignored: bool,
}

struct SessionState {
    files: Vec<Arc<IndexedFile>>,
    approx_bytes: usize,
    done: bool,
    truncated: bool,
    timed_out: bool,
    completed_at: Option<Instant>,
    last_used: Instant,
}

pub(crate) struct SymbolSession {
    state: Mutex<SessionState>,
    version_tx: watch::Sender<u64>,
    cancel: Arc<AtomicBool>,
}

impl SymbolSession {
    fn new() -> Self {
        let now = Instant::now();
        let (version_tx, _) = watch::channel(0u64);
        Self {
            state: Mutex::new(SessionState {
                files: Vec::new(),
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

    pub(crate) fn subscribe(&self) -> watch::Receiver<u64> {
        self.version_tx.subscribe()
    }

    pub(super) fn has_subscribers(&self) -> bool {
        self.version_tx.receiver_count() > 0
    }

    pub(super) fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::Acquire)
    }

    #[cfg(test)]
    pub(crate) fn read_since(
        &self,
        cursor: usize,
    ) -> (Vec<Arc<IndexedFile>>, usize, bool, bool, bool) {
        self.read_chunk(cursor, usize::MAX)
    }

    pub(crate) fn read_chunk(
        &self,
        cursor: usize,
        max_items: usize,
    ) -> (Vec<Arc<IndexedFile>>, usize, bool, bool, bool) {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        guard.last_used = Instant::now();
        let len = guard.files.len();
        let end = cursor.saturating_add(max_items).min(len);
        let slice = if cursor < end {
            guard.files[cursor..end].to_vec()
        } else {
            Vec::new()
        };
        let done = guard.done && end >= len;
        (slice, end, done, guard.truncated, guard.timed_out)
    }

    pub(super) fn append_batch(&self, batch: Vec<Arc<IndexedFile>>) -> bool {
        if batch.is_empty() {
            return false;
        }
        let hit_budget = {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let mut hit_budget = false;
            for item in batch {
                let bytes = item.approx_bytes();
                if guard.approx_bytes.saturating_add(bytes) > MAX_CACHE_BYTES {
                    hit_budget = true;
                    break;
                }
                guard.approx_bytes = guard.approx_bytes.saturating_add(bytes);
                guard.files.push(item);
            }
            guard.last_used = Instant::now();
            hit_budget
        };
        let next = self.version_tx.borrow().wrapping_add(1);
        let _ = self.version_tx.send(next);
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
            guard.last_used = Instant::now();
        }
        let next = self.version_tx.borrow().wrapping_add(1);
        let _ = self.version_tx.send(next);
    }

    fn is_expired(&self, now: Instant) -> bool {
        let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let Some(completed_at) = guard.completed_at else {
            return false;
        };
        let ttl = if guard.truncated || guard.timed_out {
            PARTIAL_CACHE_TTL
        } else {
            COMPLETE_CACHE_TTL
        };
        now.saturating_duration_since(completed_at) >= ttl
    }

    fn stats(&self) -> (Instant, usize) {
        let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        (guard.last_used, guard.approx_bytes)
    }

    fn cancel(&self) {
        self.cancel.store(true, Ordering::Release);
        self.finish(true, false);
    }
}

static CACHE: OnceLock<Mutex<HashMap<CacheKey, Arc<SymbolSession>>>> = OnceLock::new();

fn cache() -> &'static Mutex<HashMap<CacheKey, Arc<SymbolSession>>> {
    CACHE.get_or_init(Default::default)
}

pub(crate) fn cache_entries() -> usize {
    cache().lock().unwrap_or_else(|e| e.into_inner()).len()
}

pub(crate) fn invalidate_cache(root: Option<&Path>) {
    let removed: Vec<Arc<SymbolSession>> = {
        let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
        let mut evicted = Vec::new();
        match root {
            Some(path) => {
                let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
                guard.retain(|key, session| {
                    let overlaps =
                        key.root.starts_with(&canonical) || canonical.starts_with(&key.root);
                    if overlaps {
                        evicted.push(Arc::clone(session));
                    }
                    !overlaps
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

fn has_hidden_component(rel: &str) -> bool {
    rel.split('/').any(|seg| seg.starts_with('.'))
}

fn is_ignored_file(root: &Path, canonical: &Path) -> bool {
    let target = canonical.to_path_buf();
    let mut builder = ignore::WalkBuilder::new(root);
    builder
        .hidden(false)
        .require_git(false)
        .follow_links(false)
        .filter_entry(move |entry| {
            entry.depth() == 0
                || (entry.file_name() != std::ffi::OsStr::new(".git")
                    && target.starts_with(entry.path()))
        });
    !builder
        .build()
        .any(|entry| entry.ok().is_some_and(|e| e.path() == canonical))
}

/// Update or drop a single saved file inside any warm symbol session covering it.
pub(crate) fn invalidate_file(file: &Path) {
    let canonical = file.canonicalize().unwrap_or_else(|_| file.to_path_buf());
    let matching: Vec<(CacheKey, Arc<SymbolSession>)> = {
        let guard = cache().lock().unwrap_or_else(|e| e.into_inner());
        guard
            .iter()
            .filter(|(k, _)| canonical.starts_with(&k.root))
            .map(|(k, s)| (k.clone(), Arc::clone(s)))
            .collect()
    };
    if matching.is_empty() {
        return;
    }
    let Some(lang) = SupportedLanguage::from_path(&canonical) else {
        return;
    };
    // Perform disk I/O and tree-sitter parsing outside the global cache mutex.
    let parsed = read_and_extract(&canonical, lang);

    for (key, session) in matching {
        let Ok(rel) = canonical.strip_prefix(&key.root) else {
            continue;
        };
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        let mut st = session.state.lock().unwrap_or_else(|e| e.into_inner());
        if !st.done {
            drop(st);
            {
                let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
                if guard
                    .get(&key)
                    .is_some_and(|cur| Arc::ptr_eq(cur, &session))
                {
                    guard.remove(&key);
                }
            }
            session.cancel();
            continue;
        }
        if let Some(pos) = st.files.iter().position(|f| f.path == rel_str) {
            st.approx_bytes = st.approx_bytes.saturating_sub(st.files[pos].approx_bytes());
            if let Some(symbols) = &parsed
                && !symbols.is_empty()
            {
                let updated = Arc::new(IndexedFile {
                    path: rel_str,
                    symbols: symbols.clone(),
                });
                st.approx_bytes = st.approx_bytes.saturating_add(updated.approx_bytes());
                st.files[pos] = updated;
            } else {
                st.files.remove(pos);
            }
        } else if let Some(symbols) = &parsed
            && !symbols.is_empty()
        {
            if !key.include_hidden && has_hidden_component(&rel_str) {
                continue;
            }
            if !key.include_ignored {
                drop(st);
                if is_ignored_file(&key.root, &canonical) {
                    continue;
                }
                st = session.state.lock().unwrap_or_else(|e| e.into_inner());
                if !st.done || st.files.iter().any(|f| f.path == rel_str) {
                    continue;
                }
            }
            let added = Arc::new(IndexedFile {
                path: rel_str,
                symbols: symbols.clone(),
            });
            let bytes = added.approx_bytes();
            if st.approx_bytes.saturating_add(bytes) <= MAX_CACHE_BYTES {
                st.approx_bytes = st.approx_bytes.saturating_add(bytes);
                st.files.push(added);
            }
        }
        st.last_used = Instant::now();
    }
}

pub(crate) fn get_or_start_session(
    root: PathBuf,
    include_hidden: bool,
    include_ignored: bool,
    pool: &'static Pool,
) -> (Arc<SymbolSession>, watch::Receiver<u64>) {
    let key = CacheKey {
        root: root.clone(),
        include_hidden,
        include_ignored,
    };
    let now = Instant::now();
    let (session, rx, evicted) = {
        let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
        let mut evicted = Vec::new();
        guard.retain(|_, s| {
            if s.is_expired(now) {
                evicted.push(Arc::clone(s));
                false
            } else {
                true
            }
        });

        if let Some(existing) = guard.get(&key) {
            if !existing.is_cancelled() {
                let rx = existing.subscribe();
                let res = Arc::clone(existing);
                drop(guard);
                for old in evicted {
                    old.cancel();
                }
                return (res, rx);
            }
            if let Some(removed) = guard.remove(&key) {
                evicted.push(removed);
            }
        }

        evicted.extend(evict_lru(
            &mut guard,
            MAX_CACHED_ROOTS.saturating_sub(1),
            MAX_CACHE_BYTES,
            None,
        ));
        let session = Arc::new(SymbolSession::new());
        let rx = session.subscribe();
        guard.insert(key.clone(), Arc::clone(&session));
        (session, rx, evicted)
    };
    for old in evicted {
        old.cancel();
    }

    let bg = Arc::clone(&session);
    crate::runtime::runtime().spawn(async move {
        let permit = pool.acquire().await;
        if bg.is_cancelled() {
            bg.finish(true, false);
            return;
        }
        let walk_session = Arc::clone(&bg);
        let walk_root = root.clone();
        let result = crate::runtime::spawn_blocking(move || {
            let _permit = permit;
            walk::run_two_phase_index(&walk_root, include_hidden, include_ignored, &walk_session)
        })
        .await;
        match result {
            Ok((truncated, timed_out, abandoned)) => {
                let cancelled = bg.is_cancelled();
                if abandoned {
                    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
                    if guard.get(&key).is_some_and(|cur| Arc::ptr_eq(cur, &bg)) {
                        guard.remove(&key);
                    }
                    drop(guard);
                    bg.finish(true, false);
                } else {
                    bg.finish(truncated || cancelled, timed_out);
                    let evicted = {
                        let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
                        evict_lru(&mut guard, MAX_CACHED_ROOTS, MAX_CACHE_BYTES, Some(&key))
                    };
                    for old in evicted {
                        old.cancel();
                    }
                }
            }
            Err(_) => {
                bg.finish(true, false);
            }
        }
    });

    (session, rx)
}

fn evict_lru(
    map: &mut HashMap<CacheKey, Arc<SymbolSession>>,
    max_entries: usize,
    max_bytes: usize,
    keep: Option<&CacheKey>,
) -> Vec<Arc<SymbolSession>> {
    let mut evicted = Vec::new();
    loop {
        let total_bytes: usize = map.values().map(|s| s.stats().1).sum();
        if map.len() <= max_entries && total_bytes <= max_bytes {
            break;
        }
        let oldest = map
            .iter()
            .filter(|(k, s)| keep != Some(*k) && !s.has_subscribers())
            .min_by_key(|(_, s)| s.stats().0)
            .map(|(k, _)| k.clone());
        let Some(victim) = oldest else { break };
        if let Some(removed) = map.remove(&victim) {
            evicted.push(removed);
        }
    }
    evicted
}
