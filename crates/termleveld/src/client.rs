//! Async `tonic` CLI client over Unix domain socket and transparent stdio proxy.

use crate::daemon;
use hyper_util::rt::TokioIo;
use std::path::Path;
use termlevel_protocol::pb::{
    daemon_service_client::DaemonServiceClient, session_service_client::SessionServiceClient,
    workspace_lifecycle_service_client::WorkspaceLifecycleServiceClient,
};
use tokio::{io::AsyncWriteExt, net::UnixStream};
use tonic::{
    codec::CompressionEncoding,
    transport::{Channel, Endpoint, Uri},
};
use tower::service_fn;

pub struct CliClient {
    pub daemon: DaemonServiceClient<Channel>,
    pub sessions: SessionServiceClient<Channel>,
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
        daemon::spawn_background(socket)?;
    }
    let channel = connect_channel(socket).await?;
    Ok(from_channel(channel))
}

/// Bridge stdin/stdout directly to the daemon Unix socket (enables `ssh host termlevel proxy`
/// to carry full HTTP/2 gRPC with zero open ports on the remote host).
pub async fn run_proxy(mut stream: UnixStream) -> Result<(), String> {
    let (mut sock_read, mut sock_write) = stream.split();
    let mut stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();

    let to_daemon = async {
        let _ = tokio::io::copy(&mut stdin, &mut sock_write).await;
        let _ = sock_write.shutdown().await;
    };
    let from_daemon = async {
        let _ = tokio::io::copy(&mut sock_read, &mut stdout).await;
        let _ = stdout.flush().await;
    };

    tokio::join!(to_daemon, from_daemon);
    Ok(())
}
