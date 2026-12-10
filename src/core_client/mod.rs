//! Async `tokio` + `tonic` gRPC client to `termleveld` (local Unix domain socket
//! or remote P2P QUIC transport).

mod connect;
mod control;
pub(crate) mod convert;
pub(crate) mod handle;
pub(crate) mod host_error;
pub(crate) mod iroh;
pub(crate) mod registry;
mod rpc;
mod session_ops;
mod streams;
#[cfg(test)]
pub(crate) mod tests;
pub(crate) mod timeout;
pub(crate) mod transport;
pub(crate) mod watch;
pub(crate) mod workspace;

use control::{ControlCommand, GroupCache, NotificationCache};
use host_error::{HostTarget, RemoteFailure};
use std::{
    collections::HashMap,
    process::ChildStdin,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use termlevel_protocol::{
    ImageKey,
    cache::{ByteLruCache, DEFAULT_IMAGE_CACHE_BYTES, DEFAULT_IMAGE_CACHE_ENTRIES},
    input::Pixels,
    pb::{FetchImageRequest, InputCommand, SessionId},
};
use tokio::{runtime::Runtime, sync::mpsc, task::JoinHandle};

pub(crate) use handle::SessionHandle;
pub(crate) use registry::{
    HostStatusSnapshot, client_for_session, connected_clients, host_client, is_local_host,
    local_client as client, normalize_host_id, qualify_session_id, shared_runtime,
    split_session_id,
};
pub(crate) use transport::{
    RpcChannel, debug_session_client, group_client, session_client, terminal_search_client,
    viewport_client,
};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct LiveSessionState {
    pub(super) group_id: Option<String>,
    pub(super) state: String,
}

#[derive(Clone, Debug)]
pub(crate) struct DaemonMeta {
    pub(crate) daemon_version: String,
    pub(crate) daemon_pid: u32,
    pub(crate) daemon_stale: bool,
    pub(crate) capabilities: Vec<String>,
    pub(crate) hostname: Option<String>,
    pub(crate) home_dir: Option<String>,
}

pub(super) struct Connection {
    channel: RpcChannel,
    workspace_client_id: Option<String>,
    input_tx: mpsc::UnboundedSender<InputCommand>,
    pub(super) control_tx: mpsc::UnboundedSender<ControlCommand>,
    closed: Arc<AtomicBool>,
    _isolated_stdin: Option<ChildStdin>,
    transport_guard: Option<iroh::IrohGuard>,
    tasks: Vec<JoinHandle<()>>,
}

impl Drop for Connection {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

impl Connection {
    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }
}

const RECONNECT_BACKOFF: Duration = Duration::from_secs(2);

pub(crate) struct CoreClient {
    host_id: String,
    target: HostTarget,
    /// Single-use pairing token consumed on the first successful handshake.
    pub(super) pending_pair_token: Mutex<Option<String>>,
    /// Short-lived lock protecting only the live connection pointer; never held
    /// across `establish_connection()` so UI polls (`is_connected`, `Hosts.list`)
    /// never block while a remote connection is establishing.
    pub(super) conn: Mutex<Option<Arc<Connection>>>,
    /// Serializes concurrent connection attempts without blocking status readers.
    pub(super) connect_lock: Mutex<()>,
    pub(super) disconnect_epoch: Arc<AtomicU64>,
    pub(super) connect_epoch: AtomicU64,
    pub(super) connection_lost: Arc<AtomicBool>,
    pub(super) meta: Mutex<Option<DaemonMeta>>,
    pub(super) connect_stage: Arc<Mutex<Option<String>>>,
    pub(super) last_failure: Mutex<Option<(Instant, RemoteFailure)>>,
    pub(super) handles: Arc<Mutex<HashMap<String, Arc<SessionHandle>>>>,
    pub(super) live_sessions: Arc<Mutex<HashMap<String, LiveSessionState>>>,
    images: Arc<Mutex<ByteLruCache<ImageKey, Arc<Pixels>>>>,
    pub(super) notices: Arc<NotificationCache>,
    pub(super) groups: Arc<GroupCache>,
}

pub(super) struct StageGuard {
    pub(super) host_id: String,
    pub(super) slot: Arc<Mutex<Option<String>>>,
}

impl Drop for StageGuard {
    fn drop(&mut self) {
        *self.slot.lock().unwrap_or_else(|e| e.into_inner()) = None;
        watch::daemon::emit_host_changed(&self.host_id);
    }
}

impl CoreClient {
    pub(super) fn new(host_id: String, target: HostTarget) -> Self {
        let pending_pair_token = match &target {
            HostTarget::Remote { pair_token, .. } => pair_token.clone(),
            _ => None,
        };
        Self {
            host_id,
            target,
            pending_pair_token: Mutex::new(pending_pair_token),
            conn: Mutex::new(None),
            connect_lock: Mutex::new(()),
            disconnect_epoch: Arc::new(AtomicU64::new(0)),
            connect_epoch: AtomicU64::new(0),
            connection_lost: Arc::new(AtomicBool::new(false)),
            meta: Mutex::new(None),
            connect_stage: Arc::new(Mutex::new(None)),
            last_failure: Mutex::new(None),
            handles: Arc::new(Mutex::new(HashMap::new())),
            live_sessions: Arc::new(Mutex::new(HashMap::new())),
            images: Arc::new(Mutex::new(ByteLruCache::new(
                DEFAULT_IMAGE_CACHE_ENTRIES,
                DEFAULT_IMAGE_CACHE_BYTES,
            ))),
            notices: Arc::new(NotificationCache::default()),
            groups: Arc::new(GroupCache::default()),
        }
    }

    pub(crate) fn host_id(&self) -> &str {
        &self.host_id
    }

    pub(crate) fn is_local(&self) -> bool {
        self.host_id == registry::LOCAL_HOST_ID
    }

    pub(crate) fn has_capability(&self, capability: &str) -> bool {
        self.meta
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .is_some_and(|meta| meta.capabilities.iter().any(|cap| cap == capability))
    }

    pub(crate) fn hostname(&self) -> Option<String> {
        self.meta
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .and_then(|meta| meta.hostname.clone())
    }

    pub(crate) fn home_dir(&self) -> Option<String> {
        self.meta
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .and_then(|meta| meta.home_dir.clone())
    }

    pub(crate) fn runtime(&self) -> &'static Runtime {
        shared_runtime()
    }

    pub(crate) fn is_connected(&self) -> bool {
        self.conn
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|c| !c.is_closed())
    }

    pub(crate) fn connect_epoch(&self) -> u64 {
        self.connect_epoch.load(Ordering::Acquire)
    }

    pub(crate) fn is_session_live(&self, raw_id: &str) -> bool {
        self.is_connected() && self.live_sessions.lock().unwrap().contains_key(raw_id)
    }

    pub(crate) fn disconnect(&self) {
        self.disconnect_epoch.fetch_add(1, Ordering::AcqRel);
        self.connection_lost.store(false, Ordering::Release);
        self.conn.lock().unwrap().take();
        self.live_sessions.lock().unwrap().clear();
        self.images.lock().unwrap().clear();
        self.notices.clear();
        self.groups.clear();
        *self.meta.lock().unwrap() = None;
        crate::hosts::link_probe::clear_host(&self.host_id);
        watch::daemon::emit_host_changed(&self.host_id);
    }

    pub(crate) fn status_snapshot(&self, spec: &registry::HostSpecRecord) -> HostStatusSnapshot {
        let (connected, path_info) = {
            let guard = self.conn.lock().unwrap();
            match guard.as_ref().filter(|c| !c.is_closed()) {
                Some(conn) => (
                    true,
                    conn.transport_guard
                        .as_ref()
                        .and_then(iroh::IrohGuard::path_snapshot),
                ),
                None => (false, None),
            }
        };
        let meta = self.meta.lock().unwrap().clone();
        let connect_stage = if connected {
            None
        } else {
            self.connect_stage.lock().unwrap().clone()
        };
        let failure = if connected || connect_stage.is_some() {
            None
        } else {
            self.last_failure
                .lock()
                .unwrap()
                .as_ref()
                .map(|(_, err)| err.clone())
        };
        let state = if connected {
            "connected"
        } else if connect_stage.is_some() {
            "connecting"
        } else if failure.is_some() {
            "error"
        } else {
            "disconnected"
        };
        let session_count = if connected {
            self.live_sessions.lock().unwrap().len() as u64
        } else {
            0
        };
        let (transport_mode, transport_addr, rtt_ms) = match path_info {
            Some(info) => (Some(info.route.to_owned()), info.remote_addr, info.rtt_ms),
            None => (None, None, None),
        };
        HostStatusSnapshot {
            id: spec.id.clone(),
            label: spec.label.clone(),
            kind: spec.kind.clone(),
            target: spec.target.clone(),
            state: state.into(),
            daemon_version: meta.as_ref().map(|m| m.daemon_version.clone()),
            daemon_pid: meta.as_ref().map(|m| m.daemon_pid),
            daemon_stale: meta.as_ref().is_some_and(|m| m.daemon_stale),
            home_dir: meta.as_ref().and_then(|m| m.home_dir.clone()),
            session_count,
            capabilities: meta.map_or_else(Vec::new, |m| m.capabilities),
            error: failure.as_ref().map(|f| f.summary.clone()),
            error_code: failure.as_ref().map(|f| f.code.clone()),
            error_detail: failure.and_then(|f| f.detail),
            connect_stage,
            connection_lost: !connected && self.connection_lost.load(Ordering::Acquire),
            transport_mode,
            transport_addr,
            rtt_ms,
        }
    }

    pub(super) fn ensure_connected(&self) {
        let _ = self.connection();
    }

    pub(crate) fn channel(&self) -> Result<RpcChannel, String> {
        Ok(self.connection()?.channel.clone())
    }

    /// Returns a live channel without synchronously dialing disconnected remote
    /// SSH hosts on the UI thread; local hosts still auto-connect on demand.
    pub(crate) fn live_channel(&self) -> Result<RpcChannel, String> {
        if self.is_local() {
            return self.channel();
        }
        let slot = self.conn.lock().unwrap();
        if let Some(existing) = slot.as_ref()
            && !existing.is_closed()
        {
            return Ok(existing.channel.clone());
        }
        Err("Remote host is disconnected.".into())
    }

    pub(crate) fn workspace_channel(&self) -> Result<(RpcChannel, Option<String>), String> {
        if !self.is_local() {
            let slot = self.conn.lock().unwrap();
            if let Some(existing) = slot.as_ref()
                && !existing.is_closed()
            {
                return Ok((
                    existing.channel.clone(),
                    existing.workspace_client_id.clone(),
                ));
            }
            return Err("Remote host is disconnected.".into());
        }
        let conn = self.connection()?;
        Ok((conn.channel.clone(), conn.workspace_client_id.clone()))
    }

    /// Returns a live `(RpcChannel, workspace_client_id)` without blocking the caller
    /// executor if initial local daemon connection/spawn is needed. Never implicitly
    /// dials disconnected remote SSH hosts.
    pub(crate) async fn workspace_channel_async(
        self: &Arc<Self>,
    ) -> Result<(RpcChannel, Option<String>), String> {
        {
            let slot = self.conn.lock().unwrap();
            if let Some(existing) = slot.as_ref()
                && !existing.is_closed()
            {
                return Ok((
                    existing.channel.clone(),
                    existing.workspace_client_id.clone(),
                ));
            }
        }
        if !self.is_local() {
            return Err("Remote host is disconnected.".into());
        }
        let client = Arc::clone(self);
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.runtime().spawn_blocking(move || {
            let _ = tx.send(client.workspace_channel());
        });
        rx.await
            .map_err(|_| "Daemon connection task failed.".to_owned())?
    }

    pub(crate) fn send_input_live(&self, cmd: InputCommand) {
        let slot = self.conn.lock().unwrap();
        if let Some(conn) = slot.as_ref()
            && !conn.is_closed()
        {
            let _ = conn.input_tx.send(cmd);
        }
    }

    pub(crate) fn send_input(&self, cmd: InputCommand) {
        if !self.is_local() {
            let slot = self.conn.lock().unwrap();
            if let Some(conn) = slot.as_ref()
                && !conn.is_closed()
            {
                let _ = conn.input_tx.send(cmd);
            }
            return;
        }
        if let Ok(conn) = self.connection() {
            let _ = conn.input_tx.send(cmd);
        }
    }

    pub(crate) async fn resolve_image_async(
        &self,
        channel: RpcChannel,
        session_id: String,
        key: ImageKey,
    ) -> Option<Arc<Pixels>> {
        if let Some(cached) = self.images.lock().unwrap().get(&key).cloned() {
            return Some(cached);
        }
        let resp = viewport_client(channel)
            .fetch_image(FetchImageRequest {
                session_id,
                id: key.id,
                generation: key.generation,
            })
            .await
            .ok()?
            .into_inner();
        let pixels = Arc::new(Pixels {
            width: resp.width,
            height: resp.height,
            rgba: resp.rgba.into(),
        });
        let bytes = pixels.rgba.len();
        self.images
            .lock()
            .unwrap()
            .insert(key, pixels.clone(), bytes);
        Some(pixels)
    }

    pub(crate) fn get_handle(self: &Arc<Self>, raw_id: &str) -> Result<Arc<SessionHandle>, String> {
        if !self.is_local() && !self.is_connected() {
            return Err("Remote host is disconnected.".to_owned());
        }
        if let Some(existing) = self.handles.lock().unwrap().get(raw_id).cloned()
            && existing.refresh_info().is_ok()
        {
            return Ok(existing);
        }
        let ch = self.live_channel()?;
        let session_id = raw_id.to_owned();
        let info =
            timeout::block_on_result(self.runtime(), timeout::CONTROL_RPC_TIMEOUT, async move {
                session_client(ch)
                    .get_info(SessionId { session_id })
                    .await
                    .map(|r| r.into_inner())
                    .map_err(|e| e.message().to_owned())
            })
            .map_err(|_| "This terminal session is closed or missing".to_owned())?;
        let handle = Arc::new(SessionHandle::new(Arc::clone(self), info));
        self.handles
            .lock()
            .unwrap()
            .insert(raw_id.to_owned(), handle.clone());
        Ok(handle)
    }

    pub(crate) fn remove_handle(&self, raw_id: &str) {
        self.handles.lock().unwrap().remove(raw_id);
    }

    pub(crate) fn clear_handles(&self) {
        self.handles.lock().unwrap().clear();
    }

    /// Opens an isolated gRPC channel for bulk file transfer.
    ///
    /// On remote hosts, opens a fresh QUIC bi-stream on the already-authenticated
    /// Iroh connection so file transfers never head-of-line block terminal I/O.
    /// On the local host, reuses the local Unix socket channel.
    pub(crate) async fn open_transfer_channel(self: &Arc<Self>) -> Result<RpcChannel, String> {
        let conn = {
            let guard = self.conn.lock().unwrap();
            guard.as_ref().filter(|c| !c.is_closed()).cloned()
        };
        let conn = match conn {
            Some(c) => c,
            None if self.is_local() => {
                let (ch, _) = self.workspace_channel_async().await?;
                return Ok(ch);
            }
            None => return Err("Remote host is disconnected.".to_owned()),
        };
        if let Some(guard) = conn.transport_guard.as_ref() {
            let ch = guard.open_dedicated_channel().await?;
            Ok(RpcChannel::remote(ch))
        } else {
            Ok(conn.channel.clone())
        }
    }

    /// Explicitly stops the local `termleveld` process and reconnects so a
    /// freshly built binary takes over. Closes active local sessions.
    pub(crate) fn restart_local_daemon(&self) -> Result<(), String> {
        if !self.is_local() {
            return Err("Only the local termleveld daemon can be restarted directly.".into());
        }
        if let Ok(ch) = self.live_channel() {
            self.runtime().block_on(async move {
                let _ = transport::daemon_client(ch)
                    .stop(termlevel_protocol::pb::Empty {})
                    .await;
                transport::wait_local_socket_closed(Duration::from_secs(2)).await;
            });
        }
        self.disconnect();
        self.connect_now()
    }
}
