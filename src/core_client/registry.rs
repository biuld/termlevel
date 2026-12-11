//! Multi-host registry mapping `host_id` (`"local"` or configured remote host IDs)
//! to independent `CoreClient` instances sharing one Tokio gRPC runtime.

use super::{CoreClient, host_error::HostTarget};
#[cfg(test)]
use std::path::PathBuf;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
};
use tokio::runtime::{Builder, Runtime};

pub(crate) const LOCAL_HOST_ID: &str = "local";

#[derive(Clone, Debug)]
pub(crate) struct HostStatusSnapshot {
    pub(crate) id: String,
    pub(crate) label: String,
    pub(crate) kind: String,
    pub(crate) target: String,
    pub(crate) state: String,
    pub(crate) daemon_version: Option<String>,
    pub(crate) daemon_pid: Option<u32>,
    pub(crate) daemon_stale: bool,
    pub(crate) home_dir: Option<String>,
    pub(crate) session_count: u64,
    pub(crate) capabilities: Vec<String>,
    pub(crate) error: Option<String>,
    pub(crate) error_code: Option<String>,
    pub(crate) error_detail: Option<String>,
    pub(crate) connect_stage: Option<String>,
    pub(crate) connection_lost: bool,
    pub(crate) transport_mode: Option<String>,
    pub(crate) transport_addr: Option<String>,
    pub(crate) rtt_ms: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct HostSpecRecord {
    pub(crate) id: String,
    pub(crate) label: String,
    pub(crate) kind: String,
    pub(crate) target: String,
    pub(crate) relay_url: Option<String>,
    pub(crate) direct_addrs: Vec<String>,
    pub(crate) pair_token: Option<String>,
}

impl HostSpecRecord {
    fn to_target(&self) -> Result<HostTarget, String> {
        match self.kind.as_str() {
            "local" => Ok(HostTarget::Local),
            "remote" | "iroh" => {
                let parsed = termlevel_protocol::iroh::IrohTicket::parse(&self.target)?;
                let relay_url = match self
                    .relay_url
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    Some(raw) => Some(termlevel_protocol::iroh::normalize_relay_url(raw)?),
                    None => parsed.relay,
                };
                let mut combined_addrs = self.direct_addrs.clone();
                combined_addrs.extend(parsed.addrs);
                let direct_addrs =
                    termlevel_protocol::iroh::normalize_direct_addrs(&combined_addrs)?;
                let pair_token = self
                    .pair_token
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .or(parsed.token);
                if let Some(tok) = &pair_token
                    && !termlevel_protocol::iroh::is_valid_pair_token(tok)
                {
                    return Err("Invalid pairing token.".into());
                }
                Ok(HostTarget::Remote {
                    endpoint_id: parsed.id,
                    relay_url,
                    direct_addrs,
                    pair_token,
                })
            }
            other => Err(format!("Unsupported host kind '{other}'.")),
        }
    }
}

struct HostEntry {
    spec: HostSpecRecord,
    client: Arc<CoreClient>,
}

struct RegistryState {
    order: Vec<String>,
    hosts: HashMap<String, HostEntry>,
}

pub(crate) fn shared_runtime() -> &'static Runtime {
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("termlevel-grpc")
            .enable_all()
            .build()
            .expect("create termlevel gRPC tokio runtime")
    })
}

fn registry() -> &'static Mutex<RegistryState> {
    static REGISTRY: OnceLock<Mutex<RegistryState>> = OnceLock::new();
    REGISTRY.get_or_init(|| {
        let local_spec = HostSpecRecord {
            id: LOCAL_HOST_ID.into(),
            label: "This Mac".into(),
            kind: "local".into(),
            target: "local".into(),
            relay_url: None,
            direct_addrs: Vec::new(),
            pair_token: None,
        };
        let local_client = Arc::new(CoreClient::new(LOCAL_HOST_ID.into(), HostTarget::Local));
        let mut hosts = HashMap::new();
        hosts.insert(
            LOCAL_HOST_ID.into(),
            HostEntry {
                spec: local_spec,
                client: local_client,
            },
        );
        Mutex::new(RegistryState {
            order: vec![LOCAL_HOST_ID.into()],
            hosts,
        })
    })
}

pub(crate) fn normalize_host_id(host_id: Option<&str>) -> &str {
    match host_id.map(str::trim) {
        None | Some("") | Some(LOCAL_HOST_ID) => LOCAL_HOST_ID,
        Some(other) => other,
    }
}

pub(crate) fn is_local_host(host_id: Option<&str>) -> bool {
    normalize_host_id(host_id) == LOCAL_HOST_ID
}

/// Qualify a raw daemon session ID with its owning host ID so local and remote
/// daemons never collide on `session-1`. Local sessions keep their raw ID.
pub(crate) fn qualify_session_id(host_id: &str, raw_id: &str) -> String {
    if host_id == LOCAL_HOST_ID {
        raw_id.to_owned()
    } else {
        format!("{host_id}::{raw_id}")
    }
}

/// Split a GUI-facing session ID into `(host_id, raw_session_id)`.
pub(crate) fn split_session_id(qualified: &str) -> (&str, &str) {
    if let Some((host, raw)) = qualified.split_once("::")
        && !host.is_empty()
        && !raw.is_empty()
    {
        return (host, raw);
    }
    (LOCAL_HOST_ID, qualified)
}

pub(crate) fn local_client() -> Arc<CoreClient> {
    registry()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .hosts
        .get(LOCAL_HOST_ID)
        .expect("local host always registered")
        .client
        .clone()
}

pub(crate) fn host_client(host_id: Option<&str>) -> Result<Arc<CoreClient>, String> {
    let key = normalize_host_id(host_id);
    registry()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .hosts
        .get(key)
        .map(|entry| entry.client.clone())
        .ok_or_else(|| format!("Unknown remote host '{key}'. Configure it in Settings → Hosts."))
}

pub(crate) fn client_for_session(qualified_id: &str) -> Result<(Arc<CoreClient>, String), String> {
    let (host_id, raw_id) = split_session_id(qualified_id);
    let cli = host_client(Some(host_id))?;
    Ok((cli, raw_id.to_owned()))
}

/// Returns local client plus every registered remote host that is currently connected.
pub(crate) fn connected_clients() -> Vec<Arc<CoreClient>> {
    let state = registry().lock().unwrap_or_else(|e| e.into_inner());
    let mut out = Vec::new();
    for id in &state.order {
        if let Some(entry) = state.hosts.get(id)
            && (id == LOCAL_HOST_ID || entry.client.is_connected())
        {
            out.push(entry.client.clone());
        }
    }
    out
}

fn validate_spec(spec: &HostSpecRecord) -> Result<HostTarget, String> {
    let id = spec.id.trim();
    if id.is_empty() || id == LOCAL_HOST_ID {
        return Err("Host id must be a non-empty identifier other than 'local'.".into());
    }
    if id.contains("::") || id.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Host id must not contain whitespace, control characters, or '::'.".into());
    }
    if spec.kind != "remote" && spec.kind != "iroh" {
        return Err(format!("Unsupported host kind '{}'.", spec.kind));
    }
    spec.to_target()
}

pub(crate) fn upsert_host(spec: HostSpecRecord) -> Result<(), String> {
    let target = validate_spec(&spec)?;
    let mut state = registry().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(existing) = state.hosts.get_mut(&spec.id) {
        let same_target = existing.spec.kind == spec.kind
            && existing.spec.target == spec.target
            && existing.spec.relay_url == spec.relay_url
            && existing.spec.direct_addrs == spec.direct_addrs
            && spec.pair_token.is_none();
        existing.spec = spec.clone();
        if !same_target {
            existing.client.disconnect();
            existing.client = Arc::new(CoreClient::new(spec.id.clone(), target));
        }
        drop(state);
        super::watch::daemon::emit_host_changed(&spec.id);
        return Ok(());
    }
    let id = spec.id.clone();
    let client = Arc::new(CoreClient::new(id.clone(), target));
    state.order.push(id.clone());
    state.hosts.insert(id.clone(), HostEntry { spec, client });
    drop(state);
    super::watch::daemon::emit_host_changed(&id);
    Ok(())
}

pub(crate) fn remove_host(id: &str) -> Result<(), String> {
    let key = normalize_host_id(Some(id));
    if key == LOCAL_HOST_ID {
        return Err("The local host cannot be removed.".into());
    }
    let mut state = registry().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(removed) = state.hosts.remove(key) {
        removed.client.disconnect();
    }
    state.order.retain(|item| item != key);
    drop(state);
    crate::port_forward::on_host_removed(key);
    super::watch::daemon::emit_host_changed(key);
    Ok(())
}

pub(crate) fn disconnect_host(id: &str) -> Result<(), String> {
    let key = normalize_host_id(Some(id));
    let cli = host_client(Some(key))?;
    cli.disconnect();
    if key != LOCAL_HOST_ID {
        crate::port_forward::on_host_disconnected(key, false);
    }
    Ok(())
}

pub(crate) fn disconnect_all_remote_hosts() {
    crate::port_forward::stop_all();
    let remotes: Vec<Arc<CoreClient>> = {
        let state = registry().lock().unwrap_or_else(|e| e.into_inner());
        state
            .hosts
            .iter()
            .filter(|(id, _)| id.as_str() != LOCAL_HOST_ID)
            .map(|(_, entry)| entry.client.clone())
            .collect()
    };
    for cli in remotes {
        cli.disconnect();
    }
}

pub(crate) fn list_hosts() -> Vec<HostStatusSnapshot> {
    let entries: Vec<(HostSpecRecord, Arc<CoreClient>)> = {
        let state = registry().lock().unwrap_or_else(|e| e.into_inner());
        state
            .order
            .iter()
            .filter_map(|id| {
                state
                    .hosts
                    .get(id)
                    .map(|e| (e.spec.clone(), e.client.clone()))
            })
            .collect()
    };
    entries
        .into_iter()
        .map(|(spec, cli)| cli.status_snapshot(&spec))
        .collect()
}

pub(crate) fn host_status(id: &str) -> Result<HostStatusSnapshot, String> {
    let key = normalize_host_id(Some(id));
    let (spec, cli) = {
        let state = registry().lock().unwrap_or_else(|e| e.into_inner());
        let entry = state
            .hosts
            .get(key)
            .ok_or_else(|| format!("Unknown remote host '{key}'."))?;
        (entry.spec.clone(), entry.client.clone())
    };
    Ok(cli.status_snapshot(&spec))
}

pub(crate) fn host_home_dir(host_id: Option<&str>) -> Option<String> {
    let key = normalize_host_id(host_id);
    if key == LOCAL_HOST_ID {
        return Some(
            crate::sessions::home_directory()
                .to_string_lossy()
                .into_owned(),
        );
    }
    let cli = host_client(Some(key)).ok()?;
    cli.home_dir()
}

pub(crate) async fn connect_host(id: String) -> Result<HostStatusSnapshot, String> {
    connect_host_inner(id, true).await
}

pub(crate) async fn connect_host_silent(id: String) -> Result<HostStatusSnapshot, String> {
    connect_host_inner(id, false).await
}

pub(crate) async fn restart_local_daemon() -> Result<HostStatusSnapshot, String> {
    let (spec, cli) = {
        let state = registry().lock().unwrap_or_else(|e| e.into_inner());
        let entry = state
            .hosts
            .get(LOCAL_HOST_ID)
            .expect("local host always registered");
        (entry.spec.clone(), entry.client.clone())
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    shared_runtime().spawn_blocking(move || {
        let res = cli
            .restart_local_daemon()
            .map(|()| cli.status_snapshot(&spec));
        let _ = tx.send(res);
    });
    rx.await
        .map_err(|_| "Local daemon restart task cancelled.".to_owned())?
}

async fn connect_host_inner(id: String, interactive: bool) -> Result<HostStatusSnapshot, String> {
    let key = normalize_host_id(Some(&id)).to_owned();
    let (spec, cli) = {
        let state = registry().lock().unwrap_or_else(|e| e.into_inner());
        let entry = state
            .hosts
            .get(&key)
            .ok_or_else(|| format!("Unknown remote host '{key}'."))?;
        (entry.spec.clone(), entry.client.clone())
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    let notify_host_id = key.clone();
    shared_runtime().spawn_blocking(move || {
        let attempt = if interactive {
            cli.connect_now()
        } else {
            cli.connect_silent()
        };
        let res = attempt.map(|()| {
            if notify_host_id != LOCAL_HOST_ID {
                crate::port_forward::on_host_connected(&notify_host_id);
            }
            cli.status_snapshot(&spec)
        });
        let _ = tx.send(res);
    });
    rx.await
        .map_err(|_| "Host connection task cancelled.".to_owned())?
}

pub(crate) async fn test_host(spec: HostSpecRecord) -> Result<HostStatusSnapshot, String> {
    let target = validate_spec(&spec)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    shared_runtime().spawn_blocking(move || {
        let probe = Arc::new(CoreClient::new(spec.id.clone(), target));
        let res = probe.connect_now().map(|()| probe.status_snapshot(&spec));
        probe.disconnect();
        let _ = tx.send(res);
    });
    rx.await
        .map_err(|_| "Host test task cancelled.".to_owned())?
}

/// Probes a host specification and returns a full status snapshot (either
/// `"connected"` or `"error"` with structured `error_code` / `error_detail`).
pub(crate) async fn probe_host(spec: HostSpecRecord) -> Result<HostStatusSnapshot, String> {
    let target = validate_spec(&spec)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    shared_runtime().spawn_blocking(move || {
        let probe = Arc::new(CoreClient::new(spec.id.clone(), target));
        let _ = probe.connect_now();
        let snap = probe.status_snapshot(&spec);
        probe.disconnect();
        let _ = tx.send(snap);
    });
    rx.await
        .map_err(|_| "Host probe task cancelled.".to_owned())
}

#[cfg(test)]
pub(crate) fn register_test_unix_socket_host(id: &str, socket: PathBuf) {
    let spec = HostSpecRecord {
        id: id.into(),
        label: id.into(),
        kind: "remote".into(),
        target: socket.display().to_string(),
        relay_url: None,
        direct_addrs: Vec::new(),
        pair_token: None,
    };
    let client = Arc::new(CoreClient::new(id.into(), HostTarget::UnixSocket(socket)));
    let mut state = registry().lock().unwrap_or_else(|e| e.into_inner());
    if !state.order.iter().any(|x| x == id) {
        state.order.push(id.into());
    }
    state.hosts.insert(id.into(), HostEntry { spec, client });
}
