//! Client-side direct TCP port-forwarding over an active Iroh QUIC connection.

use super::{HANDSHAKE_TIMEOUT, IrohBiStream, read_handshake_line};
use crate::core_client::CoreClient;
use iroh::endpoint::Connection;
use termlevel_protocol::iroh::{
    HANDSHAKE_VERSION, IrohHandshakeRequest, IrohHandshakeResponse, normalize_forward_host,
};
use tokio::io::AsyncWriteExt;

pub(crate) async fn open_tcp_forward_on(
    conn: &Connection,
    target_host: &str,
    target_port: u16,
) -> Result<IrohBiStream, String> {
    if target_port == 0 {
        return Err("Target port must be between 1 and 65535.".into());
    }
    let normalized_host = normalize_forward_host(Some(target_host))?;
    let (mut send, mut recv) = conn
        .open_bi()
        .await
        .map_err(|e| format!("Failed to open forward stream: {e}"))?;

    let req = IrohHandshakeRequest {
        v: HANDSHAKE_VERSION,
        mode: "tcp_forward".into(),
        token: None,
        label: None,
        target_host: Some(normalized_host),
        target_port: Some(target_port),
    };
    let mut frame =
        serde_json::to_vec(&req).map_err(|e| format!("Failed to encode forward handshake: {e}"))?;
    frame.push(b'\n');
    send.write_all(&frame)
        .await
        .map_err(|e| format!("Failed to send forward handshake: {e}"))?;
    let _ = send.flush().await;

    let resp_line =
        match tokio::time::timeout(HANDSHAKE_TIMEOUT, read_handshake_line(&mut recv)).await {
            Ok(Ok(line)) => line,
            Ok(Err(detail)) => return Err(format!("Remote forward handshake failed: {detail}")),
            Err(_) => return Err("Timed out waiting for remote port-forward response.".into()),
        };

    let resp: IrohHandshakeResponse = serde_json::from_str(&resp_line)
        .map_err(|e| format!("Invalid port-forward handshake response: {e}"))?;

    if !resp.ok {
        let code = resp.code.as_deref().unwrap_or("forward_failed");
        let summary = resp
            .error
            .unwrap_or_else(|| format!("Remote host rejected port forward ({code})."));
        return Err(summary);
    }

    Ok(IrohBiStream { recv, send })
}

impl CoreClient {
    /// Returns true when this host is a connected remote daemon advertising `"port-forward"`.
    pub(crate) fn supports_port_forward(&self) -> bool {
        !self.is_local() && self.has_capability("port-forward")
    }

    /// Opens a direct raw TCP tunnel to `target_host:target_port` on this remote host
    /// using an independent QUIC bi-stream on the live Iroh connection.
    pub(crate) async fn open_tcp_forward(
        &self,
        target_host: &str,
        target_port: u16,
    ) -> Result<IrohBiStream, String> {
        if self.is_local() {
            return Err("Port forwarding is only available for remote hosts.".into());
        }
        let conn = {
            let guard = self.conn.lock().unwrap();
            guard.as_ref().filter(|c| !c.is_closed()).cloned()
        }
        .ok_or_else(|| "Remote host is disconnected.".to_owned())?;
        let guard = conn
            .transport_guard
            .as_ref()
            .ok_or_else(|| "Remote host does not have an active QUIC transport.".to_owned())?;
        guard.open_tcp_forward(target_host, target_port).await
    }
}
