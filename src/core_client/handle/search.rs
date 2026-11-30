//! Search and debug RPC helpers on `SessionHandle`.

use super::{SessionHandle, convert_hits};
use crate::{
    core_client::{
        debug_session_client, terminal_search_client,
        timeout::{SEARCH_RPC_TIMEOUT, SELECTION_RPC_TIMEOUT, block_on_opt, block_on_result},
    },
    terminal::SearchHit,
};
use termlevel_protocol::pb::{SearchQueryRequest, SearchUnicodeBatchRequest, SessionId};

impl SessionHandle {
    pub(crate) fn clear_search(&self) {
        let Ok(ch) = self.client.live_channel() else {
            return;
        };
        let session_id = self.id.clone();
        let _ = block_on_opt(self.client.runtime(), SELECTION_RPC_TIMEOUT, async move {
            terminal_search_client(ch)
                .clear(SessionId { session_id })
                .await
        });
    }

    pub(crate) fn clear_output_focus(&self) {
        let Ok(ch) = self.client.live_channel() else {
            return;
        };
        let session_id = self.id.clone();
        let _ = block_on_opt(self.client.runtime(), SELECTION_RPC_TIMEOUT, async move {
            terminal_search_client(ch)
                .clear_output_focus(SessionId { session_id })
                .await
        });
    }

    pub(crate) fn search_ascii_step(&self, query: &str) -> Result<Option<Vec<SearchHit>>, String> {
        let ch = self.client.live_channel()?;
        let req = SearchQueryRequest {
            session_id: self.id.clone(),
            query: query.to_owned(),
        };
        let reply = block_on_result(self.client.runtime(), SEARCH_RPC_TIMEOUT, async move {
            terminal_search_client(ch)
                .ascii_step(req)
                .await
                .map(|r| r.into_inner())
                .map_err(|e| e.message().to_owned())
        })?;
        Ok(reply.ready.then(|| convert_hits(reply.hits)))
    }

    pub(crate) fn search_unicode_batch(
        &self,
        query: &str,
        start_row: usize,
        limit_rows: usize,
    ) -> Result<(Vec<SearchHit>, usize, usize), String> {
        let ch = self.client.live_channel()?;
        let req = SearchUnicodeBatchRequest {
            session_id: self.id.clone(),
            query: query.to_owned(),
            start_row: start_row as u64,
            limit_rows: limit_rows as u64,
        };
        let reply = block_on_result(self.client.runtime(), SEARCH_RPC_TIMEOUT, async move {
            terminal_search_client(ch)
                .unicode_batch(req)
                .await
                .map(|r| r.into_inner())
                .map_err(|e| e.message().to_owned())
        })?;
        Ok((
            convert_hits(reply.hits),
            reply.next_row as usize,
            reply.total_rows as usize,
        ))
    }

    #[cfg(debug_assertions)]
    pub(crate) fn debug_modes(&self) -> Option<(u8, bool)> {
        let ch = self.client.live_channel().ok()?;
        let session_id = self.id.clone();
        block_on_opt(self.client.runtime(), SELECTION_RPC_TIMEOUT, async move {
            debug_session_client(ch)
                .modes(SessionId { session_id })
                .await
                .ok()
                .map(|r| {
                    let v = r.into_inner();
                    (v.bits as u8, v.alternate)
                })
        })
        .flatten()
    }

    #[cfg(debug_assertions)]
    pub(crate) fn input_probe(&self) -> (u64, u64, u64) {
        let Ok(ch) = self.client.live_channel() else {
            return (0, 0, 0);
        };
        let session_id = self.id.clone();
        block_on_opt(self.client.runtime(), SELECTION_RPC_TIMEOUT, async move {
            debug_session_client(ch)
                .input_probe(SessionId { session_id })
                .await
                .ok()
                .map(|r| {
                    let v = r.into_inner();
                    (v.count, v.wait_ns, v.total_ns)
                })
                .unwrap_or((0, 0, 0))
        })
        .unwrap_or((0, 0, 0))
    }
}
