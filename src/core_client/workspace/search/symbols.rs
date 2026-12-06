//! `FileSearchService` streaming workspace symbol search RPCs.

use super::next_handle_id;
use crate::{
    core_client::{
        host_client, shared_runtime, transport::file_search_client, workspace::run_async_on,
    },
    search::types::{
        FileSymbolSpan, SearchRange, SymbolMatch, SymbolSearchOptions, SymbolSearchStreamChunk,
    },
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
};
use termlevel_protocol::pb::{
    FileSymbolsRequest as PbFileSymbolsRequest, SymbolMatch as PbSymbolMatch,
    SymbolSearchOptions as PbSymbolSearchOptions, SymbolSearchRequest as PbSymbolSearchRequest,
};
use tokio::{
    sync::{Mutex as AsyncMutex, mpsc},
    task::AbortHandle,
};

type SymbolStreamRx =
    Arc<AsyncMutex<mpsc::UnboundedReceiver<Result<SymbolSearchStreamChunk, String>>>>;

struct SymbolStreamEntry {
    rx: SymbolStreamRx,
    abort: AbortHandle,
}

static SYMBOL_STREAMS: OnceLock<Mutex<HashMap<u32, SymbolStreamEntry>>> = OnceLock::new();

fn symbol_streams() -> &'static Mutex<HashMap<u32, SymbolStreamEntry>> {
    SYMBOL_STREAMS.get_or_init(Default::default)
}

fn to_pb_symbol_options(options: SymbolSearchOptions) -> PbSymbolSearchOptions {
    PbSymbolSearchOptions {
        include_hidden: options.include_hidden,
        include_ignored: options.include_ignored,
        limit: options.limit.unwrap_or(0),
        prefer_prefixes: options.prefer_prefixes.unwrap_or_default(),
    }
}

fn from_pb_symbol_match(m: PbSymbolMatch) -> SymbolMatch {
    SymbolMatch {
        name: m.name,
        kind: m.kind,
        path: m.path,
        line: m.line,
        column: m.column,
        end_column: m.end_column,
        container: m.container,
        score: m.score,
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

pub(crate) fn start_symbol_stream(
    root: String,
    query: String,
    options: SymbolSearchOptions,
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
        let req = PbSymbolSearchRequest {
            root,
            query,
            options: Some(to_pb_symbol_options(options)),
        };
        match file_search_client(ch).query_symbols_stream(req).await {
            Ok(res) => {
                let mut stream = res.into_inner();
                loop {
                    match stream.message().await {
                        Ok(Some(chunk)) => {
                            let done = chunk.done;
                            let mapped = SymbolSearchStreamChunk {
                                matches: chunk
                                    .matches
                                    .into_iter()
                                    .map(from_pb_symbol_match)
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
                            let _ = tx.send(Ok(done_symbol_chunk()));
                            break;
                        }
                        Err(err) => {
                            let _ = tx.send(Err(err.message().to_owned()));
                            break;
                        }
                    }
                }
            }
            // Gracefully degrade on older remote `termleveld` binaries without symbol RPCs.
            Err(err) if err.code() == tonic::Code::Unimplemented => {
                let _ = tx.send(Ok(done_symbol_chunk()));
            }
            Err(err) => {
                let _ = tx.send(Err(err.message().to_owned()));
            }
        }
    });
    symbol_streams()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(
            id,
            SymbolStreamEntry {
                rx: Arc::new(AsyncMutex::new(rx)),
                abort: handle.abort_handle(),
            },
        );
    id
}

pub(crate) async fn next_symbol_stream_chunk(id: u32) -> Result<SymbolSearchStreamChunk, String> {
    let rx = {
        let guard = symbol_streams().lock().unwrap_or_else(|e| e.into_inner());
        guard.get(&id).map(|entry| Arc::clone(&entry.rx))
    };
    let Some(rx) = rx else {
        return Ok(done_symbol_chunk());
    };
    let mut locked = rx.lock().await;
    let mut latest = match locked.recv().await {
        Some(Ok(chunk)) => chunk,
        Some(Err(err)) => {
            drop(locked);
            cancel_symbol_stream(id);
            return Err(err);
        }
        None => {
            drop(locked);
            cancel_symbol_stream(id);
            return Ok(done_symbol_chunk());
        }
    };
    while !latest.done {
        match locked.try_recv() {
            Ok(Ok(next)) => latest = next,
            Ok(Err(err)) => {
                drop(locked);
                cancel_symbol_stream(id);
                return Err(err);
            }
            Err(_) => break,
        }
    }
    drop(locked);
    if latest.done {
        symbol_streams()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
    }
    Ok(latest)
}

pub(crate) fn cancel_symbol_stream(id: u32) {
    if let Some(entry) = symbol_streams()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id)
    {
        entry.abort.abort();
    }
}

fn done_symbol_chunk() -> SymbolSearchStreamChunk {
    SymbolSearchStreamChunk {
        matches: Vec::new(),
        scanned: 0,
        done: true,
        truncated: false,
        timed_out: false,
    }
}

pub(crate) async fn file_symbols(
    root: String,
    path: String,
    host_id: Option<String>,
) -> Result<Vec<FileSymbolSpan>, String> {
    run_async_on(host_id, move |ch, _| async move {
        match file_search_client(ch)
            .file_symbols(PbFileSymbolsRequest { root, path })
            .await
        {
            Ok(resp) => Ok(resp
                .into_inner()
                .symbols
                .into_iter()
                .map(|s| FileSymbolSpan {
                    name: s.name,
                    kind: s.kind,
                    line: s.line,
                    def_start_line: s.def_start_line,
                    def_end_line: s.def_end_line,
                    container: s.container,
                })
                .collect()),
            Err(err) if err.code() == tonic::Code::Unimplemented => Ok(Vec::new()),
            Err(err) => Err(err.message().to_owned()),
        }
    })
    .await
}
