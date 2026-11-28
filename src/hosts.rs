//! NSH `Hosts` module managing local and remote `termleveld` daemon connections
//! over SSH (`termleveld proxy` stdio tunnel).

use crate::core_client::{
    HostStatusSnapshot,
    registry::{self, HostSpecRecord},
};
use nsh_core::prelude::*;

/// Configuration for registering or testing a remote SSH `termleveld` host.
#[derive(Clone, Debug, PartialEq, Eq, JsObject)]
pub struct HostSpec {
    pub id: String,
    pub label: String,
    /// Host transport kind (`"ssh"`).
    pub kind: String,
    /// SSH destination (`user@host` or `~/.ssh/config` host alias).
    pub target: String,
    /// Optional SSH port (`1..=65535`).
    pub port: Option<u32>,
    /// Optional path to `termleveld` on the remote host (default `"termleveld"`).
    pub remote_bin: Option<String>,
    /// Optional explicit daemon Unix socket path on the remote host.
    pub socket: Option<String>,
}

/// Live connection status and daemon metadata for one registered host.
#[derive(Clone, Debug, PartialEq, Eq, JsObject)]
pub struct HostStatusInfo {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub target: String,
    /// `"connected"`, `"disconnected"`, or `"error"`.
    pub state: String,
    pub daemon_version: Option<String>,
    pub daemon_pid: Option<u32>,
    pub session_count: u64,
    pub capabilities: Vec<String>,
    pub error: Option<String>,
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
            session_count: s.session_count,
            capabilities: s.capabilities,
            error: s.error,
        }
    }
}

fn to_record(spec: HostSpec) -> Result<HostSpecRecord, String> {
    let port = match spec.port {
        None | Some(0) => None,
        Some(p) if p <= u32::from(u16::MAX) => Some(p as u16),
        Some(p) => return Err(format!("SSH port {p} is out of range (1-65535).")),
    };
    let remote_bin = spec
        .remote_bin
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("termleveld")
        .to_owned();
    let socket = spec
        .socket
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    Ok(HostSpecRecord {
        id: spec.id.trim().to_owned(),
        label: if spec.label.trim().is_empty() {
            spec.target.trim().to_owned()
        } else {
            spec.label.trim().to_owned()
        },
        kind: spec.kind.trim().to_ascii_lowercase(),
        target: spec.target.trim().to_owned(),
        port,
        remote_bin,
        socket,
    })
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

    /// Explicitly establishes or verifies a host's daemon connection off the UI thread.
    pub async fn connect(id: String) -> Result<HostStatusInfo, String> {
        registry::connect_host(id).await.map(Into::into)
    }

    /// Closes a host's local transport tunnel without shutting down remote sessions.
    pub fn disconnect(id: String) -> Result<(), String> {
        registry::disconnect_host(&id)
    }

    /// Tests a host specification with a temporary probe connection and returns daemon metadata.
    pub async fn test(spec: HostSpec) -> Result<HostStatusInfo, String> {
        let record = to_record(spec)?;
        registry::test_host(record).await.map(Into::into)
    }
}
