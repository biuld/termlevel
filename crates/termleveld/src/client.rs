//! Async `tonic` CLI client over the daemon Unix domain socket.

use crate::daemon;
use hyper_util::rt::TokioIo;
use std::path::Path;
use termlevel_protocol::pb::{
    daemon_service_client::DaemonServiceClient, session_service_client::SessionServiceClient,
    viewport_service_client::ViewportServiceClient,
    workspace_lifecycle_service_client::WorkspaceLifecycleServiceClient,
};
use tokio::net::UnixStream;
use tonic::{
    codec::CompressionEncoding,
    transport::{Channel, Endpoint, Uri},
};
use tower::service_fn;

pub struct CliClient {
    pub daemon: DaemonServiceClient<Channel>,
    pub sessions: SessionServiceClient<Channel>,
    pub viewport: ViewportServiceClient<Channel>,
    pub workspace: WorkspaceLifecycleServiceClient<Channel>,
}

async fn connect_channel(socket: &Path) -> Result<Channel, String> {
    let path = socket.to_path_buf();
    Endpoint::try_from("http://[::]:50051")
        .map_err(|e| e.to_string())?
        .connect_with_connector(service_fn(move |_: Uri| {
            let path = path.clone();
            async move {
                let stream = UnixStream::connect(path).await?;
                Ok::<_, std::io::Error>(TokioIo::new(stream))
            }
        }))
        .await
        .map_err(|e| format!("connect gRPC daemon {}: {e}", socket.display()))
}

fn from_channel(channel: Channel) -> CliClient {
    CliClient {
        daemon: DaemonServiceClient::new(channel.clone())
            .send_compressed(CompressionEncoding::Zstd)
            .accept_compressed(CompressionEncoding::Zstd),
        sessions: SessionServiceClient::new(channel.clone())
            .send_compressed(CompressionEncoding::Zstd)
            .accept_compressed(CompressionEncoding::Zstd),
        viewport: ViewportServiceClient::new(channel.clone())
            .send_compressed(CompressionEncoding::Zstd)
            .accept_compressed(CompressionEncoding::Zstd),
        workspace: WorkspaceLifecycleServiceClient::new(channel)
            .send_compressed(CompressionEncoding::Zstd)
            .accept_compressed(CompressionEncoding::Zstd),
    }
}

pub async fn try_connect(socket: &Path) -> Result<Option<CliClient>, String> {
    if UnixStream::connect(socket).await.is_err() {
        return Ok(None);
    }
    let channel = connect_channel(socket).await?;
    Ok(Some(from_channel(channel)))
}

pub async fn connect_or_spawn(socket: &Path) -> Result<CliClient, String> {
    if UnixStream::connect(socket).await.is_err() {
        daemon::spawn_background(socket, false, None)?;
    }
    let channel = connect_channel(socket).await?;
    Ok(from_channel(channel))
}
