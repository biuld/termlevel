use super::CoreHost;
use std::sync::Arc;
use termlevel_protocol::{
    DAEMON_BUILD_ID, PROTOCOL_VERSION,
    pb::{
        ClipboardPolicy, DaemonStatus, Empty, PingReply, PingRequest, ScrollbackValue,
        daemon_service_server::DaemonService,
    },
};
use tonic::{Request, Response, Status};

pub(super) struct DaemonSvc(pub(super) Arc<CoreHost>);

fn current_hostname() -> Option<String> {
    let mut buf = [0u8; 256];
    let rc = unsafe { libc::gethostname(buf.as_mut_ptr().cast::<libc::c_char>(), buf.len()) };
    if rc != 0 {
        return None;
    }
    let len = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    let name = std::str::from_utf8(&buf[..len]).ok()?.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

#[tonic::async_trait]
impl DaemonService for DaemonSvc {
    async fn get_status(&self, _req: Request<Empty>) -> Result<Response<DaemonStatus>, Status> {
        let mgr = self.0.sessions.lock().unwrap();
        let mut capabilities = vec![
            "terminal".into(),
            "viewport-delta".into(),
            "notifications".into(),
            "output-search".into(),
            "clipboard-bridge".into(),
        ];
        capabilities.extend(self.0.extra_capabilities().iter().cloned());
        Ok(Response::new(DaemonStatus {
            protocol_version: PROTOCOL_VERSION,
            daemon_version: env!("CARGO_PKG_VERSION").into(),
            daemon_pid: std::process::id(),
            session_count: mgr.len() as u64,
            scrollback: mgr.scrollback() as u64,
            capabilities,
            hostname: current_hostname(),
            home_dir: Some(
                crate::sessions::home_directory()
                    .to_string_lossy()
                    .into_owned(),
            ),
            build_id: Some(DAEMON_BUILD_ID.into()),
            binary_mtime_ms: self.0.binary_mtime_ms(),
        }))
    }

    async fn stop(&self, _req: Request<Empty>) -> Result<Response<Empty>, Status> {
        self.0.request_stop();
        Ok(Response::new(Empty {}))
    }

    async fn get_scrollback(
        &self,
        _req: Request<Empty>,
    ) -> Result<Response<ScrollbackValue>, Status> {
        let lines = self.0.sessions.lock().unwrap().scrollback() as u64;
        Ok(Response::new(ScrollbackValue { lines }))
    }

    async fn set_scrollback(
        &self,
        req: Request<ScrollbackValue>,
    ) -> Result<Response<Empty>, Status> {
        let lines = req.into_inner().lines as usize;
        let (lines, sessions) = self.0.sessions.lock().unwrap().set_scrollback_limit(lines);
        for session in sessions {
            session.set_scrollback(lines);
        }
        Ok(Response::new(Empty {}))
    }

    async fn set_clipboard_read(
        &self,
        req: Request<ClipboardPolicy>,
    ) -> Result<Response<Empty>, Status> {
        self.0.clipboard.allow_read(req.into_inner().allow_read);
        Ok(Response::new(Empty {}))
    }

    async fn ping(&self, req: Request<PingRequest>) -> Result<Response<PingReply>, Status> {
        Ok(Response::new(PingReply {
            nonce: req.into_inner().nonce,
            daemon_pid: std::process::id(),
        }))
    }
}
