//! `FileSearchService` gRPC implementation (text search, path search, and
//! workspace symbol search).

use std::pin::Pin;
use termlevel_protocol::pb::{
    FilePathMatch, FilePathSearchChunk, FilePathSearchRequest, FilePathSearchResults,
    FileSearchChunk, FileSearchMatch, FileSearchRange, FileSearchRequest, FileSearchResults,
    FileSymbolSpan, FileSymbolsReply, FileSymbolsRequest, SymbolMatch, SymbolSearchChunk,
    SymbolSearchRequest, file_search_service_server::FileSearchService,
};
use tokio::sync::mpsc;
use tokio_stream::{Stream, wrappers::UnboundedReceiverStream};
use tonic::{Request, Response, Status};

use crate::{
    search::{PathSearchOptions, Search, SearchOptions},
    symbols::{self, SymbolSearchOptions, Symbols},
};

pub(super) struct FileSearchSvc;

fn to_pb_search_match(m: crate::search::SearchMatch) -> FileSearchMatch {
    FileSearchMatch {
        path: m.path,
        line: m.line,
        column: m.column,
        text: m.text,
        ranges: m
            .ranges
            .into_iter()
            .map(|r| FileSearchRange {
                start: r.start,
                end: r.end,
            })
            .collect(),
    }
}

fn to_pb_path_match(m: crate::search::PathMatch) -> FilePathMatch {
    FilePathMatch {
        path: m.path,
        score: m.score,
        ranges: m
            .ranges
            .into_iter()
            .map(|r| FileSearchRange {
                start: r.start,
                end: r.end,
            })
            .collect(),
        is_dir: m.is_dir,
    }
}

fn to_pb_symbol_match(m: symbols::SymbolMatch) -> SymbolMatch {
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
            .map(|r| FileSearchRange {
                start: r.start,
                end: r.end,
            })
            .collect(),
    }
}

fn from_pb_search_options(
    opts: Option<termlevel_protocol::pb::FileSearchOptions>,
) -> SearchOptions {
    let opts = opts.unwrap_or_default();
    SearchOptions {
        regex: opts.regex,
        case_sensitive: opts.case_sensitive,
        whole_word: opts.whole_word,
        include_hidden: opts.include_hidden,
        include_ignored: opts.include_ignored,
        include_globs: opts.include_globs,
        exclude_globs: opts.exclude_globs,
        max_matches: opts.max_matches,
        max_files: opts.max_files,
        timeout_ms: opts.timeout_ms,
    }
}

#[tonic::async_trait]
impl FileSearchService for FileSearchSvc {
    async fn query(
        &self,
        req: Request<FileSearchRequest>,
    ) -> Result<Response<FileSearchResults>, Status> {
        let req = req.into_inner();
        let results = Search::query(req.root, req.query, from_pb_search_options(req.options))
            .await
            .map_err(Status::failed_precondition)?;
        Ok(Response::new(FileSearchResults {
            matches: results
                .matches
                .into_iter()
                .map(to_pb_search_match)
                .collect(),
            files: results.files,
            truncated: results.truncated,
            timed_out: results.timed_out,
        }))
    }

    type QueryStreamStream = Pin<Box<dyn Stream<Item = Result<FileSearchChunk, Status>> + Send>>;

    async fn query_stream(
        &self,
        req: Request<FileSearchRequest>,
    ) -> Result<Response<Self::QueryStreamStream>, Status> {
        let req = req.into_inner();
        let mut rx = Search::query_stream(req.root, req.query, from_pb_search_options(req.options));
        let (tx, out_rx) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    () = tx.closed() => break,
                    item = rx.recv() => {
                        let Some(item) = item else { break };
                        let mapped = match item {
                            Ok(chunk) => Ok(FileSearchChunk {
                                matches: chunk.matches.into_iter().map(to_pb_search_match).collect(),
                                done: chunk.done,
                                files: chunk.files,
                                truncated: chunk.truncated,
                                timed_out: chunk.timed_out,
                            }),
                            Err(error) => Err(Status::failed_precondition(error)),
                        };
                        if tx.send(mapped).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        Ok(Response::new(Box::pin(UnboundedReceiverStream::new(
            out_rx,
        ))))
    }

    async fn query_paths(
        &self,
        req: Request<FilePathSearchRequest>,
    ) -> Result<Response<FilePathSearchResults>, Status> {
        let req = req.into_inner();
        let opts = req.options.unwrap_or_default();
        let results = Search::query_paths(
            req.root,
            req.query,
            PathSearchOptions {
                include_hidden: opts.include_hidden,
                include_ignored: opts.include_ignored,
                limit: opts.limit,
                include_dirs: opts.include_dirs,
                prefer_prefixes: opts.prefer_prefixes,
            },
        )
        .await
        .map_err(Status::failed_precondition)?;
        Ok(Response::new(FilePathSearchResults {
            matches: results.matches.into_iter().map(to_pb_path_match).collect(),
            scanned: results.scanned,
            truncated: results.truncated,
            timed_out: results.timed_out,
        }))
    }

    type QueryPathsStreamStream =
        Pin<Box<dyn Stream<Item = Result<FilePathSearchChunk, Status>> + Send>>;

    async fn query_paths_stream(
        &self,
        req: Request<FilePathSearchRequest>,
    ) -> Result<Response<Self::QueryPathsStreamStream>, Status> {
        let req = req.into_inner();
        let opts = req.options.unwrap_or_default();
        let mut rx = Search::query_paths_stream(
            req.root,
            req.query,
            PathSearchOptions {
                include_hidden: opts.include_hidden,
                include_ignored: opts.include_ignored,
                limit: opts.limit,
                include_dirs: opts.include_dirs,
                prefer_prefixes: opts.prefer_prefixes,
            },
        );
        let (tx, out_rx) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    () = tx.closed() => break,
                    item = rx.recv() => {
                        let Some(item) = item else { break };
                        let mapped = match item {
                            Ok(chunk) => Ok(FilePathSearchChunk {
                                matches: chunk.matches.into_iter().map(to_pb_path_match).collect(),
                                scanned: chunk.scanned,
                                done: chunk.done,
                                truncated: chunk.truncated,
                                timed_out: chunk.timed_out,
                            }),
                            Err(error) => Err(Status::failed_precondition(error)),
                        };
                        if tx.send(mapped).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        Ok(Response::new(Box::pin(UnboundedReceiverStream::new(
            out_rx,
        ))))
    }

    type QuerySymbolsStreamStream =
        Pin<Box<dyn Stream<Item = Result<SymbolSearchChunk, Status>> + Send>>;

    async fn query_symbols_stream(
        &self,
        req: Request<SymbolSearchRequest>,
    ) -> Result<Response<Self::QuerySymbolsStreamStream>, Status> {
        let req = req.into_inner();
        let opts = req.options.unwrap_or_default();
        let mut rx = Symbols::query_symbols_stream(
            req.root,
            req.query,
            SymbolSearchOptions {
                include_hidden: opts.include_hidden,
                include_ignored: opts.include_ignored,
                limit: opts.limit,
                prefer_prefixes: opts.prefer_prefixes,
            },
        );
        let (tx, out_rx) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    () = tx.closed() => break,
                    item = rx.recv() => {
                        let Some(item) = item else { break };
                        let mapped = match item {
                            Ok(chunk) => Ok(SymbolSearchChunk {
                                matches: chunk.matches.into_iter().map(to_pb_symbol_match).collect(),
                                scanned: chunk.scanned,
                                done: chunk.done,
                                truncated: chunk.truncated,
                                timed_out: chunk.timed_out,
                            }),
                            Err(error) => Err(Status::failed_precondition(error)),
                        };
                        if tx.send(mapped).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        Ok(Response::new(Box::pin(UnboundedReceiverStream::new(
            out_rx,
        ))))
    }

    async fn file_symbols(
        &self,
        req: Request<FileSymbolsRequest>,
    ) -> Result<Response<FileSymbolsReply>, Status> {
        let req = req.into_inner();
        let items = Symbols::file_symbols(req.root, req.path)
            .await
            .map_err(Status::failed_precondition)?;
        Ok(Response::new(FileSymbolsReply {
            symbols: items
                .into_iter()
                .map(|sym| FileSymbolSpan {
                    name: sym.name,
                    kind: sym.kind.as_str().to_owned(),
                    line: sym.line,
                    def_start_line: sym.def_start_line,
                    def_end_line: sym.def_end_line,
                    container: sym.container.unwrap_or_default(),
                })
                .collect(),
        }))
    }
}
