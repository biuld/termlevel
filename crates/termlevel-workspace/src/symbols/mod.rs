//! Workspace symbol indexing and Search Everywhere symbol streaming powered by
//! `tree-sitter` definition queries.

mod extract;
mod index;
mod languages;
mod score;
pub mod types;

#[cfg(test)]
mod tests;

use std::{
    fs::File,
    io::Read,
    path::{Component, Path},
    sync::Arc,
    time::{Duration, Instant},
};

use tokio::sync::mpsc;

use crate::{
    admission::Pool,
    paths::{canonical_dir, within},
};

pub use types::{
    FileSymbol, SymbolKind, SymbolMatch, SymbolSearchOptions, SymbolSearchStreamChunk,
};

const SLOTS: usize = 2;
const DEFAULT_LIMIT: usize = 50;
const MAX_LIMIT: usize = 200;
const MAX_QUERY_CHARS: usize = 256;
const MAX_SINGLE_FILE_BYTES: u64 = 512 * 1024;
const STREAM_EMIT_INTERVAL: Duration = Duration::from_millis(50);
const SCORE_CHUNK_FILES: usize = 256;
const BLOCKING_OFFLOAD_FILES: usize = 64;

static SYMBOL_POOL: Pool = Pool::new(SLOTS);

pub(crate) fn diagnostics() -> ((u32, u32), u32) {
    (SYMBOL_POOL.stats(), index::cache_entries() as u32)
}

pub(crate) fn invalidate_cache(root: Option<&Path>) {
    index::invalidate_cache(root);
}

pub(crate) fn invalidate_file(file: &Path) {
    index::invalidate_file(file);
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

fn sort_symbol_matches(hits: &mut [SymbolMatch]) {
    hits.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.name.len().cmp(&b.name.len()))
            .then_with(|| a.path.cmp(&b.path))
            .then_with(|| a.line.cmp(&b.line))
    });
}

fn extract_single_file(root: &str, relative: &str) -> Result<Vec<FileSymbol>, String> {
    if relative.is_empty() {
        return Ok(Vec::new());
    }
    let rel_path = Path::new(relative);
    if rel_path.is_absolute()
        || rel_path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("Path must stay inside the root folder.".to_owned());
    }
    let Some(lang) = languages::SupportedLanguage::from_path(rel_path) else {
        return Ok(Vec::new());
    };
    let root_path = canonical_dir(
        root,
        |_, _| "The root folder is unavailable.".to_owned(),
        |_| "The root folder is not a directory.".to_owned(),
    )?;
    let full = root_path.join(rel_path);
    let canonical = full
        .canonicalize()
        .map_err(|_| "The file is unavailable.".to_owned())?;
    if !within(&root_path, &canonical) {
        return Err("Path must stay inside the root folder.".to_owned());
    }
    let meta = std::fs::metadata(&canonical).map_err(|_| "The file is unavailable.".to_owned())?;
    if !meta.is_file() || meta.len() > MAX_SINGLE_FILE_BYTES {
        return Ok(Vec::new());
    }
    let mut file = File::open(&canonical).map_err(|_| "The file is unavailable.".to_owned())?;
    let mut buf = Vec::with_capacity(meta.len() as usize);
    file.by_ref()
        .take(MAX_SINGLE_FILE_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|_| "Could not read file.".to_owned())?;
    if buf.len() as u64 > MAX_SINGLE_FILE_BYTES || buf.iter().take(4096).any(|b| *b == 0) {
        return Ok(Vec::new());
    }
    let Ok(source) = String::from_utf8(buf) else {
        return Ok(Vec::new());
    };
    Ok(extract::extract_file(lang, &source))
}

/// Workspace symbol search entry point.
pub struct Symbols;

impl Symbols {
    /// Extract tree-sitter symbol definitions and line ranges for a single file under `root`.
    pub async fn file_symbols(root: String, path: String) -> Result<Vec<FileSymbol>, String> {
        crate::runtime::spawn_blocking(move || extract_single_file(&root, &path))
            .await
            .map_err(|_| "Symbol extraction task failed.".to_owned())?
    }

    /// Streams incremental ranked Top-K symbol matches under `root`.
    /// Dropping the returned receiver cancels the subscription promptly.
    pub fn query_symbols_stream(
        root: String,
        query: String,
        options: SymbolSearchOptions,
    ) -> mpsc::UnboundedReceiver<Result<SymbolSearchStreamChunk, String>> {
        let (tx, rx) = mpsc::unbounded_channel();
        crate::runtime::runtime().spawn(async move {
            let trimmed = query.trim().to_owned();
            if trimmed.is_empty() {
                let _ = tx.send(Ok(SymbolSearchStreamChunk {
                    matches: Vec::new(),
                    scanned: 0,
                    done: true,
                    truncated: false,
                    timed_out: false,
                }));
                return;
            }
            if trimmed.chars().count() > MAX_QUERY_CHARS {
                let _ = tx.send(Err("The search query is too long.".to_owned()));
                return;
            }
            let root_path = match canonical_dir(
                &root,
                |_, _| "The search folder is unavailable.".to_owned(),
                |_| "The search folder is not a directory.".to_owned(),
            ) {
                Ok(p) => p,
                Err(err) => {
                    let _ = tx.send(Err(err));
                    return;
                }
            };

            let limit = if options.limit == 0 {
                DEFAULT_LIMIT
            } else {
                (options.limit as usize).clamp(1, MAX_LIMIT)
            };
            let prefixes = normalize_prefer_prefixes(&options.prefer_prefixes);
            let Some(prepared) = score::PreparedSymbolQuery::new(&trimmed, prefixes) else {
                let _ = tx.send(Ok(SymbolSearchStreamChunk {
                    matches: Vec::new(),
                    scanned: 0,
                    done: true,
                    truncated: false,
                    timed_out: false,
                }));
                return;
            };
            let prepared = Arc::new(prepared);
            let (session, mut version_rx) = index::get_or_start_session(
                root_path,
                options.include_hidden,
                options.include_ignored,
                &SYMBOL_POOL,
            );

            let mut cursor = 0usize;
            let mut hits: Vec<SymbolMatch> = Vec::new();
            let mut last_emit = Instant::now() - STREAM_EMIT_INTERVAL;
            let mut last_sent_scanned = 0usize;
            let mut dirty = false;

            loop {
                if tx.is_closed() {
                    break;
                }
                let (new_files, next_cursor, done, truncated, timed_out) =
                    session.read_chunk(cursor, SCORE_CHUNK_FILES);
                let fetched_full_chunk = new_files.len() == SCORE_CHUNK_FILES;
                cursor = next_cursor;

                if !new_files.is_empty() {
                    let mut batch_hits = if new_files.len() >= BLOCKING_OFFLOAD_FILES {
                        let q = Arc::clone(&prepared);
                        match crate::runtime::spawn_blocking(move || {
                            score_symbol_files(&new_files, &q)
                        })
                        .await
                        {
                            Ok(found) => found,
                            Err(_) => break,
                        }
                    } else {
                        score_symbol_files(&new_files, &prepared)
                    };
                    if tx.is_closed() {
                        break;
                    }
                    if !batch_hits.is_empty() {
                        hits.append(&mut batch_hits);
                        dirty = true;
                    }
                }

                if dirty && hits.len() > limit * 3 {
                    sort_symbol_matches(&mut hits);
                    hits.truncate(limit);
                }

                let now = Instant::now();
                let should_emit = done
                    || (dirty && now.duration_since(last_emit) >= STREAM_EMIT_INTERVAL)
                    || (cursor != last_sent_scanned
                        && now.duration_since(last_emit) >= Duration::from_millis(120));

                if should_emit {
                    if dirty {
                        sort_symbol_matches(&mut hits);
                        hits.truncate(limit);
                        dirty = false;
                    }
                    last_emit = now;
                    last_sent_scanned = cursor;
                    let chunk = SymbolSearchStreamChunk {
                        matches: hits.clone(),
                        scanned: cursor as u32,
                        done,
                        truncated,
                        timed_out,
                    };
                    if tx.send(Ok(chunk)).is_err() || done {
                        break;
                    }
                }

                if fetched_full_chunk {
                    tokio::task::yield_now().await;
                    continue;
                }

                if dirty {
                    let wait = STREAM_EMIT_INTERVAL.saturating_sub(last_emit.elapsed());
                    tokio::select! {
                        biased;
                        () = tx.closed() => break,
                        () = tokio::time::sleep(wait) => {}
                        changed = version_rx.changed() => {
                            if changed.is_err() {
                                break;
                            }
                        }
                    }
                } else {
                    tokio::select! {
                        biased;
                        () = tx.closed() => break,
                        changed = version_rx.changed() => {
                            if changed.is_err() {
                                break;
                            }
                        }
                    }
                }
            }
        });
        rx
    }
}

fn score_symbol_files(
    files: &[Arc<index::IndexedFile>],
    prepared: &score::PreparedSymbolQuery,
) -> Vec<SymbolMatch> {
    let mut out = Vec::new();
    for file in files {
        for sym in &file.symbols {
            if let Some((sym_score, ranges)) = prepared.score(sym, &file.path) {
                out.push(SymbolMatch {
                    name: sym.name.clone(),
                    kind: sym.kind.as_str().to_owned(),
                    path: file.path.clone(),
                    line: sym.line,
                    column: sym.column,
                    end_column: sym.end_column,
                    container: sym.container.clone().unwrap_or_default(),
                    score: sym_score,
                    ranges,
                });
            }
        }
    }
    out
}
