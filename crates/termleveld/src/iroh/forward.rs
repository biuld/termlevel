//! Direct TCP port-forwarding handler over authenticated Iroh QUIC bi-streams.
//!
//! Each accepted `"tcp_forward"` QUIC bi-stream dials `target_host:target_port`
//! on the remote host and bridges raw TCP bytes directly without HTTP/2 or
//! protobuf framing overhead.

use super::{
    server::{BiStream, send_response},
    store,
};
use iroh::endpoint::{RecvStream, SendStream};
use std::{
    sync::{Arc, OnceLock},
    time::Duration,
};
use termlevel_protocol::iroh::{
    IrohHandshakeRequest, IrohHandshakeResponse, normalize_forward_host,
};
use tokio::{net::TcpStream, sync::Semaphore};

const DIAL_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_CONCURRENT_TCP_FORWARDS: usize = 256;

fn forward_semaphore() -> &'static Arc<Semaphore> {
    static SEM: OnceLock<Arc<Semaphore>> = OnceLock::new();
    SEM.get_or_init(|| Arc::new(Semaphore::new(MAX_CONCURRENT_TCP_FORWARDS)))
}

async fn reject(send: &mut SendStream, code: &str, error: impl Into<String>) {
    let _ = send_response(
        send,
        &IrohHandshakeResponse {
            ok: false,
            code: Some(code.into()),
            error: Some(error.into()),
            paired: false,
        },
    )
    .await;
    let _ = send.finish();
}

pub(super) async fn handle_tcp_forward(
    mut send: SendStream,
    recv: RecvStream,
    peer_id: &str,
    req: &IrohHandshakeRequest,
) {
    match store::is_peer_authorized(peer_id) {
        Ok(true) => {}
        Ok(false) => {
            reject(
                &mut send,
                "peer_unauthorized",
                format!(
                    "Client {peer_id} is not authorized on this host. Run `termleveld service allow {peer_id}` or connect with a fresh `termleveld service pair` ticket."
                ),
            )
            .await;
            return;
        }
        Err(err) => {
            reject(&mut send, "server_error", err).await;
            return;
        }
    }

    let target_host = match normalize_forward_host(req.target_host.as_deref()) {
        Ok(host) => host,
        Err(err) => {
            reject(&mut send, "invalid_target", err).await;
            return;
        }
    };
    let Some(target_port) = req.target_port.filter(|&p| p > 0) else {
        reject(
            &mut send,
            "invalid_target",
            "Missing or invalid target port (expected 1-65535).",
        )
        .await;
        return;
    };

    let Ok(_permit) = Arc::clone(forward_semaphore()).try_acquire_owned() else {
        reject(
            &mut send,
            "forward_limit",
            "Too many concurrent forwarded TCP connections on this host.",
        )
        .await;
        return;
    };

    let mut tcp = match tokio::time::timeout(
        DIAL_TIMEOUT,
        TcpStream::connect((target_host.as_str(), target_port)),
    )
    .await
    {
        Ok(Ok(stream)) => stream,
        Ok(Err(err)) => {
            let code = if err.kind() == std::io::ErrorKind::ConnectionRefused {
                "dial_refused"
            } else {
                "dial_failed"
            };
            reject(
                &mut send,
                code,
                format!("Could not connect to {target_host}:{target_port}: {err}"),
            )
            .await;
            return;
        }
        Err(_) => {
            reject(
                &mut send,
                "dial_timeout",
                format!("Timed out connecting to {target_host}:{target_port}."),
            )
            .await;
            return;
        }
    };
    let _ = tcp.set_nodelay(true);

    if send_response(
        &mut send,
        &IrohHandshakeResponse {
            ok: true,
            code: None,
            error: None,
            paired: false,
        },
    )
    .await
    .is_err()
    {
        let _ = send.finish();
        return;
    }

    let mut quic = BiStream { recv, send };
    let _ = tokio::io::copy_bidirectional(&mut quic, &mut tcp).await;
    let _ = quic.send.finish();
}
