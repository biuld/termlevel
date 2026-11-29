//! `FileSearchService` path search RPCs (unary, cancelable, and streaming with fallback).

use super::{super::run_async_on, next_handle_id};
use crate::{
    core_client::{host_client, shared_runtime, transport::file_search_client},
    search::types::{
        PathMatch, PathSearchOptions, PathSearchResults, PathSearchStreamChunk, SearchRange,
    },
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
};
use termlevel_protocol::pb::{FilePathMatch, FilePathSearchOptions, FilePathSearchRequest};
use tokio::{
    sync::{Mutex as AsyncMutex, mpsc, oneshot},
    task::AbortHandle,
};

type PathStreamRx = Arc<AsyncMutex<mpsc::UnboundedReceiver<Result<PathSearchStreamChunk, String>>>>;
type PathQueryRx = Arc<AsyncMutex<Option<oneshot::Receiver<Result<PathSearchResults, String>>>>>;

struct PathStreamEntry {
    rx: PathStreamRx,
    abort: AbortHandle,
}

struct PathQueryEntry {
    rx: PathQueryRx,
    abort: AbortHandle,
}

static PATH_STREAMS: OnceLock<Mutex<HashMap<u32, PathStreamEntry>>> = OnceLock::new();
static PATH_QUERIES: OnceLock<Mutex<HashMap<u32, PathQueryEntry>>> = OnceLock::new();

fn path_streams() -> &'static Mutex<HashMap<u32, PathStreamEntry>> {
    PATH_STREAMS.get_or_init(Default::default)
}

fn path_queries() -> &'static Mutex<HashMap<u32, PathQueryEntry>> {
    PATH_QUERIES.get_or_init(Default::default)
}

fn to_pb_path_options(options: PathSearchOptions) -> FilePathSearchOptions {
    FilePathSearchOptions {
        include_hidden: options.include_hidden,
        include_ignored: options.include_ignored,
        limit: options.limit.unwrap_or(0),
        include_dirs: options.include_dirs.unwrap_or(false),
        prefer_prefixes: options.prefer_prefixes.unwrap_or_default(),
    }
}

fn from_pb_path_match(m: FilePathMatch) -> PathMatch {
    PathMatch {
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
                options: Some(to_pb_path_options(options)),
            })
            .await
            .map_err(|e| e.message().to_owned())?
            .into_inner();
        Ok(PathSearchResults {
            matches: resp.matches.into_iter().map(from_pb_path_match).collect(),
            scanned: resp.scanned,
            truncated: resp.truncated,
            timed_out: resp.timed_out,
        })
    })
    .await
}

pub(crate) fn start_path_stream(
    root: String,
    query: String,
    options: PathSearchOptions,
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
        let req = FilePathSearchRequest {
            root,
            query,
            options: Some(to_pb_path_options(options)),
        };
        match file_search_client(ch.clone())
            .query_paths_stream(req.clone())
            .await
        {
            Ok(res) => {
                let mut stream = res.into_inner();
                loop {
                    match stream.message().await {
                        Ok(Some(chunk)) => {
                            let done = chunk.done;
                            let mapped = PathSearchStreamChunk {
                                matches: chunk
                                    .matches
                                    .into_iter()
                                    .map(from_pb_path_match)
                                    .collect(),
                                scanned: chunk.scanned,
                                done,
                                truncated: chunk.truncated,
                                timed_out: chunk.timed_out,
                            };
                            if tx.send(Ok(mapped)).is_err() || done {
                                break;
                            }
                        }
                        Ok(None) => {
                            let _ = tx.send(Ok(done_path_chunk()));
                            break;
                        }
                        Err(err) => {
                            let _ = tx.send(Err(err.message().to_owned()));
                            break;
                        }
                    }
                }
            }
            Err(err) if err.code() == tonic::Code::Unimplemented => {
                match file_search_client(ch).query_paths(req).await {
                    Ok(resp) => {
                        let inner = resp.into_inner();
                        let _ = tx.send(Ok(PathSearchStreamChunk {
                            matches: inner.matches.into_iter().map(from_pb_path_match).collect(),
                            scanned: inner.scanned,
                            done: true,
                            truncated: inner.truncated,
                            timed_out: inner.timed_out,
                        }));
                    }
                    Err(e) => {
                        let _ = tx.send(Err(e.message().to_owned()));
                    }
                }
            }
            Err(err) => {
                let _ = tx.send(Err(err.message().to_owned()));
            }
        }
    });
    path_streams()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(
            id,
            PathStreamEntry {
                rx: Arc::new(AsyncMutex::new(rx)),
                abort: handle.abort_handle(),
            },
        );
    id
}

pub(crate) async fn next_path_stream_chunk(id: u32) -> Result<PathSearchStreamChunk, String> {
    let rx = {
        let guard = path_streams().lock().unwrap_or_else(|e| e.into_inner());
        guard.get(&id).map(|entry| Arc::clone(&entry.rx))
    };
    let Some(rx) = rx else {
        return Ok(done_path_chunk());
    };
    let mut locked = rx.lock().await;
    let mut latest = match locked.recv().await {
        Some(Ok(chunk)) => chunk,
        Some(Err(err)) => {
            drop(locked);
            cancel_path_stream(id);
            return Err(err);
        }
        None => {
            drop(locked);
            cancel_path_stream(id);
            return Ok(done_path_chunk());
        }
    };
    while !latest.done {
        match locked.try_recv() {
            Ok(Ok(next)) => latest = next,
            Ok(Err(err)) => {
                drop(locked);
                cancel_path_stream(id);
                return Err(err);
            }
            Err(_) => break,
        }
    }
    drop(locked);
    if latest.done {
        path_streams()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
    }
    Ok(latest)
}

pub(crate) fn cancel_path_stream(id: u32) {
    if let Some(entry) = path_streams()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id)
    {
        entry.abort.abort();
    }
}

pub(crate) fn start_path_query(
    root: String,
    query: String,
    options: PathSearchOptions,
    host_id: Option<String>,
) -> u32 {
    let id = next_handle_id();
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
        return Ok(empty_path_results());
    };
    let receiver = rx.lock().await.take();
    let result = match receiver {
        Some(oneshot) => match oneshot.await {
            Ok(res) => res,
            Err(_) => Ok(empty_path_results()),
        },
        None => Ok(empty_path_results()),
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

fn done_path_chunk() -> PathSearchStreamChunk {
    PathSearchStreamChunk {
        matches: Vec::new(),
        scanned: 0,
        done: true,
        truncated: false,
        timed_out: false,
    }
}

fn empty_path_results() -> PathSearchResults {
    PathSearchResults {
        matches: Vec::new(),
        scanned: 0,
        truncated: false,
        timed_out: false,
    }
}
