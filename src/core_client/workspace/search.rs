//! `FileSearchService` gRPC calls (unary, streaming, and cancelable handles).

use super::run_async_on;
use crate::{
    core_client::{host_client, shared_runtime, transport::file_search_client},
    search::types::{
        PathMatch, PathSearchOptions, PathSearchResults, SearchMatch, SearchOptions, SearchRange,
        SearchResults, SearchStreamChunk,
    },
};
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU32, Ordering},
    },
};
use termlevel_protocol::pb::{
    FilePathSearchOptions, FilePathSearchRequest, FileSearchMatch, FileSearchOptions,
    FileSearchRequest,
};
use tokio::{
    sync::{Mutex as AsyncMutex, mpsc, oneshot},
    task::AbortHandle,
};

type StreamRx = Arc<AsyncMutex<mpsc::UnboundedReceiver<Result<SearchStreamChunk, String>>>>;
type PathQueryRx = Arc<AsyncMutex<Option<oneshot::Receiver<Result<PathSearchResults, String>>>>>;

struct StreamEntry {
    rx: StreamRx,
    abort: AbortHandle,
}

struct PathQueryEntry {
    rx: PathQueryRx,
    abort: AbortHandle,
}

static NEXT_ID: AtomicU32 = AtomicU32::new(1);
static STREAMS: OnceLock<Mutex<HashMap<u32, StreamEntry>>> = OnceLock::new();
static PATH_QUERIES: OnceLock<Mutex<HashMap<u32, PathQueryEntry>>> = OnceLock::new();

fn streams() -> &'static Mutex<HashMap<u32, StreamEntry>> {
    STREAMS.get_or_init(Default::default)
}

fn path_queries() -> &'static Mutex<HashMap<u32, PathQueryEntry>> {
    PATH_QUERIES.get_or_init(Default::default)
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
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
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

pub(crate) async fn query_paths(
    root: String,
    query: String,
    options: PathSearchOptions,
    host_id: Option<String>,
) -> Result<PathSearchResults, String> {
    run_async_on(host_id, move |ch, _| async move {
        let resp = file_search_client(ch)
            .query_paths(FilePathSearchRequest {
                root,
                query,
                options: Some(FilePathSearchOptions {
                    include_hidden: options.include_hidden,
                    include_ignored: options.include_ignored,
                    limit: options.limit.unwrap_or(0),
                    include_dirs: options.include_dirs.unwrap_or(false),
                    prefer_prefixes: options.prefer_prefixes.unwrap_or_default(),
                }),
            })
            .await
            .map_err(|e| e.message().to_owned())?
            .into_inner();
        Ok(PathSearchResults {
            matches: resp
                .matches
                .into_iter()
                .map(|m| PathMatch {
                    path: m.path,
                    score: m.score,
                    ranges: m
                        .ranges
                        .into_iter()
                        .map(|r| SearchRange {
                            start: r.start,
                            end: r.end,
                        })
                        .collect(),
                    is_dir: m.is_dir,
                })
                .collect(),
            scanned: resp.scanned,
            truncated: resp.truncated,
            timed_out: resp.timed_out,
        })
    })
    .await
}

pub(crate) fn start_path_query(
    root: String,
    query: String,
    options: PathSearchOptions,
    host_id: Option<String>,
) -> u32 {
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = oneshot::channel();
    let handle = shared_runtime().spawn(async move {
        let result = query_paths(root, query, options, host_id).await;
        let _ = tx.send(result);
    });
    path_queries()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(
            id,
            PathQueryEntry {
                rx: Arc::new(AsyncMutex::new(Some(rx))),
                abort: handle.abort_handle(),
            },
        );
    id
}

pub(crate) async fn await_path_query(id: u32) -> Result<PathSearchResults, String> {
    let rx = {
        let guard = path_queries().lock().unwrap_or_else(|e| e.into_inner());
        guard.get(&id).map(|entry| Arc::clone(&entry.rx))
    };
    let Some(rx) = rx else {
        return Ok(PathSearchResults {
            matches: Vec::new(),
            scanned: 0,
            truncated: false,
            timed_out: false,
        });
    };
    let receiver = rx.lock().await.take();
    let result = match receiver {
        Some(oneshot) => match oneshot.await {
            Ok(res) => res,
            Err(_) => Ok(PathSearchResults {
                matches: Vec::new(),
                scanned: 0,
                truncated: false,
                timed_out: false,
            }),
        },
        None => Ok(PathSearchResults {
            matches: Vec::new(),
            scanned: 0,
            truncated: false,
            timed_out: false,
        }),
    };
    path_queries()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id);
    result
}

pub(crate) fn cancel_path_query(id: u32) {
    if let Some(entry) = path_queries()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id)
    {
        entry.abort.abort();
    }
}
