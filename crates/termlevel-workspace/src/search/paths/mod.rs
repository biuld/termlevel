//! Fast gitignore-aware two-phase (shallow-first) streaming file and directory
//! path search with shared background scanning and locality tie-breaking.

mod scanner;
mod score;
#[cfg(test)]
mod tests;

use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use tokio::sync::mpsc;

use crate::admission::Pool;

use super::types::{PathMatch, PathSearchOptions, PathSearchResults, PathSearchStreamChunk};

pub(crate) use scanner::{cache_entries, invalidate_cache};

const DEFAULT_LIMIT: usize = 50;
const MAX_LIMIT: usize = 200;
const MAX_QUERY_CHARS: usize = 256;
const STREAM_EMIT_INTERVAL: Duration = Duration::from_millis(50);
const SCORE_CHUNK_SIZE: usize = 4_096;
const BLOCKING_OFFLOAD_THRESHOLD: usize = 512;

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

fn sort_hits(hits: &mut [PathMatch]) {
    hits.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.path.len().cmp(&b.path.len()))
            .then_with(|| a.path.cmp(&b.path))
    });
}

fn score_batch(
    batch: &[Arc<scanner::PathEntry>],
    prepared: &score::PreparedPathQuery,
    include_dirs: bool,
    prefer_prefixes: &[String],
) -> Vec<PathMatch> {
    let mut matched = Vec::new();
    for entry in batch {
        if entry.is_dir && !include_dirs {
            continue;
        }
        if let Some((score, ranges)) = prepared.score(&entry.path, entry.is_dir) {
            let boosted = score.saturating_add(locality_boost(&entry.path, prefer_prefixes));
            matched.push(PathMatch {
                path: entry.path.clone(),
                score: boosted,
                ranges,
                is_dir: entry.is_dir,
            });
        }
    }
    matched
}

/// Streams ranked path snapshots incrementally as the shared background scanner
/// discovers entries under `root`. Dropping the returned receiver stops this
/// query immediately without cancelling the shared root scan.
pub(crate) fn query_paths_stream(
    pool: &'static Pool,
    root: String,
    query: String,
    options: PathSearchOptions,
) -> mpsc::UnboundedReceiver<Result<PathSearchStreamChunk, String>> {
    let (tx, rx) = mpsc::unbounded_channel();
    let trimmed = query.trim().to_owned();
    if trimmed.is_empty() {
        let _ = tx.send(Ok(empty_chunk(true)));
        return rx;
    }
    if trimmed.chars().count() > MAX_QUERY_CHARS {
        let _ = tx.send(Err("The search text is too long.".into()));
        return rx;
    }
    let Some(prepared) = score::PreparedPathQuery::new(&trimmed) else {
        let _ = tx.send(Ok(empty_chunk(true)));
        return rx;
    };
    let canonical = match crate::paths::canonical_dir(
        &root,
        |_, _| "The group folder is unavailable.".to_owned(),
        |_| "The group folder is unavailable.".to_owned(),
    ) {
        Ok(dir) => dir,
        Err(err) => {
            let _ = tx.send(Err(err));
            return rx;
        }
    };

    let limit = if options.limit == 0 {
        DEFAULT_LIMIT
    } else {
        (options.limit as usize).min(MAX_LIMIT)
    };
    let include_dirs = options.include_dirs;
    let prefer_prefixes = Arc::new(normalize_prefer_prefixes(&options.prefer_prefixes));
    let prepared = Arc::new(prepared);
    let session = scanner::get_or_start_scan(
        pool,
        canonical,
        options.include_hidden,
        options.include_ignored,
    );

    crate::runtime::runtime().spawn(async move {
        let mut version_rx = session.subscribe();
        let mut cursor = 0usize;
        let mut top_hits: Vec<PathMatch> = Vec::new();
        let mut had_overflow = false;
        let mut emitted_any = false;
        let mut last_emit = Instant::now();
        let mut dirty_matches = false;
        let mut last_emitted_scanned = 0usize;

        loop {
            if tx.is_closed() {
                break;
            }
            let (batch, next_cursor, done, scan_truncated, scan_timed_out) =
                session.read_chunk(cursor, SCORE_CHUNK_SIZE);
            let fetched_full_chunk = batch.len() == SCORE_CHUNK_SIZE;
            cursor = next_cursor;

            if !batch.is_empty() {
                let mut matched = if batch.len() >= BLOCKING_OFFLOAD_THRESHOLD {
                    let q = Arc::clone(&prepared);
                    let prefixes = Arc::clone(&prefer_prefixes);
                    match crate::runtime::spawn_blocking(move || {
                        score_batch(&batch, &q, include_dirs, &prefixes)
                    })
                    .await
                    {
                        Ok(hits) => hits,
                        Err(_) => break,
                    }
                } else {
                    score_batch(&batch, &prepared, include_dirs, &prefer_prefixes)
                };
                if tx.is_closed() {
                    break;
                }
                if !matched.is_empty() {
                    top_hits.append(&mut matched);
                    sort_hits(&mut top_hits);
                    if top_hits.len() > limit {
                        top_hits.truncate(limit);
                        had_overflow = true;
                    }
                    dirty_matches = true;
                }
            }

            let now = Instant::now();
            let progress_tick = cursor > last_emitted_scanned
                && now.duration_since(last_emit) >= STREAM_EMIT_INTERVAL;
            let should_emit = done
                || (!emitted_any && dirty_matches)
                || (dirty_matches && now.duration_since(last_emit) >= STREAM_EMIT_INTERVAL)
                || progress_tick;

            if should_emit {
                let chunk = PathSearchStreamChunk {
                    matches: top_hits.clone(),
                    scanned: cursor as u32,
                    done,
                    truncated: scan_truncated || had_overflow,
                    timed_out: scan_timed_out,
                };
                emitted_any = true;
                dirty_matches = false;
                last_emit = now;
                last_emitted_scanned = cursor;
                if tx.send(Ok(chunk)).is_err() {
                    break;
                }
            }

            if done {
                break;
            }
            // If more buffered entries are already ready in the session, keep draining
            // chunks cooperatively without waiting for a new watcher notification.
            if fetched_full_chunk {
                tokio::task::yield_now().await;
                continue;
            }

            if dirty_matches || cursor > last_emitted_scanned {
                let wait = STREAM_EMIT_INTERVAL.saturating_sub(last_emit.elapsed());
                tokio::select! {
                    biased;
                    () = tx.closed() => break,
                    () = tokio::time::sleep(wait) => {}
                    res = version_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                    }
                }
            } else {
                tokio::select! {
                    biased;
                    () = tx.closed() => break,
                    res = version_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                    }
                }
            }
        }
    });

    rx
}

/// Unary path search built on top of the shared incremental background scanner.
pub(crate) async fn query_paths_async(
    pool: &'static Pool,
    root: String,
    query: String,
    options: PathSearchOptions,
) -> Result<PathSearchResults, String> {
    let mut rx = query_paths_stream(pool, root, query, options);
    let mut latest = empty_results();
    while let Some(item) = rx.recv().await {
        let chunk = item?;
        latest = PathSearchResults {
            matches: chunk.matches,
            scanned: chunk.scanned,
            truncated: chunk.truncated,
            timed_out: chunk.timed_out,
        };
        if chunk.done {
            break;
        }
    }
    Ok(latest)
}

fn empty_chunk(done: bool) -> PathSearchStreamChunk {
    PathSearchStreamChunk {
        matches: Vec::new(),
        scanned: 0,
        done,
        truncated: false,
        timed_out: false,
    }
}

fn empty_results() -> PathSearchResults {
    PathSearchResults {
        matches: Vec::new(),
        scanned: 0,
        truncated: false,
        timed_out: false,
    }
}
