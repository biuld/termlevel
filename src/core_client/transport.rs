//! Transport helpers for connecting `tonic` to either an isolated in-process
//! `CoreHost` (`UnixStream::pair`) or a local `termlevel daemon` Unix socket.

use hyper_util::rt::TokioIo;
use std::{
    io,
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use termlevel_core::{CoreHost, server::serve_incoming};
use termlevel_protocol::{
    MAX_GRPC_MESSAGE_BYTES,
    pb::{
        daemon_service_client::DaemonServiceClient,
        host_bridge_service_client::HostBridgeServiceClient,
        notification_service_client::NotificationServiceClient,
        session_service_client::SessionServiceClient,
        viewport_service_client::ViewportServiceClient,
    },
};
use tokio::net::UnixStream;
use tokio_stream::StreamExt;
use tonic::{
    codec::CompressionEncoding,
    transport::{Channel, Endpoint, Uri},
};
use tower::service_fn;

pub(super) fn daemon_client(channel: Channel) -> DaemonServiceClient<Channel> {
    DaemonServiceClient::new(channel)
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd)
}

pub(crate) fn session_client(channel: Channel) -> SessionServiceClient<Channel> {
    SessionServiceClient::new(channel)
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd)
}

pub(crate) fn viewport_client(channel: Channel) -> ViewportServiceClient<Channel> {
    ViewportServiceClient::new(channel)
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd)
}

pub(super) fn notification_client(channel: Channel) -> NotificationServiceClient<Channel> {
    NotificationServiceClient::new(channel)
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd)
}

pub(super) fn bridge_client(channel: Channel) -> HostBridgeServiceClient<Channel> {
    HostBridgeServiceClient::new(channel)
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd)
}

pub(super) fn use_isolated_inprocess_core() -> bool {
    if std::env::var_os("TERMLEVEL_DAEMON_SOCKET").is_some_and(|v| !v.is_empty()) {
        return false;
    }
    if std::env::var_os("TERMLEVEL_USE_DAEMON").is_some_and(|v| v == "1" || v == "true") {
        return false;
    }
    if std::env::var_os("TERMLEVEL_INPROCESS_CORE").is_some_and(|v| v == "1" || v == "true") {
        return true;
    }
    // NSH test runner sets TERMLEVEL_SYNTHETIC_INPUT=1. Isolate each test host so
    // parallel test suites never touch the user's persistent daemon sessions.
    cfg!(debug_assertions) && std::env::var_os("TERMLEVEL_SYNTHETIC_INPUT").is_some()
}

pub(super) async fn connect_inprocess() -> Result<(Channel, Arc<CoreHost>), String> {
    let host = Arc::new(CoreHost::new());
    let (client_stream, server_stream) =
        UnixStream::pair().map_err(|e| format!("create in-process socket pair: {e}"))?;
    let server_host = host.clone();
    tokio::spawn(async move {
        // Keep the listener stream alive after handing off the single pair so
        // tonic does not immediately initiate server shutdown on incoming EOF.
        let incoming =
            tokio_stream::once(Ok::<_, io::Error>(server_stream)).chain(tokio_stream::pending());
        let _ = serve_incoming(server_host, incoming).await;
    });
    let slot = Arc::new(Mutex::new(Some(client_stream)));
    let channel = Endpoint::try_from("http://[::]:50051")
        .map_err(|e| format!("endpoint: {e}"))?
        .connect_with_connector(service_fn(move |_: Uri| {
            let slot = slot.clone();
            async move {
                let stream = slot.lock().unwrap().take().ok_or_else(|| {
                    io::Error::new(io::ErrorKind::BrokenPipe, "in-process stream closed")
                })?;
                Ok::<_, io::Error>(TokioIo::new(stream))
            }
        }))
        .await
        .map_err(|e| format!("connect in-process gRPC core: {e}"))?;
    Ok((channel, host))
}

pub(super) async fn connect_unix() -> Result<Channel, String> {
    let socket = default_socket_path();
    match try_connect_unix(&socket).await {
        Ok(channel) => Ok(channel),
        Err(_) => {
            spawn_daemon(&socket)?;
            try_connect_unix(&socket)
                .await
                .map_err(|e| format!("connect termlevel daemon at {}: {e}", socket.display()))
        }
    }
}

async fn try_connect_unix(socket: &Path) -> Result<Channel, String> {
    let path = socket.to_path_buf();
    Endpoint::try_from("http://[::]:50051")
        .map_err(|e| format!("endpoint: {e}"))?
        .connect_with_connector(service_fn(move |_: Uri| {
            let path = path.clone();
            async move {
                let stream = UnixStream::connect(&path).await?;
                Ok::<_, io::Error>(TokioIo::new(stream))
            }
        }))
        .await
        .map_err(|e| e.to_string())
}

fn default_socket_path() -> PathBuf {
    if let Some(path) = std::env::var_os("TERMLEVEL_DAEMON_SOCKET")
        && !path.is_empty()
    {
        return PathBuf::from(path);
    }
    #[cfg(target_os = "macos")]
    {
        termlevel_core::sessions::home_directory()
            .join("Library/Application Support/app.termlevel.desktop/daemon.sock")
    }
    #[cfg(not(target_os = "macos"))]
    {
        if let Some(runtime) = std::env::var_os("XDG_RUNTIME_DIR")
            && !runtime.is_empty()
        {
            return PathBuf::from(runtime).join("termlevel/daemon.sock");
        }
        termlevel_core::sessions::home_directory().join(".local/state/termlevel/daemon.sock")
    }
}

fn find_cli_binary() -> PathBuf {
    if let Some(explicit) = std::env::var_os("TERMLEVEL_CLI_BIN")
        && !explicit.is_empty()
    {
        return PathBuf::from(explicit);
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        let sibling = dir.join("termlevel");
        if sibling.is_file() {
            return sibling;
        }
    }
    #[cfg(debug_assertions)]
    {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        for profile in ["debug", "release"] {
            let candidate = manifest.join("target").join(profile).join("termlevel");
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    PathBuf::from("termlevel")
}

fn spawn_daemon(socket: &Path) -> Result<(), String> {
    let cli = find_cli_binary();
    let mut cmd = Command::new(&cli);
    cmd.arg("daemon")
        .arg("--foreground")
        .arg("--socket")
        .arg(socket)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    cmd.spawn().map_err(|e| {
        format!(
            "Failed to launch termlevel daemon ({}): {e}. Build it with `cargo build -p termlevel-cli` or set TERMLEVEL_CLI_BIN.",
            cli.display()
        )
    })?;

    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if std::os::unix::net::UnixStream::connect(socket).is_ok() {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(15));
    }
    Err(format!(
        "Timed out waiting for termlevel daemon at {}",
        socket.display()
    ))
}
