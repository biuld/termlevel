//! Async `tokio` + `tonic` gRPC server hosting `CoreHost` over Unix sockets or duplex streams.
#![allow(clippy::result_large_err)]

mod daemon_svc;
mod debug_svc;
mod group_svc;
mod notice_bridge_svc;
mod search_svc;
mod session_helpers;
mod session_svc;
mod viewport_svc;

use crate::{
    bridge::ClipboardRouter, notifications::NotificationStore, output_search::OutputSearcher,
    sessions::SessionManager,
};
use std::{
    io,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use termlevel_protocol::{
    MAX_GRPC_MESSAGE_BYTES,
    pb::{
        SessionEvent, daemon_service_server::DaemonServiceServer,
        debug_session_service_server::DebugSessionServiceServer,
        group_service_server::GroupServiceServer,
        host_bridge_service_server::HostBridgeServiceServer,
        notification_service_server::NotificationServiceServer,
        session_service_server::SessionServiceServer,
        terminal_search_service_server::TerminalSearchServiceServer,
        viewport_service_server::ViewportServiceServer,
    },
};
use tokio::sync::{Notify, broadcast};
use tokio_stream::{Stream, wrappers::UnixListenerStream};
use tonic::{
    codec::CompressionEncoding,
    transport::{Server, server::Connected},
};

/// Root owner of all sessions, notifications, clipboard routing, and output search.
pub struct CoreHost {
    pub sessions: Mutex<SessionManager>,
    pub notifications: Arc<NotificationStore>,
    pub clipboard: Arc<ClipboardRouter>,
    pub output_search: Arc<OutputSearcher>,
    pub session_events: broadcast::Sender<SessionEvent>,
    extra_capabilities: Vec<String>,
    binary_mtime_ms: Option<u64>,
    stopping: AtomicBool,
    stop_notify: Arc<Notify>,
}

fn current_exe_mtime_ms() -> Option<u64> {
    let exe = std::env::current_exe().ok()?;
    let modified = std::fs::metadata(exe).ok()?.modified().ok()?;
    let duration = modified.duration_since(std::time::UNIX_EPOCH).ok()?;
    u64::try_from(duration.as_millis()).ok()
}

impl Default for CoreHost {
    fn default() -> Self {
        Self::new()
    }
}

impl CoreHost {
    pub fn new() -> Self {
        Self::with_capabilities(Vec::new())
    }

    pub fn with_capabilities(extra_capabilities: Vec<String>) -> Self {
        let notifications = Arc::new(NotificationStore::default());
        let clipboard = Arc::new(ClipboardRouter::default());
        let (session_events, _) = broadcast::channel(1024);
        let sessions = Mutex::new(SessionManager::new(
            notifications.clone(),
            clipboard.clone(),
            session_events.clone(),
        ));
        Self {
            sessions,
            notifications,
            clipboard,
            output_search: Arc::new(OutputSearcher::default()),
            session_events,
            extra_capabilities,
            binary_mtime_ms: current_exe_mtime_ms(),
            stopping: AtomicBool::new(false),
            stop_notify: Arc::new(Notify::new()),
        }
    }

    pub(super) fn extra_capabilities(&self) -> &[String] {
        &self.extra_capabilities
    }

    pub(super) fn binary_mtime_ms(&self) -> Option<u64> {
        self.binary_mtime_ms
    }

    pub fn request_stop(&self) {
        if !self.stopping.swap(true, Ordering::AcqRel) {
            let sessions = self.sessions.lock().unwrap().take_all_for_shutdown();
            for session in sessions {
                session.close();
            }
            self.stop_notify.notify_waiters();
        }
    }

    pub fn is_stopping(&self) -> bool {
        self.stopping.load(Ordering::Acquire)
    }

    pub async fn stopped(&self) {
        let notified = self.stop_notify.notified();
        if self.is_stopping() {
            return;
        }
        notified.await;
    }
}

/// Build a `tonic` server router containing all core terminal gRPC services.
pub fn build_router(host: Arc<CoreHost>) -> tonic::transport::server::Router {
    let daemon = DaemonServiceServer::new(daemon_svc::DaemonSvc(host.clone()))
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd);
    let session = SessionServiceServer::new(session_svc::SessionSvc(host.clone()))
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd);
    let group = GroupServiceServer::new(group_svc::GroupSvc(host.clone()))
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd);
    let search = TerminalSearchServiceServer::new(search_svc::SearchSvc(host.clone()))
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd);
    let debug = DebugSessionServiceServer::new(debug_svc::DebugSvc(host.clone()))
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd);
    let viewport = ViewportServiceServer::new(viewport_svc::ViewportSvc(host.clone()))
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd);
    let notification = NotificationServiceServer::new(notice_bridge_svc::NoticeSvc(host.clone()))
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd);
    let bridge = HostBridgeServiceServer::new(notice_bridge_svc::HostBridgeSvc(host))
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd);

    Server::builder()
        .add_service(daemon)
        .add_service(session)
        .add_service(group)
        .add_service(search)
        .add_service(debug)
        .add_service(viewport)
        .add_service(notification)
        .add_service(bridge)
}

/// Serve a pre-built `tonic` router over any incoming stream until `host.request_stop()`.
pub async fn serve_router_incoming<I, IO, IE>(
    router: tonic::transport::server::Router,
    host: Arc<CoreHost>,
    incoming: I,
) -> Result<(), tonic::transport::Error>
where
    I: Stream<Item = Result<IO, IE>>,
    IO: tokio::io::AsyncRead + tokio::io::AsyncWrite + Connected + Unpin + Send + 'static,
    IE: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    router
        .serve_with_incoming_shutdown(incoming, async move {
            host.stopped().await;
        })
        .await
}

/// Serve all core gRPC services over any `tonic` incoming stream (Unix socket or in-process duplex).
pub async fn serve_incoming<I, IO, IE>(
    host: Arc<CoreHost>,
    incoming: I,
) -> Result<(), tonic::transport::Error>
where
    I: Stream<Item = Result<IO, IE>>,
    IO: tokio::io::AsyncRead + tokio::io::AsyncWrite + Connected + Unpin + Send + 'static,
    IE: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    let router = build_router(host.clone());
    serve_router_incoming(router, host, incoming).await
}

/// Serve a pre-built `tonic` router on a `tokio::net::UnixListener` until `host.request_stop()`.
#[cfg(unix)]
pub async fn serve_router_unix_listener(
    router: tonic::transport::server::Router,
    host: Arc<CoreHost>,
    listener: tokio::net::UnixListener,
) -> io::Result<()> {
    let incoming = UnixListenerStream::new(listener);
    serve_router_incoming(router, host, incoming)
        .await
        .map_err(|e| io::Error::other(e.to_string()))
}

/// Serve all core gRPC services on a `tokio::net::UnixListener` until `host.request_stop()`.
#[cfg(unix)]
pub async fn serve_unix_listener(
    host: Arc<CoreHost>,
    listener: tokio::net::UnixListener,
) -> io::Result<()> {
    let router = build_router(host.clone());
    serve_router_unix_listener(router, host, listener).await
}
