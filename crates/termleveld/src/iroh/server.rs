//! Iroh QUIC listener that authenticates peers by Ed25519 `EndpointId` (or one-time pairing
//! token) and bridges authorized bi-directional streams directly to the local daemon Unix socket.

use super::{forward, store};
use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayMap, RelayMode, RelayUrl,
    endpoint::{Connection, RecvStream, SendStream, presets},
};
use iroh_mdns_address_lookup::MdnsAddressLookup;
use std::{
    io,
    net::SocketAddr,
    path::PathBuf,
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
    time::Duration,
};
use termlevel_core::CoreHost;
use termlevel_protocol::iroh::{
    HANDSHAKE_VERSION, IROH_ALPN, IrohHandshakeRequest, IrohHandshakeResponse, MAX_HANDSHAKE_BYTES,
    MAX_TICKET_DIRECT_ADDRS,
};
use tokio::{
    io::{AsyncRead, AsyncWrite, AsyncWriteExt, ReadBuf},
    net::UnixStream,
};

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

pub(super) struct BiStream {
    pub(super) recv: RecvStream,
    pub(super) send: SendStream,
}

impl AsyncRead for BiStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.recv).poll_read(cx, buf)
    }
}

impl AsyncWrite for BiStream {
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

fn collect_direct_addrs(addr: &EndpointAddr) -> Vec<String> {
    let mut non_loopback: Vec<SocketAddr> = Vec::new();
    let mut loopback: Vec<SocketAddr> = Vec::new();
    for ip in addr.ip_addrs() {
        if ip.ip().is_unspecified() {
            continue;
        }
        if ip.ip().is_loopback() {
            if !loopback.contains(ip) {
                loopback.push(*ip);
            }
        } else if !non_loopback.contains(ip) {
            non_loopback.push(*ip);
        }
    }
    // Prefer IPv4 non-loopback first for fast LAN/public-IP direct dial, then IPv6, then loopback fallback.
    non_loopback.sort_by_key(|a| (!a.is_ipv4(), *a));
    let mut out: Vec<String> = non_loopback
        .into_iter()
        .take(MAX_TICKET_DIRECT_ADDRS)
        .map(|a| a.to_string())
        .collect();
    if out.is_empty() {
        out.extend(
            loopback
                .into_iter()
                .take(MAX_TICKET_DIRECT_ADDRS)
                .map(|a| a.to_string()),
        );
    }
    out
}

pub async fn spawn_listener(
    socket: PathBuf,
    relay_url: Option<String>,
    host: Arc<CoreHost>,
) -> Result<EndpointId, String> {
    let secret = store::load_or_create_secret_key()?;
    let relay_mode = match relay_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => {
            let parsed: RelayUrl = raw
                .parse()
                .map_err(|e| format!("invalid iroh relay URL '{raw}': {e}"))?;
            RelayMode::Custom(RelayMap::from(parsed))
        }
        None => RelayMode::Default,
    };

    let endpoint = Endpoint::builder(presets::N0)
        .secret_key(secret)
        .alpns(vec![IROH_ALPN.to_vec()])
        .relay_mode(relay_mode)
        .bind()
        .await
        .map_err(|e| format!("bind iroh endpoint: {e}"))?;
    let endpoint_id = endpoint.id();

    // Best-effort LAN mDNS discovery so same-subnet clients can pair and reconnect directly without relay traffic.
    if let Ok(mdns) = MdnsAddressLookup::builder().build(endpoint_id)
        && let Ok(lookup) = endpoint.address_lookup()
    {
        lookup.add(mdns);
    }

    let pid = std::process::id();
    let publish_runtime = |ep: &Endpoint| {
        let info = store::IrohRuntimeInfo {
            pid,
            endpoint_id: ep.id().to_string(),
            direct_addrs: collect_direct_addrs(&ep.addr()),
        };
        let _ = store::write_runtime_info(&info);
    };
    publish_runtime(&endpoint);

    let addr_ep = endpoint.clone();
    let addr_host = host.clone();
    tokio::spawn(async move {
        let mut last = collect_direct_addrs(&addr_ep.addr());
        let mut ticker = tokio::time::interval(Duration::from_secs(2));
        loop {
            tokio::select! {
                () = addr_host.stopped() => break,
                _ = ticker.tick() => {
                    let next = collect_direct_addrs(&addr_ep.addr());
                    if next != last {
                        last = next.clone();
                        let _ = store::write_runtime_info(&store::IrohRuntimeInfo {
                            pid,
                            endpoint_id: addr_ep.id().to_string(),
                            direct_addrs: next,
                        });
                    }
                }
            }
        }
    });

    tokio::spawn(async move {
        loop {
            tokio::select! {
                () = host.stopped() => break,
                incoming = endpoint.accept() => {
                    let Some(incoming) = incoming else {
                        break;
                    };
                    let sock = socket.clone();
                    tokio::spawn(async move {
                        let Ok(conn) = incoming.await else {
                            return;
                        };
                        handle_connection(conn, sock).await;
                    });
                }
            }
        }
        store::clear_runtime_info(pid);
        endpoint.close().await;
    });

    Ok(endpoint_id)
}

async fn handle_connection(conn: Connection, socket: PathBuf) {
    let peer_id = conn.remote_id().to_string();
    loop {
        let Ok((send, recv)) = conn.accept_bi().await else {
            break;
        };
        let sock = socket.clone();
        let peer = peer_id.clone();
        tokio::spawn(async move {
            handle_stream(send, recv, peer, sock).await;
        });
    }
}

async fn read_handshake_line(recv: &mut RecvStream) -> Result<String, String> {
    let mut buf = Vec::with_capacity(256);
    let mut byte = [0u8; 1];
    loop {
        match recv
            .read(&mut byte)
            .await
            .map_err(|e| format!("read handshake: {e}"))?
        {
            None | Some(0) => return Err("unexpected EOF during handshake".into()),
            Some(_) => {}
        }
        if byte[0] == b'\n' {
            break;
        }
        buf.push(byte[0]);
        if buf.len() > MAX_HANDSHAKE_BYTES {
            return Err("handshake line exceeded size limit".into());
        }
    }
    String::from_utf8(buf).map_err(|_| "invalid UTF-8 handshake".into())
}

pub(super) async fn send_response(
    send: &mut SendStream,
    resp: &IrohHandshakeResponse,
) -> Result<(), String> {
    let mut line = serde_json::to_vec(resp).map_err(|e| e.to_string())?;
    line.push(b'\n');
    send.write_all(&line)
        .await
        .map_err(|e| format!("write handshake response: {e}"))?;
    send.flush()
        .await
        .map_err(|e| format!("flush handshake response: {e}"))
}

async fn handle_stream(
    mut send: SendStream,
    mut recv: RecvStream,
    peer_id: String,
    socket: PathBuf,
) {
    let line = match tokio::time::timeout(HANDSHAKE_TIMEOUT, read_handshake_line(&mut recv)).await {
        Ok(Ok(line)) => line,
        _ => {
            let _ = send.finish();
            return;
        }
    };
    let req: IrohHandshakeRequest = match serde_json::from_str(&line) {
        Ok(req) => req,
        Err(_) => {
            let _ = send_response(
                &mut send,
                &IrohHandshakeResponse {
                    ok: false,
                    code: Some("bad_handshake".into()),
                    error: Some("Malformed remote handshake request.".into()),
                    paired: false,
                },
            )
            .await;
            let _ = send.finish();
            return;
        }
    };

    if req.v != HANDSHAKE_VERSION {
        let _ = send_response(
            &mut send,
            &IrohHandshakeResponse {
                ok: false,
                code: Some("protocol_mismatch".into()),
                error: Some(format!(
                    "Unsupported remote handshake version {} (server expects {HANDSHAKE_VERSION}).",
                    req.v
                )),
                paired: false,
            },
        )
        .await;
        let _ = send.finish();
        return;
    }

    let paired = match req.mode.as_str() {
        "pair" => {
            let Some(token) = req.token.as_deref() else {
                let _ = send_response(
                    &mut send,
                    &IrohHandshakeResponse {
                        ok: false,
                        code: Some("pair_invalid".into()),
                        error: Some("Missing pairing token.".into()),
                        paired: false,
                    },
                )
                .await;
                let _ = send.finish();
                return;
            };
            match store::consume_pair_token_and_allow(token, &peer_id, req.label) {
                Ok(Some(_)) => true,
                Ok(None) => {
                    let _ = send_response(
                        &mut send,
                        &IrohHandshakeResponse {
                            ok: false,
                            code: Some("pair_invalid".into()),
                            error: Some(
                                "Pairing ticket is invalid, expired, or already used. Run `termleveld service pair` on the server to generate a new ticket."
                                    .into(),
                            ),
                            paired: false,
                        },
                    )
                    .await;
                    let _ = send.finish();
                    return;
                }
                Err(err) => {
                    let _ = send_response(
                        &mut send,
                        &IrohHandshakeResponse {
                            ok: false,
                            code: Some("server_error".into()),
                            error: Some(err),
                            paired: false,
                        },
                    )
                    .await;
                    let _ = send.finish();
                    return;
                }
            }
        }
        "grpc" => match store::is_peer_authorized(&peer_id) {
            Ok(true) => false,
            Ok(false) => {
                let _ = send_response(
                    &mut send,
                    &IrohHandshakeResponse {
                        ok: false,
                        code: Some("peer_unauthorized".into()),
                        error: Some(format!(
                            "Client {peer_id} is not authorized on this host. Run `termleveld service allow {peer_id}` or connect with a fresh `termleveld service pair` ticket."
                        )),
                        paired: false,
                    },
                )
                .await;
                let _ = send.finish();
                return;
            }
            Err(err) => {
                let _ = send_response(
                    &mut send,
                    &IrohHandshakeResponse {
                        ok: false,
                        code: Some("server_error".into()),
                        error: Some(err),
                        paired: false,
                    },
                )
                .await;
                let _ = send.finish();
                return;
            }
        },
        "tcp_forward" => {
            forward::handle_tcp_forward(send, recv, &peer_id, &req).await;
            return;
        }
        _ => {
            let _ = send_response(
                &mut send,
                &IrohHandshakeResponse {
                    ok: false,
                    code: Some("bad_handshake".into()),
                    error: Some("Unknown remote handshake mode.".into()),
                    paired: false,
                },
            )
            .await;
            let _ = send.finish();
            return;
        }
    };

    let Ok(mut unix) = UnixStream::connect(&socket).await else {
        let _ = send_response(
            &mut send,
            &IrohHandshakeResponse {
                ok: false,
                code: Some("daemon_unavailable".into()),
                error: Some("Local termleveld Unix socket is unavailable.".into()),
                paired,
            },
        )
        .await;
        let _ = send.finish();
        return;
    };

    if send_response(
        &mut send,
        &IrohHandshakeResponse {
            ok: true,
            code: None,
            error: None,
            paired,
        },
    )
    .await
    .is_err()
    {
        let _ = send.finish();
        return;
    }

    let mut quic = BiStream { recv, send };
    let _ = tokio::io::copy_bidirectional(&mut quic, &mut unix).await;
    let _ = quic.send.finish();
}
