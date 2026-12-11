//! End-to-end integration tests for `tcp_forward` over direct local Iroh QUIC streams.

use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayMode, SecretKey,
    endpoint::{Connection, RecvStream, SendStream, presets},
};
use std::{
    net::SocketAddr,
    path::PathBuf,
    process::Command,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use termlevel_protocol::iroh::{
    HANDSHAKE_VERSION, IROH_ALPN, IrohHandshakeRequest, IrohHandshakeResponse, IrohTicket,
    MAX_HANDSHAKE_BYTES,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_termleveld")
}

fn unique_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .subsec_nanos();
    std::env::temp_dir().join(format!("tl-pf-{tag}-{}-{nanos}", std::process::id()))
}

struct DaemonGuard {
    dir: PathBuf,
    sock: PathBuf,
}

impl Drop for DaemonGuard {
    fn drop(&mut self) {
        let _ = Command::new(bin())
            .env("TERMLEVEL_IROH_DIR", &self.dir)
            .args(["shutdown", "--socket"])
            .arg(&self.sock)
            .output();
        let _ = std::fs::remove_dir_all(&self.dir);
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

async fn open_stream_with_handshake(
    conn: &Connection,
    req: IrohHandshakeRequest,
) -> (IrohHandshakeResponse, SendStream, RecvStream) {
    let (mut send, mut recv) = conn.open_bi().await.expect("open bi-stream");
    let mut frame = serde_json::to_vec(&req).unwrap();
    frame.push(b'\n');
    send.write_all(&frame).await.unwrap();
    send.flush().await.unwrap();
    let line = tokio::time::timeout(Duration::from_secs(10), read_line(&mut recv))
        .await
        .expect("handshake response timeout");
    let resp: IrohHandshakeResponse = serde_json::from_str(&line).expect("parse response");
    (resp, send, recv)
}

async fn connect_direct(client_key: SecretKey, ticket: &IrohTicket) -> (Endpoint, Connection) {
    let endpoint = Endpoint::builder(presets::N0)
        .secret_key(client_key)
        .relay_mode(RelayMode::Disabled)
        .bind()
        .await
        .expect("bind direct iroh endpoint");
    let id: EndpointId = ticket.id.parse().expect("valid endpoint id");
    let mut addr = EndpointAddr::new(id);
    for raw in &ticket.addrs {
        if let Ok(sock) = raw.parse::<SocketAddr>() {
            addr = addr.with_ip_addr(sock);
            addr = addr.with_ip_addr(SocketAddr::from(([127, 0, 0, 1], sock.port())));
        }
    }
    let conn = tokio::time::timeout(Duration::from_secs(15), endpoint.connect(addr, IROH_ALPN))
        .await
        .expect("direct connect timeout")
        .expect("direct connect failed");
    (endpoint, conn)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tcp_forward_echo_half_close_concurrency_and_errors() {
    let dir = unique_dir("e2e");
    std::fs::create_dir_all(&dir).unwrap();
    let sock = dir.join("daemon.sock");
    let _guard = DaemonGuard {
        dir: dir.clone(),
        sock: sock.clone(),
    };

    // Start a real local TCP echo server that reads until client EOF (half-close),
    // writes a prefix + echoed payload, then closes cleanly.
    let echo_listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let echo_port = echo_listener.local_addr().unwrap().port();
    let echo_task = tokio::spawn(async move {
        while let Ok((mut stream, _)) = echo_listener.accept().await {
            tokio::spawn(async move {
                let mut req = Vec::new();
                if stream.read_to_end(&mut req).await.is_ok() {
                    let mut reply = b"echo:".to_vec();
                    reply.extend_from_slice(&req);
                    let _ = stream.write_all(&reply).await;
                    let _ = stream.shutdown().await;
                }
            });
        }
    });

    // Reserve an unused port so we can reliably test `dial_refused`.
    let closed_port = {
        let tmp = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        tmp.local_addr().unwrap().port()
    };

    let start = Command::new(bin())
        .env("TERMLEVEL_IROH_DIR", &dir)
        .args(["daemon", "--remote", "--socket"])
        .arg(&sock)
        .status()
        .expect("spawn daemon --remote");
    assert!(start.success(), "termleveld daemon --remote failed");

    // Wait briefly for direct address hints to appear in runtime.json.
    let deadline = Instant::now() + Duration::from_secs(5);
    let ticket = loop {
        let pair = Command::new(bin())
            .env("TERMLEVEL_IROH_DIR", &dir)
            .args(["service", "pair", "--json"])
            .output()
            .expect("generate ticket");
        assert!(pair.status.success());
        let json: serde_json::Value = serde_json::from_slice(&pair.stdout).unwrap();
        let parsed = IrohTicket::parse(json["ticket"].as_str().unwrap()).unwrap();
        if !parsed.addrs.is_empty() || Instant::now() >= deadline {
            break parsed;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    assert!(
        !ticket.addrs.is_empty(),
        "expected local daemon to advertise direct UDP addresses"
    );

    let client_key = SecretKey::generate();
    let client_id = client_key.public().to_string();

    // 1. Unauthorized client is rejected for tcp_forward.
    let (ep1, conn1) = connect_direct(client_key.clone(), &ticket).await;
    let (resp, _, _) = open_stream_with_handshake(
        &conn1,
        IrohHandshakeRequest {
            v: HANDSHAKE_VERSION,
            mode: "tcp_forward".into(),
            token: None,
            label: None,
            target_host: Some("127.0.0.1".into()),
            target_port: Some(echo_port),
        },
    )
    .await;
    assert!(!resp.ok);
    assert_eq!(resp.code.as_deref(), Some("peer_unauthorized"));

    // Authorize the client key directly via CLI allowlist.
    let allow = Command::new(bin())
        .env("TERMLEVEL_IROH_DIR", &dir)
        .args(["service", "allow", &client_id, "--label", "portfwd-test"])
        .status()
        .expect("allow client");
    assert!(allow.success());

    // 2. Concurrent forwarded streams with full-duplex + half-close propagation.
    let mut handles = Vec::new();
    for idx in 0..8usize {
        let conn = conn1.clone();
        handles.push(tokio::spawn(async move {
            let (resp, mut send, mut recv) = open_stream_with_handshake(
                &conn,
                IrohHandshakeRequest {
                    v: HANDSHAKE_VERSION,
                    mode: "tcp_forward".into(),
                    token: None,
                    label: None,
                    target_host: Some("127.0.0.1".into()),
                    target_port: Some(echo_port),
                },
            )
            .await;
            assert!(resp.ok, "tcp_forward failed: {:?}", resp.error);
            let payload = format!("hello-stream-{idx}");
            send.write_all(payload.as_bytes()).await.unwrap();
            // Propagate half-close (FIN) so the echo server finishes reading and replies.
            send.finish().unwrap();
            let reply = recv.read_to_end(1024).await.unwrap();
            assert_eq!(reply, format!("echo:{payload}").as_bytes());
        }));
    }
    for h in handles {
        h.await.unwrap();
    }

    // 3. Closed target port returns `dial_refused`.
    let (resp_closed, _, _) = open_stream_with_handshake(
        &conn1,
        IrohHandshakeRequest {
            v: HANDSHAKE_VERSION,
            mode: "tcp_forward".into(),
            token: None,
            label: None,
            target_host: Some("127.0.0.1".into()),
            target_port: Some(closed_port),
        },
    )
    .await;
    assert!(!resp_closed.ok);
    assert_eq!(resp_closed.code.as_deref(), Some("dial_refused"));

    // 4. Invalid port (0) returns `invalid_target`.
    let (resp_invalid, _, _) = open_stream_with_handshake(
        &conn1,
        IrohHandshakeRequest {
            v: HANDSHAKE_VERSION,
            mode: "tcp_forward".into(),
            token: None,
            label: None,
            target_host: Some("127.0.0.1".into()),
            target_port: Some(0),
        },
    )
    .await;
    assert!(!resp_invalid.ok);
    assert_eq!(resp_invalid.code.as_deref(), Some("invalid_target"));

    conn1.close(0u32.into(), b"done");
    ep1.close().await;
    echo_task.abort();
}
