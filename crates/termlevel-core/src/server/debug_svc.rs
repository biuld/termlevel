//! `DebugSessionService` gRPC implementation for diagnostic and acceptance probes.

use super::CoreHost;
use std::sync::Arc;
use termlevel_protocol::pb::{
    DebugInputProbeReply, DebugModesReply, Empty, FailSessionRequest, SessionId, StringValue,
    U32Value, debug_session_service_server::DebugSessionService,
};
use tonic::{Request, Response, Status};

pub(super) struct DebugSvc(pub(super) Arc<CoreHost>);

impl DebugSvc {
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
impl DebugSessionService for DebugSvc {
    async fn fail_session(
        &self,
        req: Request<FailSessionRequest>,
    ) -> Result<Response<Empty>, Status> {
        let req = req.into_inner();
        if let Ok(session) = self.session(&req.session_id) {
            session.fail(req.error);
        }
        Ok(Response::new(Empty {}))
    }

    async fn columns(&self, req: Request<SessionId>) -> Result<Response<U32Value>, Status> {
        let session = self.session(&req.into_inner().session_id)?;
        Ok(Response::new(U32Value {
            value: session.emulator.lock().unwrap().columns() as u32,
        }))
    }

    async fn output(&self, req: Request<SessionId>) -> Result<Response<StringValue>, Status> {
        let session = self.session(&req.into_inner().session_id)?;
        Ok(Response::new(StringValue {
            value: session.emulator.lock().unwrap().full_text(),
        }))
    }

    async fn modes(&self, req: Request<SessionId>) -> Result<Response<DebugModesReply>, Status> {
        let session = self.session(&req.into_inner().session_id)?;
        let (bits, alternate) = session.emulator.lock().unwrap().mode_snapshot();
        Ok(Response::new(DebugModesReply {
            bits: u32::from(bits),
            alternate,
        }))
    }

    async fn input_probe(
        &self,
        req: Request<SessionId>,
    ) -> Result<Response<DebugInputProbeReply>, Status> {
        let session = self.session(&req.into_inner().session_id)?;
        let (count, wait_ns, total_ns) = session.input_probe();
        Ok(Response::new(DebugInputProbeReply {
            count,
            wait_ns,
            total_ns,
        }))
    }
}
