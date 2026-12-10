//! Multi-host orchestration layer and NSH `Hosts` module: daemon connection
//! management, runtime policy synchronization, and per-host capability routing.

pub(crate) mod capabilities;
pub(crate) mod link_probe;
pub(crate) mod policy;

pub(crate) use capabilities::HostCapabilities;

use crate::{
    core_client::{
        HostStatusSnapshot,
        registry::{self, HostSpecRecord},
        watch::daemon::{self as sync_watch, SyncBatch},
    },
    sessions::SessionInfo,
};
use nsh_core::prelude::*;

/// Configuration for registering or testing a remote `termleveld` host.
#[derive(Clone, Debug, PartialEq, Eq, JsObject)]
pub struct HostSpec {
    pub id: String,
    pub label: String,
    /// Host kind (`"remote"`).
    pub kind: String,
    /// Remote Host ID (64-char hex) or `termlevel:v1:...` pairing ticket.
    pub target: String,
    /// Optional custom relay URL (`https://...`).
    pub relay_url: Option<String>,
    /// Optional direct `ip:port` UDP hints from a pairing ticket for LAN/public-IP bootstrap.
    pub direct_addrs: Option<Vec<String>>,
    /// Optional single-use pairing token (never persisted in settings).
    pub pair_token: Option<String>,
}

/// Live connection status and daemon metadata for one registered host.
#[derive(Clone, Debug, PartialEq, Eq, JsObject)]
pub struct HostStatusInfo {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub target: String,
    /// `"connected"`, `"connecting"`, `"disconnected"`, or `"error"`.
    pub state: String,
    pub daemon_version: Option<String>,
    pub daemon_pid: Option<u32>,
    pub daemon_stale: Option<bool>,
    pub home_dir: Option<String>,
    pub session_count: u64,
    pub capabilities: Vec<String>,
    pub error: Option<String>,
    /// Machine-readable error category (`"peer_unauthorized"`, `"host_unreachable"`, etc.).
    pub error_code: Option<String>,
    /// Raw diagnostic transport detail when available.
    pub error_detail: Option<String>,
    /// Active connection phase (`"remote"`, `"daemon"`, or `"local_daemon"`).
    pub connect_stage: Option<String>,
    /// Whether the most recent disconnect was an unexpected drop/crash rather than user-initiated.
    pub connection_lost: Option<bool>,
    /// Active remote QUIC route (`"direct"` or `"relay"`), `null` when local or disconnected.
    pub transport_mode: Option<String>,
    /// Active remote transport endpoint (`ip:port` for direct, relay URL for relay).
    pub transport_addr: Option<String>,
    /// Live round-trip latency of the selected remote path in milliseconds.
    pub rtt_ms: Option<u32>,
}

impl From<HostStatusSnapshot> for HostStatusInfo {
    fn from(s: HostStatusSnapshot) -> Self {
        Self {
            id: s.id,
            label: s.label,
            kind: s.kind,
            target: s.target,
            state: s.state,
            daemon_version: s.daemon_version,
            daemon_pid: s.daemon_pid,
            daemon_stale: Some(s.daemon_stale),
            home_dir: s.home_dir,
            session_count: s.session_count,
            capabilities: s.capabilities,
            error: s.error,
            error_code: s.error_code,
            error_detail: s.error_detail,
            connect_stage: s.connect_stage,
            connection_lost: Some(s.connection_lost),
            transport_mode: s.transport_mode,
            transport_addr: s.transport_addr,
            rtt_ms: s.rtt_ms,
        }
    }
}

fn to_record(spec: HostSpec) -> Result<HostSpecRecord, String> {
    let relay_url = spec
        .relay_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let direct_addrs = spec.direct_addrs.unwrap_or_default();
    let pair_token = spec
        .pair_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let raw_kind = spec.kind.trim().to_ascii_lowercase();
    let kind = if raw_kind.is_empty() || raw_kind == "iroh" {
        "remote".to_owned()
    } else {
        raw_kind
    };
    Ok(HostSpecRecord {
        id: spec.id.trim().to_owned(),
        label: if spec.label.trim().is_empty() {
            spec.target.trim().to_owned()
        } else {
            spec.label.trim().to_owned()
        },
        kind,
        target: spec.target.trim().to_owned(),
        relay_url,
        direct_addrs,
        pair_token,
    })
}

/// Coalesced low-frequency daemon state changes pushed to the UI sync coordinator.
#[derive(Clone, Debug, Default, PartialEq, JsObject)]
pub struct DaemonSyncBatch {
    /// Host IDs whose connection state, stage, error, or session count changed.
    pub hosts_changed: Vec<String>,
    /// Host IDs whose authoritative daemon group list changed.
    pub groups_changed: Vec<String>,
    /// Qualified session IDs explicitly removed by their daemon.
    pub sessions_removed: Vec<String>,
    /// Sessions newly created, reassigned to a group, or transitioned to exited.
    pub sessions_upserted: Vec<SessionInfo>,
    /// Whether aggregated notifications across local and connected remote hosts changed.
    pub notifications_changed: bool,
}

impl From<SyncBatch> for DaemonSyncBatch {
    fn from(b: SyncBatch) -> Self {
        Self {
            hosts_changed: b.hosts_changed,
            groups_changed: b.groups_changed,
            sessions_removed: b.sessions_removed,
            sessions_upserted: b.sessions_upserted,
            notifications_changed: b.notifications_changed,
        }
    }
}

/// Remote daemon connection registry.
#[module]
pub struct Hosts;

#[module]
impl Hosts {
    /// Lists the local host and every registered remote host with its current status.
    pub fn list() -> Vec<HostStatusInfo> {
        registry::list_hosts().into_iter().map(Into::into).collect()
    }

    /// Registers or updates a remote host configuration without connecting immediately.
    pub fn upsert(spec: HostSpec) -> Result<(), String> {
        let record = to_record(spec)?;
        registry::upsert_host(record)
    }

    /// Disconnects and removes a registered remote host.
    pub fn remove(id: String) -> Result<(), String> {
        registry::remove_host(&id)
    }

    /// Returns the current connection status snapshot for one host ID.
    pub fn status(id: String) -> Result<HostStatusInfo, String> {
        registry::host_status(&id).map(Into::into)
    }

    /// Returns the cached home directory for `host_id` (`"local"` or connected remote host).
    pub fn home_dir(host_id: Option<String>) -> Option<String> {
        registry::host_home_dir(host_id.as_deref())
    }

    /// Explicitly establishes or verifies a host's daemon connection off the UI thread.
    pub async fn connect(id: String) -> Result<HostStatusInfo, String> {
        registry::connect_host(id).await.map(Into::into)
    }

    /// Attempts a background connect without recording an error state on failure.
    pub async fn connect_silent(id: String) -> Result<HostStatusInfo, String> {
        registry::connect_host_silent(id).await.map(Into::into)
    }

    /// Closes a host's local transport connection without shutting down remote sessions.
    pub fn disconnect(id: String) -> Result<(), String> {
        registry::disconnect_host(&id)
    }

    /// Explicitly restarts the local `termleveld` daemon (closing active local sessions)
    /// and reconnects so a newly built binary takes effect.
    pub async fn restart_local() -> Result<HostStatusInfo, String> {
        registry::restart_local_daemon().await.map(Into::into)
    }

    /// Tests a host specification with a temporary probe connection and returns daemon metadata.
    pub async fn test(spec: HostSpec) -> Result<HostStatusInfo, String> {
        let record = to_record(spec)?;
        registry::test_host(record).await.map(Into::into)
    }

    /// Probes a host specification and returns a structured status snapshot even on failure.
    pub async fn probe(spec: HostSpec) -> Result<HostStatusInfo, String> {
        let record = to_record(spec)?;
        registry::probe_host(record).await.map(Into::into)
    }

    /// Returns this client's persistent 64-char Ed25519 Client ID (lazily generating `client.key`).
    pub fn client_id() -> Result<String, String> {
        crate::core_client::iroh::client_endpoint_id()
    }

    /// Opens a push-driven daemon state watch covering local and connected remote hosts.
    pub fn watch_open() -> u32 {
        sync_watch::open()
    }

    /// Awaits the next coalesced batch of daemon state changes (all fields empty when closed).
    pub async fn watch_next(id: u32) -> DaemonSyncBatch {
        sync_watch::next(id).await.into()
    }

    /// Closes a daemon state watch and wakes any pending waiter.
    pub fn watch_close(id: u32) {
        sync_watch::close(id);
    }
}
