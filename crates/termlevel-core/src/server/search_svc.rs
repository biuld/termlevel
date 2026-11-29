//! `TerminalSearchService` gRPC implementation (per-session find and cross-session output search).

use super::CoreHost;
use crate::output_search::OutputSearcher;
use std::sync::Arc;
use termlevel_protocol::pb::{
    Empty, OutputResults, OutputSearchQueryRequest, OutputSearchRevealRequest, SearchQueryRequest,
    SearchStepReply, SearchUnicodeBatchReply, SearchUnicodeBatchRequest, SessionId,
    terminal_search_service_server::TerminalSearchService,
};
use tonic::{Request, Response, Status};

pub(super) struct SearchSvc(pub(super) Arc<CoreHost>);

impl SearchSvc {
    fn session(&self, id: &str) -> Result<Arc<crate::sessions::Session>, Status> {
        self.0
            .sessions
            .lock()
            .unwrap()
            .get(id)
            .map_err(Status::not_found)
    }
}

#[tonic::async_trait]
impl TerminalSearchService for SearchSvc {
    async fn clear(&self, req: Request<SessionId>) -> Result<Response<Empty>, Status> {
        let session = self.session(&req.into_inner().session_id)?;
        session.emulator.lock().unwrap().clear_search();
        Ok(Response::new(Empty {}))
    }

    async fn ascii_step(
        &self,
        req: Request<SearchQueryRequest>,
    ) -> Result<Response<SearchStepReply>, Status> {
        let req = req.into_inner();
        let session = self.session(&req.session_id)?;
        let emu = session.emulator.lock().unwrap();
        if emu.render_held() {
            return Ok(Response::new(SearchStepReply {
                ready: false,
                hits: Vec::new(),
            }));
        }
        match emu
            .search_ascii_step(&req.query)
            .map_err(Status::internal)?
        {
            Some(hits) => Ok(Response::new(SearchStepReply { ready: true, hits })),
            None => Ok(Response::new(SearchStepReply {
                ready: false,
                hits: Vec::new(),
            })),
        }
    }

    async fn unicode_batch(
        &self,
        req: Request<SearchUnicodeBatchRequest>,
    ) -> Result<Response<SearchUnicodeBatchReply>, Status> {
        let req = req.into_inner();
        let session = self.session(&req.session_id)?;
        let emu = session.emulator.lock().unwrap();
        let (hits, next_row, total_rows) =
            emu.search_unicode_batch(&req.query, req.start_row as usize, req.limit_rows as usize);
        Ok(Response::new(SearchUnicodeBatchReply {
            hits,
            next_row: next_row as u64,
            total_rows: total_rows as u64,
        }))
    }

    async fn query_output(
        &self,
        req: Request<OutputSearchQueryRequest>,
    ) -> Result<Response<OutputResults>, Status> {
        let req = req.into_inner();
        let host = self.0.clone();
        let results = tokio::task::spawn_blocking(move || {
            host.output_search
                .query(&host.sessions, req.ids, &req.query)
        })
        .await
        .map_err(|e| Status::internal(e.to_string()))?
        .map_err(Status::invalid_argument)?;
        Ok(Response::new(results))
    }

    async fn cancel_output(&self, _req: Request<Empty>) -> Result<Response<Empty>, Status> {
        self.0.output_search.cancel();
        Ok(Response::new(Empty {}))
    }

    async fn reveal_output(
        &self,
        req: Request<OutputSearchRevealRequest>,
    ) -> Result<Response<Empty>, Status> {
        let req = req.into_inner();
        OutputSearcher::reveal(&self.0.sessions, &req.session_id, &req.hit)
            .map_err(Status::invalid_argument)?;
        Ok(Response::new(Empty {}))
    }

    async fn clear_output_focus(&self, req: Request<SessionId>) -> Result<Response<Empty>, Status> {
        if let Ok(session) = self.session(&req.into_inner().session_id) {
            session.emulator.lock().unwrap().clear_output_focus();
        }
        Ok(Response::new(Empty {}))
    }
}
