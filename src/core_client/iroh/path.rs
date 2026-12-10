//! Live Iroh QUIC path inspection (direct IP vs. relay) and path-change watcher.

use iroh::{TransportAddr, endpoint::Connection};
use tokio::task::JoinHandle;
use tokio_stream::StreamExt;

/// Snapshot of the currently selected Iroh QUIC network path for a remote host.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct IrohPathSnapshot {
    /// `"direct"` when application traffic uses a direct IP/UDP path, `"relay"` when relayed.
    pub(crate) route: &'static str,
    /// Selected remote transport endpoint (`ip:port` for direct, or relay URL for relay).
    pub(crate) remote_addr: Option<String>,
    /// Selected path RTT in milliseconds when known.
    pub(crate) rtt_ms: Option<u32>,
}

pub(crate) fn format_transport_addr(addr: &TransportAddr) -> String {
    match addr {
        TransportAddr::Ip(sock) => sock.to_string(),
        TransportAddr::Relay(url) => url.to_string(),
        other => format!("{other:?}"),
    }
}

/// Inspects a live Iroh connection's selected path to report direct vs. relay routing.
pub(crate) fn snapshot_connection_path(conn: &Connection) -> Option<IrohPathSnapshot> {
    let paths = conn.paths();
    let selected = paths
        .iter()
        .find(|p| p.is_selected())
        .or_else(|| paths.iter().find(|p| p.is_ip()))
        .or_else(|| paths.iter().next())?;
    let route = if selected.is_ip() {
        "direct"
    } else if selected.is_relay() {
        "relay"
    } else {
        return None;
    };
    let remote_addr = Some(format_transport_addr(selected.remote_addr()));
    let rtt_ms = selected.rtt().as_millis();
    let rtt_ms = (rtt_ms > 0).then(|| rtt_ms.min(u32::MAX as u128) as u32);
    Some(IrohPathSnapshot {
        route,
        remote_addr,
        rtt_ms,
    })
}

/// Watches live Iroh path transitions (e.g. relay -> direct holepunch upgrade)
/// and emits `hosts_changed` so UI badges update without polling.
pub(crate) fn spawn_connection_path_watcher(conn: Connection, host_id: String) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut stream = conn.paths_stream();
        let mut last: Option<(bool, Option<String>)> = None;
        while let Some(paths) = stream.next().await {
            let selected = paths
                .iter()
                .find(|p| p.is_selected())
                .or_else(|| paths.iter().find(|p| p.is_ip()))
                .or_else(|| paths.iter().next());
            let current =
                selected.map(|p| (p.is_ip(), Some(format_transport_addr(p.remote_addr()))));
            if last.is_some() && current != last {
                crate::core_client::watch::daemon::emit_host_changed(&host_id);
            }
            last = current;
        }
    })
}

#[cfg(test)]
mod tests {
    use super::format_transport_addr;
    use iroh::TransportAddr;
    use std::net::SocketAddr;

    #[test]
    fn formats_ip_and_relay_transport_addresses() {
        let sock: SocketAddr = "192.168.1.42:51820".parse().unwrap();
        assert_eq!(
            format_transport_addr(&TransportAddr::Ip(sock)),
            "192.168.1.42:51820"
        );
        let relay: iroh::RelayUrl = "https://relay.example.com".parse().unwrap();
        assert_eq!(
            format_transport_addr(&TransportAddr::Relay(relay)),
            "https://relay.example.com/"
        );
    }
}
