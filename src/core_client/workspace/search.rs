//! `FileSearchService` gRPC calls.

use super::run_async_on;
use crate::{
    core_client::transport::file_search_client,
    search::types::{SearchMatch, SearchOptions, SearchRange, SearchResults},
};
use termlevel_protocol::pb::{FileSearchOptions, FileSearchRequest};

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
                options: Some(FileSearchOptions {
                    regex: options.regex,
                    case_sensitive: options.case_sensitive,
                    whole_word: options.whole_word,
                    include_hidden: options.include_hidden,
                    include_ignored: options.include_ignored,
                }),
            })
            .await
            .map_err(|e| e.message().to_owned())?
            .into_inner();
        Ok(SearchResults {
            matches: resp
                .matches
                .into_iter()
                .map(|m| SearchMatch {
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
                })
                .collect(),
            files: resp.files,
            truncated: resp.truncated,
            timed_out: resp.timed_out,
        })
    })
    .await
}
