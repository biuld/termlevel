//! Iroh QUIC P2P transport for remote `termleveld` connections over the public internet.
//!
//! Uses a persistent client Ed25519 keypair (`EndpointId`) for mutual TLS authentication,
//! performs a one-line JSON authorization/pairing handshake on the QUIC bi-stream, and
//! hands the authenticated byte stream directly to `tonic` HTTP/2 gRPC (+ zstd).

mod forward;
mod path;

pub(crate) use path::IrohPathSnapshot;

use super::{host_error::RemoteFailure, registry::shared_runtime};
use hyper_util::rt::TokioIo;
use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayMap, RelayMode, RelayUrl, SecretKey,
    endpoint::{Connection, RecvStream, SendStream, presets},
};
use iroh_mdns_address_lookup::MdnsAddressLookup;
use std::{
    fs::{self, OpenOptions},
    io,
    net::SocketAddr,
    os::unix::{fs::PermissionsExt, io::AsRawFd},
    path::{Path, PathBuf},
    pin::Pin,
    sync::Mutex,
    task::{Context, Poll},
    time::Duration,
};
use termlevel_protocol::{
    home_directory,
    iroh::{
        HANDSHAKE_VERSION, IROH_ALPN, IrohHandshakeRequest, IrohHandshakeResponse,
        MAX_HANDSHAKE_BYTES, hex_decode, hex_encode, normalize_direct_addrs, normalize_endpoint_id,
        normalize_relay_url,
    },
};
use tokio::{
    io::{AsyncRead, AsyncWrite, AsyncWriteExt, ReadBuf},
    task::JoinHandle,
};
use tonic::transport::{Channel, Endpoint as TonicEndpoint, Uri};
use tower::service_fn;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
pub(super) const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

/// Holds an active Iroh QUIC connection and client endpoint alive for a `CoreClient` session.
pub(crate) struct IrohGuard {
    endpoint: Option<Endpoint>,
    conn: Option<Connection>,
}

impl IrohGuard {
    /// Opens an independent QUIC bi-stream on the already-authenticated Iroh
    /// connection and wraps it in a dedicated `tonic` gRPC channel. Used by bulk
    /// file transfers so data traffic never head-of-line blocks terminal input
    /// or viewport frames on the primary control channel.
    pub(crate) async fn open_dedicated_channel(&self) -> Result<Channel, String> {
        let conn = self
            .conn
            .as_ref()
            .ok_or_else(|| "Remote QUIC connection is closed.".to_owned())?;
        let (channel, _) = open_grpc_channel_on(conn, None)
            .await
            .map_err(|e| e.summary)?;
        Ok(channel)
    }

    /// Opens an independent QUIC bi-stream bridging directly to `target_host:target_port`
    /// on the remote host without HTTP/2 or protobuf framing.
    pub(crate) async fn open_tcp_forward(
        &self,
        target_host: &str,
        target_port: u16,
    ) -> Result<IrohBiStream, String> {
        let conn = self
            .conn
            .as_ref()
            .ok_or_else(|| "Remote QUIC connection is closed.".to_owned())?;
        forward::open_tcp_forward_on(conn, target_host, target_port).await
    }

    /// Inspects Iroh's live selected QUIC path to report direct vs. relay routing.
    pub(crate) fn path_snapshot(&self) -> Option<IrohPathSnapshot> {
        path::snapshot_connection_path(self.conn.as_ref()?)
    }

    /// Watches live Iroh path transitions (e.g. relay -> direct holepunch upgrade)
    /// and emits `hosts_changed` so UI badges update without polling.
    pub(crate) fn spawn_path_watcher(&self, host_id: String) -> Option<JoinHandle<()>> {
        let conn = self.conn.clone()?;
        Some(path::spawn_connection_path_watcher(conn, host_id))
    }
}

impl Drop for IrohGuard {
    fn drop(&mut self) {
        if let Some(conn) = self.conn.take() {
            conn.close(0u32.into(), b"disconnect");
        }
        if let Some(ep) = self.endpoint.take() {
            shared_runtime().spawn(async move {
                ep.close().await;
            });
        }
    }
}

pub(crate) struct IrohBiStream {
    pub(super) recv: RecvStream,
    pub(super) send: SendStream,
}

impl IrohBiStream {
    pub(crate) fn finish(&mut self) {
        let _ = self.send.finish();
    }
}

impl AsyncRead for IrohBiStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.recv).poll_read(cx, buf)
    }
}

impl AsyncWrite for IrohBiStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.send)
            .poll_write(cx, buf)
            .map_err(io::Error::other)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.send).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.send).poll_shutdown(cx)
    }
}

fn client_iroh_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("TERMLEVEL_CLIENT_IROH_DIR")
        && !dir.is_empty()
    {
        return PathBuf::from(dir);
    }
    #[cfg(target_os = "macos")]
    {
        home_directory().join("Library/Application Support/app.termlevel.desktop/iroh")
    }
    #[cfg(not(target_os = "macos"))]
    {
        home_directory().join(".local/state/termlevel/iroh")
    }
}

fn load_or_create_client_secret() -> Result<SecretKey, String> {
    let dir = client_iroh_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("create iroh dir {}: {e}", dir.display()))?;
    let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    let lock_path = dir.join("client.lock");
    let lock_file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(&lock_path)
        .map_err(|e| format!("open iroh client lock: {e}"))?;
    let _ = fs::set_permissions(&lock_path, fs::Permissions::from_mode(0o600));
    let rc = unsafe { libc::flock(lock_file.as_raw_fd(), libc::LOCK_EX) };
    if rc != 0 {
        return Err(format!(
            "lock iroh client key: {}",
            io::Error::last_os_error()
        ));
    }

    let key_path = dir.join("client.key");
    let result = if key_path.is_file() {
        read_secret_key(&key_path)
    } else {
        let key = SecretKey::generate();
        let encoded = format!("{}\n", hex_encode(&key.to_bytes()));
        let tmp = key_path.with_extension(format!("tmp.{}", std::process::id()));
        fs::write(&tmp, encoded.as_bytes()).map_err(|e| format!("write client key: {e}"))?;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
        fs::rename(&tmp, &key_path).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("save client key: {e}")
        })?;
        Ok(key)
    };
    unsafe {
        libc::flock(lock_file.as_raw_fd(), libc::LOCK_UN);
    }
    result
}

fn read_secret_key(path: &Path) -> Result<SecretKey, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    let raw = hex_decode(&text).map_err(|e| format!("parse {}: {e}", path.display()))?;
    let arr: [u8; 32] = raw
        .try_into()
        .map_err(|_| format!("invalid client secret key length in {}", path.display()))?;
    Ok(SecretKey::from_bytes(&arr))
}

/// Returns this client's persistent Ed25519 `EndpointId` (creating `client.key` if absent).
pub(crate) fn client_endpoint_id() -> Result<String, String> {
    Ok(load_or_create_client_secret()?.public().to_string())
}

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

pub(super) async fn read_handshake_line(recv: &mut RecvStream) -> Result<String, String> {
    let mut buf = Vec::with_capacity(256);
    let mut byte = [0u8; 1];
    loop {
        match recv
            .read(&mut byte)
            .await
            .map_err(|e| format!("read iroh handshake: {e}"))?
        {
            None | Some(0) => return Err("remote daemon closed stream during handshake".into()),
            Some(_) => {}
        }
        if byte[0] == b'\n' {
            break;
        }
        buf.push(byte[0]);
        if buf.len() > MAX_HANDSHAKE_BYTES {
            return Err("iroh handshake response exceeded size limit".into());
        }
    }
    String::from_utf8(buf).map_err(|_| "invalid UTF-8 handshake response".into())
}

pub(crate) async fn connect_target(
    endpoint_id: &str,
    relay_url: Option<&str>,
    direct_addrs: &[String],
    pair_token: Option<&str>,
) -> Result<(Channel, IrohGuard, bool), RemoteFailure> {
    let normalized_id = normalize_endpoint_id(endpoint_id)
        .map_err(|e| RemoteFailure::new("invalid_target", e.clone(), Some(e)))?;
    let server_id: EndpointId = normalized_id.parse().map_err(|e| {
        let msg = format!("Invalid Host ID: {e}");
        RemoteFailure::new("invalid_target", msg.clone(), Some(msg))
    })?;

    let parsed_relay: Option<RelayUrl> = match relay_url.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let clean = normalize_relay_url(raw)
                .map_err(|e| RemoteFailure::new("invalid_target", e.clone(), Some(e)))?;
            let url: RelayUrl = clean.parse().map_err(|e| {
                let msg = format!("Invalid relay URL '{clean}': {e}");
                RemoteFailure::new("invalid_target", msg.clone(), Some(msg))
            })?;
            Some(url)
        }
        None => None,
    };

    let normalized_addrs = normalize_direct_addrs(direct_addrs)
        .map_err(|e| RemoteFailure::new("invalid_target", e.clone(), Some(e)))?;
    let parsed_addrs: Vec<SocketAddr> = normalized_addrs
        .iter()
        .filter_map(|raw| raw.parse::<SocketAddr>().ok())
        .collect();

    let secret = load_or_create_client_secret()
        .map_err(|e| RemoteFailure::new("connection_failed", e.clone(), Some(e)))?;

    let relay_mode = match &parsed_relay {
        Some(url) => RelayMode::Custom(RelayMap::from(url.clone())),
        None => RelayMode::Default,
    };

    let endpoint = Endpoint::builder(presets::N0)
        .secret_key(secret)
        .relay_mode(relay_mode)
        .bind()
        .await
        .map_err(|e| {
            let detail = format!("bind local remote endpoint: {e}");
            RemoteFailure::new(
                "connection_failed",
                "Failed to start local remote-connection transport.",
                Some(detail),
            )
        })?;

    // Best-effort LAN mDNS discovery so same-subnet peers connect directly without relay traffic.
    if let Ok(mdns) = MdnsAddressLookup::builder().build(endpoint.id())
        && let Ok(lookup) = endpoint.address_lookup()
    {
        lookup.add(mdns);
    }

    let mut addr = EndpointAddr::new(server_id);
    if let Some(url) = parsed_relay {
        addr = addr.with_relay_url(url);
    }
    for sock in parsed_addrs {
        addr = addr.with_ip_addr(sock);
    }

    let conn = match tokio::time::timeout(CONNECT_TIMEOUT, endpoint.connect(addr, IROH_ALPN)).await
    {
        Ok(Ok(conn)) => conn,
        Ok(Err(e)) => {
            endpoint.close().await;
            let detail = e.to_string();
            return Err(RemoteFailure::new(
                "host_unreachable",
                "Could not reach remote host. Verify `termleveld service status` on the remote machine and check network connectivity.",
                Some(detail),
            ));
        }
        Err(_) => {
            endpoint.close().await;
            return Err(RemoteFailure::new(
                "timeout",
                "Timed out connecting to remote host. Make sure `termleveld` is running (`termleveld service status`).",
                None,
            ));
        }
    };

    let (channel, paired) = match open_grpc_channel_on(&conn, pair_token).await {
        Ok(res) => res,
        Err(err) => {
            conn.close(0u32.into(), b"channel_setup_failed");
            endpoint.close().await;
            return Err(err);
        }
    };

    Ok((
        channel,
        IrohGuard {
            endpoint: Some(endpoint),
            conn: Some(conn),
        },
        paired,
    ))
}

async fn open_grpc_channel_on(
    conn: &Connection,
    pair_token: Option<&str>,
) -> Result<(Channel, bool), RemoteFailure> {
    let (mut send, mut recv) = conn.open_bi().await.map_err(|e| {
        let detail = format!("open remote bi-stream: {e}");
        RemoteFailure::new(
            "connection_failed",
            "Failed to open connection stream to remote host.",
            Some(detail),
        )
    })?;

    let req = if let Some(token) = pair_token.map(str::trim).filter(|s| !s.is_empty()) {
        IrohHandshakeRequest {
            v: HANDSHAKE_VERSION,
            mode: "pair".into(),
            token: Some(token.to_owned()),
            label: current_hostname(),
            target_host: None,
            target_port: None,
        }
    } else {
        IrohHandshakeRequest {
            v: HANDSHAKE_VERSION,
            mode: "grpc".into(),
            token: None,
            label: None,
            target_host: None,
            target_port: None,
        }
    };

    let mut frame = serde_json::to_vec(&req).map_err(|e| {
        RemoteFailure::new(
            "connection_failed",
            "Failed to encode remote handshake.",
            Some(e.to_string()),
        )
    })?;
    frame.push(b'\n');
    send.write_all(&frame).await.map_err(|e| {
        RemoteFailure::new(
            "connection_failed",
            "Failed to send remote handshake.",
            Some(e.to_string()),
        )
    })?;
    let _ = send.flush().await;

    let resp_line =
        match tokio::time::timeout(HANDSHAKE_TIMEOUT, read_handshake_line(&mut recv)).await {
            Ok(Ok(line)) => line,
            Ok(Err(detail)) => {
                return Err(RemoteFailure::new(
                    "connection_failed",
                    "Remote handshake with termleveld failed.",
                    Some(detail),
                ));
            }
            Err(_) => {
                return Err(RemoteFailure::new(
                    "timeout",
                    "Timed out waiting for authorization response from remote host.",
                    None,
                ));
            }
        };

    let resp: IrohHandshakeResponse = serde_json::from_str(&resp_line).map_err(|e| {
        RemoteFailure::new(
            "connection_failed",
            "Received invalid handshake response from remote host.",
            Some(e.to_string()),
        )
    })?;

    if !resp.ok {
        let code = resp.code.as_deref().unwrap_or("auth_failed");
        let summary = resp
            .error
            .unwrap_or_else(|| "Remote host rejected client authorization.".into());
        return Err(RemoteFailure::new(code, summary.clone(), Some(summary)));
    }

    let io_slot = Mutex::new(Some(IrohBiStream { recv, send }));
    let channel = TonicEndpoint::try_from("http://[::]:50051")
        .map_err(|e| RemoteFailure::new("connection_failed", e.to_string(), Some(e.to_string())))?
        .connect_timeout(Duration::from_secs(10))
        .connect_with_connector(service_fn(move |_: Uri| {
            let io = io_slot.lock().unwrap().take();
            async move {
                let io = io.ok_or_else(|| io::Error::other("remote stream already consumed"))?;
                Ok::<_, io::Error>(TokioIo::new(io))
            }
        }))
        .await
        .map_err(|e| {
            let detail = e.to_string();
            RemoteFailure::new(
                "connection_failed",
                "Connected to remote host, but failed to establish gRPC channel.",
                Some(detail),
            )
        })?;

    Ok((channel, resp.paired))
}
