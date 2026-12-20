//! Two-phase shallow-first parallel filesystem walker and file reader for
//! incremental tree-sitter symbol indexing.

use std::{
    ffi::OsStr,
    fs::{self, File},
    io::Read,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use ignore::{WalkBuilder, WalkState};

use super::{
    super::{extract::extract_file, languages::SupportedLanguage, types::FileSymbol},
    IndexedFile, SymbolSession,
};

pub(super) const MAX_INDEXED_FILES: usize = 50_000;
const MAX_FILE_BYTES: u64 = 512 * 1024;
const SHALLOW_DEPTH: usize = 3;
const SAFETY_TIMEOUT: Duration = Duration::from_secs(45);
const UNSUBSCRIBED_GRACE_MS: u64 = 2_500;
const MAX_WALK_THREADS: usize = 4;
const FLUSH_BATCH_SIZE: usize = 32;

pub(crate) fn read_and_extract(path: &Path, lang: SupportedLanguage) -> Option<Vec<FileSymbol>> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    let mut file = File::open(path).ok()?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.by_ref()
        .take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.is_empty()
        || bytes.len() as u64 > MAX_FILE_BYTES
        || bytes.iter().take(8192).any(|&b| b == 0)
    {
        return None;
    }
    let text = std::str::from_utf8(&bytes).ok()?;
    Some(extract_file(lang, text))
}

pub(super) fn run_two_phase_index(
    root: &Path,
    include_hidden: bool,
    include_ignored: bool,
    session: &SymbolSession,
) -> (bool, bool, bool) {
    let start = Instant::now();
    let deadline = start + SAFETY_TIMEOUT;
    let count = Arc::new(AtomicUsize::new(0));
    let truncated = Arc::new(AtomicBool::new(false));
    let timed_out = Arc::new(AtomicBool::new(false));
    let abandoned = Arc::new(AtomicBool::new(false));
    let unsub_since_ms = Arc::new(AtomicU64::new(0));

    run_walk_phase(
        root,
        include_hidden,
        include_ignored,
        Some(SHALLOW_DEPTH),
        0,
        start,
        deadline,
        session,
        &count,
        &truncated,
        &timed_out,
        &abandoned,
        &unsub_since_ms,
    );

    if !session.is_cancelled()
        && !truncated.load(Ordering::Acquire)
        && !timed_out.load(Ordering::Acquire)
        && !abandoned.load(Ordering::Acquire)
    {
        run_walk_phase(
            root,
            include_hidden,
            include_ignored,
            None,
            SHALLOW_DEPTH,
            start,
            deadline,
            session,
            &count,
            &truncated,
            &timed_out,
            &abandoned,
            &unsub_since_ms,
        );
    }

    (
        truncated.load(Ordering::Acquire),
        timed_out.load(Ordering::Acquire),
        abandoned.load(Ordering::Acquire),
    )
}

#[allow(clippy::too_many_arguments)]
fn run_walk_phase(
    root: &Path,
    include_hidden: bool,
    include_ignored: bool,
    max_depth: Option<usize>,
    min_depth_exclusive: usize,
    start: Instant,
    deadline: Instant,
    session: &SymbolSession,
    count: &Arc<AtomicUsize>,
    truncated: &Arc<AtomicBool>,
    timed_out: &Arc<AtomicBool>,
    abandoned: &Arc<AtomicBool>,
    unsub_since_ms: &Arc<AtomicU64>,
) {
    let threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2)
        .min(MAX_WALK_THREADS);
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(!include_hidden)
        .git_ignore(!include_ignored)
        .git_global(!include_ignored)
        .git_exclude(!include_ignored)
        .ignore(!include_ignored)
        .parents(!include_ignored)
        .require_git(false)
        .follow_links(false)
        .threads(threads)
        .filter_entry(|entry| entry.depth() == 0 || entry.file_name() != OsStr::new(".git"));
    if let Some(depth) = max_depth {
        builder.max_depth(Some(depth));
    }

    let walker = builder.build_parallel();
    walker.run(|| {
        struct BatchFlusher<'a> {
            session: &'a SymbolSession,
            truncated: Arc<AtomicBool>,
            batch: Vec<Arc<IndexedFile>>,
        }
        impl Drop for BatchFlusher<'_> {
            fn drop(&mut self) {
                if !self.batch.is_empty()
                    && self.session.append_batch(std::mem::take(&mut self.batch))
                {
                    self.truncated.store(true, Ordering::Release);
                }
            }
        }

        let count = Arc::clone(count);
        let truncated = Arc::clone(truncated);
        let timed_out = Arc::clone(timed_out);
        let abandoned = Arc::clone(abandoned);
        let unsub_since_ms = Arc::clone(unsub_since_ms);
        let mut flusher = BatchFlusher {
            session,
            truncated: Arc::clone(&truncated),
            batch: Vec::with_capacity(FLUSH_BATCH_SIZE),
        };

        Box::new(move |result| {
            if session.is_cancelled() || truncated.load(Ordering::Acquire) {
                return WalkState::Quit;
            }
            if !session.has_subscribers() {
                let elapsed = start.elapsed().as_millis().max(1) as u64;
                let prev = unsub_since_ms.compare_exchange(
                    0,
                    elapsed,
                    Ordering::AcqRel,
                    Ordering::Acquire,
                );
                let since = match prev {
                    Ok(_) => elapsed,
                    Err(existing) => existing,
                };
                if elapsed.saturating_sub(since) >= UNSUBSCRIBED_GRACE_MS {
                    abandoned.store(true, Ordering::Release);
                    return WalkState::Quit;
                }
            } else if unsub_since_ms.load(Ordering::Acquire) != 0 {
                unsub_since_ms.store(0, Ordering::Release);
            }
            if Instant::now() >= deadline {
                timed_out.store(true, Ordering::Release);
                return WalkState::Quit;
            }
            let Ok(entry) = result else {
                return WalkState::Continue;
            };
            if entry.depth() == 0 || entry.depth() <= min_depth_exclusive {
                return WalkState::Continue;
            }
            if !entry.file_type().is_some_and(|ft| ft.is_file()) {
                return WalkState::Continue;
            }
            let path = entry.path();
            let Some(lang) = SupportedLanguage::from_path(path) else {
                return WalkState::Continue;
            };
            let prev = count.fetch_add(1, Ordering::Relaxed);
            if prev >= MAX_INDEXED_FILES {
                truncated.store(true, Ordering::Release);
                return WalkState::Quit;
            }
            let Some(symbols) = read_and_extract(path, lang) else {
                return WalkState::Continue;
            };
            if !symbols.is_empty() {
                let rel = path
                    .strip_prefix(root)
                    .unwrap_or(path)
                    .to_string_lossy()
                    .replace('\\', "/");
                flusher
                    .batch
                    .push(Arc::new(IndexedFile { path: rel, symbols }));
                if flusher.batch.len() >= FLUSH_BATCH_SIZE
                    && flusher
                        .session
                        .append_batch(std::mem::take(&mut flusher.batch))
                {
                    truncated.store(true, Ordering::Release);
                    return WalkState::Quit;
                }
            }
            WalkState::Continue
        })
    });
}
