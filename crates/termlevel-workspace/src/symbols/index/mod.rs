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

    pub(crate) fn read_since(
        &self,
        cursor: usize,
    ) -> (Vec<Arc<IndexedFile>>, usize, bool, bool, bool) {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        guard.last_used = Instant::now();
        let slice = if cursor < guard.files.len() {
            guard.files[cursor..].to_vec()
        } else {
            Vec::new()
        };
        let next = guard.files.len();
        (slice, next, guard.done, guard.truncated, guard.timed_out)
    }

    pub(super) fn append_batch(&self, batch: Vec<Arc<IndexedFile>>) {
        if batch.is_empty() {
            return;
        }
        let added_bytes: usize = batch.iter().map(|e| e.approx_bytes()).sum();
        {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            guard.files.extend(batch);
            guard.approx_bytes = guard.approx_bytes.saturating_add(added_bytes);
            guard.last_used = Instant::now();
        }
        let next = self.version_tx.borrow().wrapping_add(1);
        let _ = self.version_tx.send(next);
    }

    fn finish(&self, truncated: bool, timed_out: bool) {
        {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            guard.done = true;
            guard.truncated = truncated;
            guard.timed_out = timed_out;
            guard.completed_at = Some(Instant::now());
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
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    match root {
        Some(path) => {
            let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
            guard.retain(|key, session| {
                let overlaps = key.root.starts_with(&canonical) || canonical.starts_with(&key.root);
                if overlaps {
                    session.cancel();
                }
                !overlaps
            });
        }
        None => {
            for (_, session) in guard.drain() {
                session.cancel();
            }
        }
    }
}

/// Update or drop a single saved file inside any warm symbol session covering it.
pub(crate) fn invalidate_file(file: &Path) {
    let canonical = file.canonicalize().unwrap_or_else(|_| file.to_path_buf());
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    let matching: Vec<(PathBuf, Arc<SymbolSession>)> = guard
        .iter()
        .filter(|(k, _)| canonical.starts_with(&k.root))
        .map(|(k, s)| (k.root.clone(), Arc::clone(s)))
        .collect();
    if matching.is_empty() {
        return;
    }
    let Some(lang) = SupportedLanguage::from_path(&canonical) else {
        return;
    };
    let parsed = read_and_extract(&canonical, lang);
    for (root, session) in matching {
        let Ok(rel) = canonical.strip_prefix(&root) else {
            continue;
        };
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        let mut st = session.state.lock().unwrap_or_else(|e| e.into_inner());
        if !st.done {
            drop(st);
            session.cancel();
            guard.retain(|k, _| k.root != root);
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
            let added = Arc::new(IndexedFile {
                path: rel_str,
                symbols: symbols.clone(),
            });
            st.approx_bytes = st.approx_bytes.saturating_add(added.approx_bytes());
            st.files.push(added);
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
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    guard.retain(|_, s| !s.is_expired(now));

    if let Some(existing) = guard.get(&key) {
        if !existing.is_cancelled() {
            let rx = existing.subscribe();
            return (Arc::clone(existing), rx);
        }
        guard.remove(&key);
    }

    evict_lru(
        &mut guard,
        MAX_CACHED_ROOTS.saturating_sub(1),
        MAX_CACHE_BYTES,
    );
    let session = Arc::new(SymbolSession::new());
    let rx = session.subscribe();
    guard.insert(key.clone(), Arc::clone(&session));
    drop(guard);

    let bg = Arc::clone(&session);
    crate::runtime::runtime().spawn(async move {
        let permit = pool.acquire().await;
        if bg.is_cancelled() {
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
                if abandoned {
                    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
                    if guard.get(&key).is_some_and(|cur| Arc::ptr_eq(cur, &bg)) {
                        guard.remove(&key);
                    }
                    bg.finish(true, false);
                } else {
                    bg.finish(truncated, timed_out);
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
) {
    loop {
        let total_bytes: usize = map.values().map(|s| s.stats().1).sum();
        if map.len() <= max_entries && total_bytes <= max_bytes {
            break;
        }
        let oldest = map
            .iter()
            .filter(|(_, s)| !s.has_subscribers())
            .min_by_key(|(_, s)| s.stats().0)
            .map(|(k, _)| k.clone());
        let Some(victim) = oldest else { break };
        if let Some(removed) = map.remove(&victim) {
            removed.cancel();
        }
    }
}
