//! `FileSearchService` gRPC calls (content unary/streaming and path unary/streaming).

mod paths;
mod symbols;

use super::run_async_on;
use crate::{
    core_client::{host_client, shared_runtime, transport::file_search_client},
    search::types::{SearchMatch, SearchOptions, SearchRange, SearchResults, SearchStreamChunk},
};
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU32, Ordering},
    },
};
use termlevel_protocol::pb::{FileSearchMatch, FileSearchOptions, FileSearchRequest};
use tokio::{
    sync::{Mutex as AsyncMutex, mpsc},
    task::AbortHandle,
};

pub(crate) use paths::{
    await_path_query, cancel_path_query, cancel_path_stream, next_path_stream_chunk, query_paths,
    start_path_query, start_path_stream,
};
pub(crate) use symbols::{
    cancel_symbol_stream, file_symbols, next_symbol_stream_chunk, start_symbol_stream,
};

type StreamRx = Arc<AsyncMutex<mpsc::UnboundedReceiver<Result<SearchStreamChunk, String>>>>;

struct StreamEntry {
    rx: StreamRx,
    abort: AbortHandle,
}

static NEXT_ID: AtomicU32 = AtomicU32::new(1);
static STREAMS: OnceLock<Mutex<HashMap<u32, StreamEntry>>> = OnceLock::new();

pub(super) fn next_handle_id() -> u32 {
    NEXT_ID.fetch_add(1, Ordering::Relaxed)
}

fn streams() -> &'static Mutex<HashMap<u32, StreamEntry>> {
    STREAMS.get_or_init(Default::default)
}

fn to_pb_options(options: SearchOptions) -> FileSearchOptions {
    FileSearchOptions {
        regex: options.regex,
        case_sensitive: options.case_sensitive,
        whole_word: options.whole_word,
        include_hidden: options.include_hidden,
        include_ignored: options.include_ignored,
        include_globs: options.include_globs.unwrap_or_default(),
        exclude_globs: options.exclude_globs.unwrap_or_default(),
        max_matches: options.max_matches.unwrap_or(0),
        max_files: options.max_files.unwrap_or(0),
        timeout_ms: options.timeout_ms.unwrap_or(0),
    }
}

fn from_pb_match(m: FileSearchMatch) -> SearchMatch {
    SearchMatch {
        path: m.path,
        line: m.line,
        column: m.column,
        text: m.text,
        ranges: m
            .ranges
            .into_iter()
            .map(|r| SearchRange {
                start: r.start,
                end: r.end,
            })
            .collect(),
    }
}

pub(crate) async fn query(
    root: String,
    query: String,
    options: SearchOptions,
    host_id: Option<String>,
) -> Result<SearchResults, String> {
    run_async_on(host_id, move |ch, _| async move {
        let resp = file_search_client(ch)
            .query(FileSearchRequest {
                root,
                query,
                options: Some(to_pb_options(options)),
            })
            .await
            .map_err(|e| e.message().to_owned())?
            .into_inner();
        Ok(SearchResults {
            matches: resp.matches.into_iter().map(from_pb_match).collect(),
            files: resp.files,
            truncated: resp.truncated,
            timed_out: resp.timed_out,
        })
    })
    .await
}

pub(crate) fn start_stream(
    root: String,
    query: String,
    options: SearchOptions,
    host_id: Option<String>,
) -> u32 {
    let id = next_handle_id();
    let (tx, rx) = mpsc::unbounded_channel();
    let handle = shared_runtime().spawn(async move {
        let cli = match host_client(host_id.as_deref()) {
            Ok(cli) => cli,
            Err(err) => {
                let _ = tx.send(Err(err));
                return;
            }
        };
        let (ch, _) = match cli.workspace_channel_async().await {
            Ok(pair) => pair,
            Err(err) => {
                let _ = tx.send(Err(err));
                return;
            }
        };
        let resp = file_search_client(ch)
            .query_stream(FileSearchRequest {
                root,
                query,
                options: Some(to_pb_options(options)),
            })
            .await;
        let mut stream = match resp {
            Ok(res) => res.into_inner(),
            Err(err) => {
                let _ = tx.send(Err(err.message().to_owned()));
                return;
            }
        };
        loop {
            match stream.message().await {
                Ok(Some(chunk)) => {
                    let done = chunk.done;
                    let mapped = SearchStreamChunk {
                        matches: chunk.matches.into_iter().map(from_pb_match).collect(),
                        done,
                        files: chunk.files,
                        truncated: chunk.truncated,
                        timed_out: chunk.timed_out,
                    };
                    if tx.send(Ok(mapped)).is_err() || done {
                        break;
                    }
                }
                Ok(None) => {
                    let _ = tx.send(Ok(SearchStreamChunk {
                        matches: Vec::new(),
                        done: true,
                        files: 0,
                        truncated: false,
                        timed_out: false,
                    }));
                    break;
                }
                Err(err) => {
                    let _ = tx.send(Err(err.message().to_owned()));
                    break;
                }
            }
        }
    });
    streams().lock().unwrap_or_else(|e| e.into_inner()).insert(
        id,
        StreamEntry {
            rx: Arc::new(AsyncMutex::new(rx)),
            abort: handle.abort_handle(),
        },
    );
    id
}

pub(crate) async fn next_stream_chunk(id: u32) -> Result<SearchStreamChunk, String> {
    let rx = {
        let guard = streams().lock().unwrap_or_else(|e| e.into_inner());
        guard.get(&id).map(|entry| Arc::clone(&entry.rx))
    };
    let Some(rx) = rx else {
        return Ok(SearchStreamChunk {
            matches: Vec::new(),
            done: true,
            files: 0,
            truncated: false,
            timed_out: false,
        });
    };

    let mut locked = rx.lock().await;
    let first = match locked.recv().await {
        Some(Ok(chunk)) => chunk,
        Some(Err(err)) => {
            drop(locked);
            cancel_stream(id);
            return Err(err);
        }
        None => {
            drop(locked);
            cancel_stream(id);
            return Ok(SearchStreamChunk {
                matches: Vec::new(),
                done: true,
                files: 0,
                truncated: false,
                timed_out: false,
            });
        }
    };

    let mut merged = first;
    while !merged.done {
        match locked.try_recv() {
            Ok(Ok(mut next)) => {
                merged.matches.append(&mut next.matches);
                if next.done {
                    merged.done = true;
                    merged.files = next.files;
                    merged.truncated = next.truncated;
                    merged.timed_out = next.timed_out;
                    break;
                }
            }
            Ok(Err(err)) => {
                drop(locked);
                cancel_stream(id);
                return Err(err);
            }
            Err(_) => break,
        }
    }
    drop(locked);
    if merged.done {
        streams()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
    }
    Ok(merged)
}

pub(crate) fn cancel_stream(id: u32) {
    if let Some(entry) = streams()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id)
    {
        entry.abort.abort();
    }
}
