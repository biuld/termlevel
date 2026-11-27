//! Workspace output search forwarded to `termlevel daemon`.

use super::types::SearchRange;
use crate::core_client::client;
use nsh_core::prelude::*;

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct OutputMatch {
    pub id: String,
    pub session_id: String,
    pub text: String,
    pub ranges: Vec<SearchRange>,
}

#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct OutputResults {
    pub matches: Vec<OutputMatch>,
    pub partial: bool,
}

/// Search the retained text in existing daemon sessions.
#[module]
pub struct OutputSearch;

#[module]
impl OutputSearch {
    /// Scan terminal buffers off the engine thread inside the daemon.
    pub async fn query(ids: Vec<String>, query: String) -> Result<OutputResults, String> {
        blocking(move || client().output_search_query(ids, query))
            .await
            .map_err(|_| "The terminal output scan failed.".to_owned())?
    }

    /// Supersede the current workspace output scan.
    pub fn cancel() {
        client().output_search_cancel();
    }

    /// Validate an opaque hit and ask its surface to reveal it on the next viewport update.
    pub fn reveal(id: String, hit: String) -> Result<(), String> {
        client().output_search_reveal(id, hit)
    }
}
