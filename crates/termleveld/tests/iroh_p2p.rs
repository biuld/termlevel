//! Integration tests for `termleveld iroh` CLI state management and live Iroh P2P gRPC transport.
//!
//! Run the live P2P test (either against a local daemon via n0 relay, or against a remote
//! Linux daemon by passing `TERMLEVEL_IROH_TEST_TICKET=<ticket>`):
//! ```sh
//! cargo test -p termleveld --test iroh_p2p -- --ignored --nocapture
//! ```

use hyper_util::rt::TokioIo;
use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayMap, RelayMode, RelayUrl, SecretKey,
    endpoint::{RecvStream, SendStream, presets},
};
use std::{
    env, io,
    net::SocketAddr,
    path::PathBuf,
    pin::Pin,
    process::Command,
    sync::Mutex,
    task::{Context, Poll},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use termlevel_protocol::{
    delta::{apply_delta, build_accessible_text},
    iroh::{
        HANDSHAKE_VERSION, IROH_ALPN, IrohHandshakeRequest, IrohHandshakeResponse, IrohTicket,
        MAX_HANDSHAKE_BYTES,
    },
    pb::{
        Empty, InputCommand, SessionId, SessionOpenRequest, ViewportCommand, ViewportSubscribe,
        daemon_service_client::DaemonServiceClient, input_command::Payload as InputPayload,
        session_service_client::SessionServiceClient, viewport_command::Payload as VpPayload,
        viewport_service_client::ViewportServiceClient,
    },
};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio_stream::{StreamExt, wrappers::UnboundedReceiverStream};
use tonic::{
    codec::CompressionEncoding,
    transport::{Channel, Endpoint as TonicEndpoint, Uri},
};
use tower::service_fn;

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_termleveld")
}

fn unique_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    std::env::temp_dir().join(format!(
        "termlevel-iroh-{tag}-{}-{nanos}",
        std::process::id()
    ))
}

struct DirGuard(PathBuf);
impl Drop for DirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct IrohBiStream {
    recv: RecvStream,
    send: SendStream,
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

async fn read_line(recv: &mut RecvStream) -> String {
    let mut buf = Vec::new();
    let mut b = [0u8; 1];
    loop {
        match recv.read(&mut b).await.expect("read handshake") {
            None | Some(0) => panic!("unexpected EOF during handshake"),
            Some(_) => {}
        }
        if b[0] == b'\n' {
            break;
        }
        buf.push(b[0]);
        assert!(buf.len() <= MAX_HANDSHAKE_BYTES);
    }
    String::from_utf8(buf).expect("valid UTF-8 handshake")
}

async fn dial_handshake(
    client_key: SecretKey,
    server_id: &str,
    relay_url: Option<&str>,
    direct_addrs: &[String],
    disable_relay: bool,
    req: IrohHandshakeRequest,
) -> (
    Endpoint,
    iroh::endpoint::Connection,
    IrohHandshakeResponse,
    Option<IrohBiStream>,
) {
    let parsed_relay: Option<RelayUrl> = relay_url.map(|u| u.parse().expect("valid relay url"));
    let relay_mode = if disable_relay {
        RelayMode::Disabled
    } else {
        match &parsed_relay {
            Some(url) => RelayMode::Custom(RelayMap::from(url.clone())),
            None => RelayMode::Default,
        }
    };
    let endpoint = Endpoint::builder(presets::N0)
        .secret_key(client_key)
        .relay_mode(relay_mode)
        .bind()
        .await
        .expect("bind client iroh endpoint");
    let id: EndpointId = server_id.parse().expect("valid server endpoint id");
    let mut addr = EndpointAddr::new(id);
    if !disable_relay && let Some(url) = parsed_relay {
        addr = addr.with_relay_url(url);
    }
    for raw in direct_addrs {
        if let Ok(sock) = raw.parse::<SocketAddr>() {
            addr = addr.with_ip_addr(sock);
        }
    }
    let conn = tokio::time::timeout(Duration::from_secs(20), endpoint.connect(addr, IROH_ALPN))
        .await
        .expect("iroh connect timed out")
        .expect("iroh connect failed");
    let (mut send, mut recv) = conn.open_bi().await.expect("open bi-stream");
    let mut frame = serde_json::to_vec(&req).unwrap();
    frame.push(b'\n');
    send.write_all(&frame).await.unwrap();
    send.flush().await.unwrap();
    let line = tokio::time::timeout(Duration::from_secs(10), read_line(&mut recv))
        .await
        .expect("handshake response timeout");
    let resp: IrohHandshakeResponse = serde_json::from_str(&line).expect("parse response");
    let stream = resp.ok.then_some(IrohBiStream { recv, send });
    (endpoint, conn, resp, stream)
}

async fn channel_from_stream(stream: IrohBiStream) -> Channel {
    let slot = Mutex::new(Some(stream));
    TonicEndpoint::try_from("http://[::]:50051")
        .unwrap()
        .connect_with_connector(service_fn(move |_: Uri| {
            let io = slot.lock().unwrap().take();
            async move {
                let io = io.ok_or_else(|| io::Error::other("stream consumed"))?;
                Ok::<_, io::Error>(TokioIo::new(io))
            }
        }))
        .await
        .expect("connect tonic over iroh bi-stream")
}

#[test]
fn iroh_cli_manages_identity_pairing_tickets_and_peer_allowlist() {
    let dir = unique_dir("cli");
    let _guard = DirGuard(dir.clone());

    let run = |args: &[&str]| {
        Command::new(bin())
            .env("TERMLEVEL_IROH_DIR", &dir)
            .args(args)
            .output()
            .expect("run termleveld iroh")
    };

    let id1 = run(&["iroh", "id"]);
    assert!(
        id1.status.success(),
        "{}",
        String::from_utf8_lossy(&id1.stderr)
    );
    let endpoint_id = String::from_utf8(id1.stdout).unwrap().trim().to_owned();
    assert_eq!(endpoint_id.len(), 64);

    // Identity is persistent across invocations.
    let id2 = run(&["iroh", "id"]);
    assert_eq!(String::from_utf8(id2.stdout).unwrap().trim(), endpoint_id);

    // Enable with custom relay URL.
    let enable = run(&["iroh", "enable", "--relay-url", "https://relay.example.com"]);
    assert!(enable.status.success());

    let status = run(&["iroh", "status", "--json"]);
    assert!(status.status.success());
    let status_json: serde_json::Value = serde_json::from_slice(&status.stdout).unwrap();
    assert_eq!(status_json["enabled"], true);
    assert_eq!(status_json["endpoint_id"], endpoint_id);
    assert_eq!(status_json["relay_url"], "https://relay.example.com");
    assert_eq!(status_json["authorized_peers"], 0);

    // Generate pairing ticket with explicit direct address hint and verify decoding.
    let pair = run(&[
        "iroh",
        "pair",
        "--ttl",
        "120",
        "--label",
        "dev-linux",
        "--addr",
        "192.168.64.2:41234",
        "--json",
    ]);
    assert!(pair.status.success());
    let pair_json: serde_json::Value = serde_json::from_slice(&pair.stdout).unwrap();
    let ticket = IrohTicket::parse(pair_json["ticket"].as_str().unwrap()).expect("parse ticket");
    assert_eq!(ticket.id, endpoint_id);
    assert_eq!(ticket.relay.as_deref(), Some("https://relay.example.com"));
    assert_eq!(ticket.addrs, vec!["192.168.64.2:41234"]);
    assert!(ticket.token.is_some());
    assert_eq!(ticket.label.as_deref(), Some("dev-linux"));

    // Allow, list, and revoke a peer.
    let peer_id = "b".repeat(64);
    assert!(
        run(&["iroh", "allow", &peer_id, "--label", "my-mac"])
            .status
            .success()
    );
    let peers = run(&["iroh", "peers", "--json"]);
    let peers_json: serde_json::Value = serde_json::from_slice(&peers.stdout).unwrap();
    assert_eq!(peers_json.as_array().unwrap().len(), 1);
    assert_eq!(peers_json[0]["id"], peer_id);
    assert_eq!(peers_json[0]["label"], "my-mac");

    assert!(run(&["iroh", "revoke", &peer_id]).status.success());
    let peers_after = run(&["iroh", "peers", "--json"]);
    let peers_after_json: serde_json::Value = serde_json::from_slice(&peers_after.stdout).unwrap();
    assert!(peers_after_json.as_array().unwrap().is_empty());

    assert!(run(&["iroh", "disable"]).status.success());
    let status_disabled = run(&["iroh", "status", "--json"]);
    let disabled_json: serde_json::Value = serde_json::from_slice(&status_disabled.stdout).unwrap();
    assert_eq!(disabled_json["enabled"], false);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires Iroh relay/network connectivity or TERMLEVEL_IROH_TEST_TICKET"]
async fn live_iroh_p2p_pair_authorize_and_stream_grpc_pty() {
    let external_ticket = env::var("TERMLEVEL_IROH_TEST_TICKET").ok();
    let mut local_guard: Option<(PathBuf, PathBuf)> = None;

    let ticket = if let Some(raw) = external_ticket {
        IrohTicket::parse(&raw).expect("parse TERMLEVEL_IROH_TEST_TICKET")
    } else {
        let dir = unique_dir("live");
        std::fs::create_dir_all(&dir).unwrap();
        let sock = dir.join("daemon.sock");
        let start = Command::new(bin())
            .env("TERMLEVEL_IROH_DIR", &dir)
            .args(["daemon", "--iroh", "--socket"])
            .arg(&sock)
            .status()
            .expect("spawn daemon --iroh");
        assert!(start.success(), "termleveld daemon --iroh failed");
        let pair = Command::new(bin())
            .env("TERMLEVEL_IROH_DIR", &dir)
            .args(["iroh", "pair", "--json"])
            .output()
            .expect("generate pairing ticket");
        assert!(pair.status.success());
        let json: serde_json::Value = serde_json::from_slice(&pair.stdout).unwrap();
        let parsed = IrohTicket::parse(json["ticket"].as_str().unwrap()).unwrap();
        // Give the server endpoint a moment to register with its home relay.
        tokio::time::sleep(Duration::from_secs(2)).await;
        local_guard = Some((dir, sock));
        parsed
    };

    let client_key = SecretKey::generate();
    let token = ticket
        .token
        .clone()
        .expect("pairing ticket must include one-time token");
    let disable_relay = env::var("TERMLEVEL_IROH_TEST_DIRECT_ONLY")
        .is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));

    // 1. Before pairing, plain `grpc` mode must be rejected as unauthorized.
    let (ep1, conn1, resp1, stream1) = dial_handshake(
        client_key.clone(),
        &ticket.id,
        ticket.relay.as_deref(),
        &ticket.addrs,
        disable_relay,
        IrohHandshakeRequest {
            v: HANDSHAKE_VERSION,
            mode: "grpc".into(),
            token: None,
            label: None,
        },
    )
    .await;
    assert!(!resp1.ok);
    assert_eq!(resp1.code.as_deref(), Some("peer_unauthorized"));
    assert!(stream1.is_none());
    conn1.close(0u32.into(), b"done");
    ep1.close().await;

    // 2. Pair with the one-time ticket and immediately run gRPC over the paired stream!
    let (ep2, conn2, resp2, stream2) = dial_handshake(
        client_key.clone(),
        &ticket.id,
        ticket.relay.as_deref(),
        &ticket.addrs,
        disable_relay,
        IrohHandshakeRequest {
            v: HANDSHAKE_VERSION,
            mode: "pair".into(),
            token: Some(token.clone()),
            label: Some("iroh-test-client".into()),
        },
    )
    .await;
    assert!(resp2.ok, "pair failed: {:?}", resp2.error);
    assert!(resp2.paired);
    let ch2 = channel_from_stream(stream2.unwrap()).await;
    let mut daemon = DaemonServiceClient::new(ch2)
        .send_compressed(CompressionEncoding::Zstd)
        .accept_compressed(CompressionEncoding::Zstd);
    let status = daemon.get_status(Empty {}).await.unwrap().into_inner();
    assert!(status.capabilities.iter().any(|c| c == "iroh"));
    assert!(status.capabilities.iter().any(|c| c == "workspace"));
    conn2.close(0u32.into(), b"done");
    ep2.close().await;

    // 3. Reusing the consumed single-use token must fail with `pair_invalid`.
    let (ep3, conn3, resp3, stream3) = dial_handshake(
        SecretKey::generate(),
        &ticket.id,
        ticket.relay.as_deref(),
        &ticket.addrs,
        disable_relay,
        IrohHandshakeRequest {
            v: HANDSHAKE_VERSION,
            mode: "pair".into(),
            token: Some(token),
            label: None,
        },
    )
    .await;
    assert!(!resp3.ok);
    assert_eq!(resp3.code.as_deref(), Some("pair_invalid"));
    assert!(stream3.is_none());
    conn3.close(0u32.into(), b"done");
    ep3.close().await;

    // 4. Subsequent `grpc` connection from the paired client succeeds without any token and runs a real PTY!
    let (ep4, conn4, resp4, stream4) = dial_handshake(
        client_key,
        &ticket.id,
        ticket.relay.as_deref(),
        &ticket.addrs,
        disable_relay,
        IrohHandshakeRequest {
            v: HANDSHAKE_VERSION,
            mode: "grpc".into(),
            token: None,
            label: None,
        },
    )
    .await;
    assert!(resp4.ok, "authorized grpc failed: {:?}", resp4.error);
    assert!(!resp4.paired);
    let ch4 = channel_from_stream(stream4.unwrap()).await;
    let mut sessions = SessionServiceClient::new(ch4.clone())
        .send_compressed(CompressionEncoding::Zstd)
        .accept_compressed(CompressionEncoding::Zstd);
    let mut viewport = ViewportServiceClient::new(ch4)
        .send_compressed(CompressionEncoding::Zstd)
        .accept_compressed(CompressionEncoding::Zstd);

    let opened = sessions
        .open(SessionOpenRequest {
            cwd: "/tmp".into(),
            foreground: None,
            background: None,
            shell: Some("/bin/sh".into()),
            identity: None,
            group_id: None,
        })
        .await
        .unwrap()
        .into_inner();
    let session_id = opened.id.clone();

    let (vp_tx, vp_rx) = tokio::sync::mpsc::unbounded_channel();
    vp_tx
        .send(ViewportCommand {
            payload: Some(VpPayload::Subscribe(ViewportSubscribe {
                session_id: session_id.clone(),
                origin: 0,
                pinned: true,
            })),
        })
        .unwrap();
    let mut vp_stream = viewport
        .watch_viewport(UnboundedReceiverStream::new(vp_rx))
        .await
        .unwrap()
        .into_inner();

    let (in_tx, in_rx) = tokio::sync::mpsc::unbounded_channel();
    in_tx
        .send(InputCommand {
            session_id: session_id.clone(),
            payload: Some(InputPayload::Raw(
                b"printf 'IROH_P2P_OS=%s\\n' \"$(uname -s)\"\n".to_vec(),
            )),
        })
        .unwrap();
    let mut input_sessions = sessions.clone();
    let input_task = tokio::spawn(async move {
        let _ = input_sessions
            .stream_input(UnboundedReceiverStream::new(in_rx))
            .await;
    });

    let mut rows = Vec::new();
    let mut saw = false;
    let deadline = Instant::now() + Duration::from_secs(8);
    while Instant::now() < deadline {
        if let Ok(Some(Ok(update))) =
            tokio::time::timeout(Duration::from_millis(500), vp_stream.next()).await
        {
            rows = apply_delta(
                &rows,
                update.rows as usize,
                &update.styles,
                update.delta.as_ref(),
            );
            let _ = vp_tx.send(ViewportCommand {
                payload: Some(VpPayload::AckSeq(update.seq)),
            });
            if build_accessible_text(&rows, update.cols as usize).contains("IROH_P2P_OS=") {
                saw = true;
                break;
            }
        }
    }
    assert!(
        saw,
        "WatchViewport over Iroh P2P never delivered PTY output"
    );

    drop(vp_tx);
    drop(vp_stream);
    drop(in_tx);
    let _ = tokio::time::timeout(Duration::from_secs(1), input_task).await;
    sessions
        .close(SessionId { session_id })
        .await
        .expect("close pty session");
    conn4.close(0u32.into(), b"done");
    ep4.close().await;

    if let Some((dir, sock)) = local_guard {
        let _ = Command::new(bin())
            .args(["shutdown", "--socket"])
            .arg(&sock)
            .output();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
