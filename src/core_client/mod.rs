//! Async `tokio` + `tonic` gRPC client to `termleveld` (local Unix domain socket
//! or remote SSH `termleveld proxy` stdio tunnel).

pub(crate) mod askpass;
mod control;
pub(crate) mod convert;
pub(crate) mod handle;
pub(crate) mod registry;
mod rpc;
pub(crate) mod ssh_config;
pub(crate) mod ssh_error;
pub(crate) mod stdio;
mod streams;
#[cfg(test)]
mod tests;
mod transport;
pub(crate) mod workspace;

use askpass::AskpassSession;
use control::{ControlCommand, GroupCache, NotificationCache};
use ssh_error::SshFailure;
use std::{
    collections::{HashMap, HashSet},
    process::ChildStdin,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use stdio::{HostTarget, ProxyGuard};
use termlevel_protocol::{
    ImageKey, PROTOCOL_VERSION,
    input::Pixels,
    pb::{Empty, FetchImageRequest, InputCommand, SessionId},
};
use tokio::{runtime::Runtime, sync::mpsc, task::JoinHandle};
use tonic::transport::Channel;

pub(crate) use handle::SessionHandle;
pub(crate) use registry::{
    HostStatusSnapshot, client_for_session, connected_clients, host_client, is_local_host,
    local_client as client, normalize_host_id, qualify_session_id, shared_runtime,
    split_session_id,
};
pub(crate) use transport::{
    debug_session_client, group_client, session_client, terminal_search_client, viewport_client,
};

#[derive(Clone, Debug)]
pub(crate) struct DaemonMeta {
    pub(crate) daemon_version: String,
    pub(crate) daemon_pid: u32,
    pub(crate) capabilities: Vec<String>,
}

pub(super) struct Connection {
    channel: Channel,
    workspace_client_id: Option<String>,
    input_tx: mpsc::UnboundedSender<InputCommand>,
    pub(super) control_tx: mpsc::UnboundedSender<ControlCommand>,
    closed: Arc<AtomicBool>,
    _isolated_stdin: Option<ChildStdin>,
    _proxy_guard: Option<ProxyGuard>,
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
    host_label: Mutex<String>,
    target: HostTarget,
    /// Short-lived lock protecting only the live connection pointer; never held
    /// across `establish_connection()` so UI polls (`is_connected`, `Hosts.list`)
    /// never block or deadlock against interactive `SSH_ASKPASS` prompts.
    pub(super) conn: Mutex<Option<Arc<Connection>>>,
    /// Serializes concurrent connection attempts without blocking status readers.
    connect_lock: Mutex<()>,
    disconnect_epoch: AtomicU64,
    meta: Mutex<Option<DaemonMeta>>,
    connect_stage: Arc<Mutex<Option<String>>>,
    last_failure: Mutex<Option<(Instant, SshFailure)>>,
    handles: Arc<Mutex<HashMap<String, Arc<SessionHandle>>>>,
    pub(super) live_sessions: Arc<Mutex<HashSet<String>>>,
    images: Arc<Mutex<HashMap<ImageKey, Arc<Pixels>>>>,
    pub(super) notices: Arc<NotificationCache>,
    pub(super) groups: Arc<GroupCache>,
}

struct StageGuard(Arc<Mutex<Option<String>>>);

impl Drop for StageGuard {
    fn drop(&mut self) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

impl CoreClient {
    pub(super) fn new(host_id: String, host_label: String, target: HostTarget) -> Self {
        Self {
            host_id,
            host_label: Mutex::new(host_label),
            target,
            conn: Mutex::new(None),
            connect_lock: Mutex::new(()),
            disconnect_epoch: AtomicU64::new(0),
            meta: Mutex::new(None),
            connect_stage: Arc::new(Mutex::new(None)),
            last_failure: Mutex::new(None),
            handles: Arc::new(Mutex::new(HashMap::new())),
            live_sessions: Arc::new(Mutex::new(HashSet::new())),
            images: Arc::new(Mutex::new(HashMap::new())),
            notices: Arc::new(NotificationCache::default()),
            groups: Arc::new(GroupCache::default()),
        }
    }

    pub(super) fn set_label(&self, label: String) {
        *self.host_label.lock().unwrap_or_else(|e| e.into_inner()) = label;
    }

    pub(crate) fn host_id(&self) -> &str {
        &self.host_id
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

    pub(crate) fn disconnect(&self) {
        self.disconnect_epoch.fetch_add(1, Ordering::AcqRel);
        askpass::cancel_host_prompts(&self.host_id);
        self.conn.lock().unwrap().take();
        self.handles.lock().unwrap().clear();
        self.live_sessions.lock().unwrap().clear();
        self.images.lock().unwrap().clear();
        self.groups.clear();
        *self.meta.lock().unwrap() = None;
    }

    pub(crate) fn connect_now(&self) -> Result<(), String> {
        *self.last_failure.lock().unwrap() = None;
        self.connection().map(|_| ())
    }

    pub(crate) fn status_snapshot(&self, spec: &registry::HostSpecRecord) -> HostStatusSnapshot {
        let connected = self.is_connected();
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
        HostStatusSnapshot {
            id: spec.id.clone(),
            label: spec.label.clone(),
            kind: spec.kind.clone(),
            target: spec.target.clone(),
            state: state.into(),
            daemon_version: meta.as_ref().map(|m| m.daemon_version.clone()),
            daemon_pid: meta.as_ref().map(|m| m.daemon_pid),
            session_count,
            capabilities: meta.map_or_else(Vec::new, |m| m.capabilities),
            error: failure.as_ref().map(|f| f.summary.clone()),
            error_code: failure.as_ref().map(|f| f.code.clone()),
            error_detail: failure.and_then(|f| f.detail),
            connect_stage,
        }
    }

    pub(super) fn ensure_connected(&self) {
        let _ = self.connection();
    }

    pub(super) fn connection(&self) -> Result<Arc<Connection>, String> {
        if let Some(existing) = self.conn.lock().unwrap().as_ref()
            && !existing.is_closed()
        {
            return Ok(existing.clone());
        }
        let _connect_guard = self.connect_lock.lock().unwrap();
        if let Some(existing) = self.conn.lock().unwrap().as_ref()
            && !existing.is_closed()
        {
            return Ok(existing.clone());
        }
        if let Some((at, err)) = self.last_failure.lock().unwrap().as_ref()
            && at.elapsed() < RECONNECT_BACKOFF
        {
            return Err(err.summary.clone());
        }
        let epoch = self.disconnect_epoch.load(Ordering::Acquire);
        match self.establish_connection() {
            Ok(fresh) => {
                if self.disconnect_epoch.load(Ordering::Acquire) != epoch {
                    return Err("Connection cancelled.".into());
                }
                *self.last_failure.lock().unwrap() = None;
                *self.conn.lock().unwrap() = Some(fresh.clone());
                Ok(fresh)
            }
            Err(err) => {
                let msg = err.summary.clone();
                *self.last_failure.lock().unwrap() = Some((Instant::now(), err));
                Err(msg)
            }
        }
    }

    pub(crate) fn channel(&self) -> Result<Channel, String> {
        Ok(self.connection()?.channel.clone())
    }

    pub(crate) fn workspace_channel(&self) -> Result<(Channel, Option<String>), String> {
        let conn = self.connection()?;
        Ok((conn.channel.clone(), conn.workspace_client_id.clone()))
    }

    /// Returns a live `(Channel, workspace_client_id)` without blocking the caller
    /// executor if initial daemon connection/spawn is needed.
    pub(crate) async fn workspace_channel_async(
        self: &Arc<Self>,
    ) -> Result<(Channel, Option<String>), String> {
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
        let client = Arc::clone(self);
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.runtime().spawn_blocking(move || {
            let _ = tx.send(client.workspace_channel());
        });
        rx.await
            .map_err(|_| "Daemon connection task failed.".to_owned())?
    }

    pub(crate) fn send_input(&self, cmd: InputCommand) {
        if let Ok(conn) = self.connection() {
            let _ = conn.input_tx.send(cmd);
        }
    }

    fn establish_connection(&self) -> Result<Arc<Connection>, SshFailure> {
        let target = self.target.clone();
        let host_id = self.host_id.clone();
        let host_label = self
            .host_label
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let stage_slot = self.connect_stage.clone();
        let _stage_guard = StageGuard(stage_slot.clone());
        if matches!(target, HostTarget::Ssh { .. }) {
            *stage_slot.lock().unwrap() = Some("ssh".into());
        }
        let handles = self.handles.clone();
        let live_sessions = self.live_sessions.clone();
        let notices = self.notices.clone();
        let groups = self.groups.clone();
        let (conn, daemon_meta) = self.runtime().block_on(async move {
            let (channel, isolated_stdin, proxy_guard, askpass) = match &target {
                HostTarget::Local => {
                    let (ch, stdin) = transport::connect()
                        .await
                        .map_err(|e| SshFailure::new("connection_failed", e.clone(), Some(e)))?;
                    (ch, stdin, None, None)
                }
                _ => {
                    let stage_for_prompt = stage_slot.clone();
                    let on_prompt: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
                        *stage_for_prompt.lock().unwrap() = Some("auth".into());
                    });
                    let (ch, guard, askpass) =
                        stdio::connect_target(&target, &host_id, &host_label, Some(on_prompt))
                            .await?;
                    (ch, None, Some(guard), askpass)
                }
            };

            let mut daemon = transport::daemon_client(channel.clone());
            let status = match daemon.get_status(Empty {}).await {
                Ok(resp) => resp.into_inner(),
                Err(e) => {
                    tokio::time::sleep(Duration::from_millis(80)).await;
                    let stderr = proxy_guard
                        .as_ref()
                        .map(ProxyGuard::stderr_summary)
                        .unwrap_or_default();
                    let cancelled = askpass.as_ref().is_some_and(AskpassSession::was_cancelled);
                    return Err(ssh_error::classify(
                        &stderr,
                        e.message(),
                        cancelled,
                        &target.display_target(),
                    ));
                }
            };
            drop(askpass);
            if matches!(target, HostTarget::Ssh { .. }) {
                *stage_slot.lock().unwrap() = Some("daemon".into());
            }
            if status.protocol_version != PROTOCOL_VERSION {
                let msg = format!(
                    "Protocol version mismatch: client expects v{PROTOCOL_VERSION}, remote termleveld is v{} ({}).",
                    status.protocol_version, status.daemon_version
                );
                return Err(SshFailure::new("protocol_mismatch", msg.clone(), Some(msg)));
            }
            let daemon_meta = DaemonMeta {
                daemon_version: status.daemon_version,
                daemon_pid: status.daemon_pid,
                capabilities: status.capabilities,
            };

            if let Ok(resp) = session_client(channel.clone()).list(Empty {}).await {
                let mut set = live_sessions.lock().unwrap();
                set.clear();
                for s in resp.into_inner().sessions {
                    set.insert(s.id);
                }
            }

            if let Ok(resp) = transport::notification_client(channel.clone())
                .list(Empty {})
                .await
            {
                let payload = resp.into_inner();
                notices.update(payload.revision, payload.notices);
            }
            if let Ok(resp) = group_client(channel.clone()).list(Empty {}).await {
                let payload = resp.into_inner();
                groups.update(payload.revision, payload.groups);
            }

            let closed = Arc::new(AtomicBool::new(false));
            let (input_tx, input_rx) = mpsc::unbounded_channel::<InputCommand>();
            let (control_tx, control_rx) = mpsc::unbounded_channel::<ControlCommand>();

            let (workspace_client_id, t_ws_lifecycle) =
                streams::attach_workspace_lifecycle(channel.clone(), closed.clone()).await;

            let t_input = streams::spawn_input_stream(channel.clone(), input_rx, closed.clone());
            let t_control = control::spawn_control_worker(channel.clone(), control_rx);
            let t_sessions = streams::spawn_session_watcher(
                channel.clone(),
                handles,
                live_sessions,
                closed.clone(),
            );
            let t_groups = streams::spawn_group_watcher(channel.clone(), groups);
            let t_notices = streams::spawn_notification_watcher(channel.clone(), notices);
            let t_bridge = streams::spawn_host_bridge(channel.clone());

            let mut tasks = vec![t_input, t_control, t_sessions, t_groups, t_notices, t_bridge];
            if let Some(task) = t_ws_lifecycle {
                tasks.push(task);
            }

            Ok::<_, SshFailure>((
                Arc::new(Connection {
                    channel,
                    workspace_client_id,
                    input_tx,
                    control_tx,
                    closed,
                    _isolated_stdin: isolated_stdin,
                    _proxy_guard: proxy_guard,
                    tasks,
                }),
                daemon_meta,
            ))
        })?;
        *self.meta.lock().unwrap() = Some(daemon_meta);
        Ok(conn)
    }

    pub(crate) async fn resolve_image_async(
        &self,
        channel: Channel,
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
        let mut cache = self.images.lock().unwrap();
        if cache.len() > 256 {
            cache.clear();
        }
        cache.insert(key, pixels.clone());
        Some(pixels)
    }

    pub(crate) fn get_handle(self: &Arc<Self>, raw_id: &str) -> Result<Arc<SessionHandle>, String> {
        if let Some(existing) = self.handles.lock().unwrap().get(raw_id).cloned()
            && existing.refresh_info().is_ok()
        {
            return Ok(existing);
        }
        let ch = self.channel()?;
        let session_id = raw_id.to_owned();
        let info = self
            .runtime()
            .block_on(async move {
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
}
