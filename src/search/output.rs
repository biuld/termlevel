//! Workspace output search forwarded to `termleveld` across local and remote hosts.

use super::types::SearchRange;
use crate::core_client::{
    client_for_session, connected_clients, host_client, qualify_session_id, split_session_id,
};
use nsh_core::prelude::*;
use std::collections::BTreeMap;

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
    /// Scan terminal buffers off the engine thread inside each session's owning daemon.
    pub async fn query(ids: Vec<String>, query: String) -> Result<OutputResults, String> {
        blocking(move || {
            let mut by_host: BTreeMap<String, Vec<String>> = BTreeMap::new();
            for qualified in ids {
                let (host, raw) = split_session_id(&qualified);
                by_host
                    .entry(host.to_owned())
                    .or_default()
                    .push(raw.to_owned());
            }
            let mut merged = OutputResults::default();
            for (host_id, raw_ids) in by_host {
                let Ok(cli) = host_client(Some(&host_id)) else {
                    continue;
                };
                match cli.output_search_query(raw_ids, query.clone()) {
                    Ok(mut part) => {
                        merged.partial |= part.partial;
                        for item in &mut part.matches {
                            item.session_id = qualify_session_id(&host_id, &item.session_id);
                        }
                        merged.matches.extend(part.matches);
                    }
                    Err(err) if merged.matches.is_empty() => return Err(err),
                    Err(_) => merged.partial = true,
                }
            }
            Ok(merged)
        })
        .await
        .map_err(|_| "The terminal output scan failed.".to_owned())?
    }

    /// Supersede the current workspace output scan across connected daemons.
    pub fn cancel() {
        for cli in connected_clients() {
            cli.output_search_cancel();
        }
    }

    /// Supersede the current output scan on a single target host (or local when None).
    pub fn cancel_host(host_id: Option<String>) {
        if let Ok(cli) = host_client(host_id.as_deref()) {
            cli.output_search_cancel();
        }
    }

    /// Validate an opaque hit and ask its surface to reveal it on the next viewport update.
    pub fn reveal(id: String, hit: String) -> Result<(), String> {
        let (cli, raw_id) = client_for_session(&id)?;
        cli.output_search_reveal(raw_id, hit)
    }
}
