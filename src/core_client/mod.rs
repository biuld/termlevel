//! Async `tokio` + `tonic` gRPC client to `termleveld` (local Unix domain socket
//! or remote SSH `termleveld proxy` stdio tunnel).

pub(crate) mod convert;
pub(crate) mod handle;
pub(crate) mod registry;
mod rpc;
pub(crate) mod stdio;
mod streams;
#[cfg(test)]
mod tests;
mod transport;
pub(crate) mod workspace;

use crate::notifications::Notice;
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
    pb::{self, Empty, FetchImageRequest, InputCommand, SessionId},
};
use tokio::{runtime::Runtime, sync::mpsc, task::JoinHandle};
use tonic::transport::Channel;

pub(crate) use handle::SessionHandle;
pub(crate) use registry::{
    client_for_session, connected_clients, host_client, is_local_host, local_client as client,
    normalize_host_id, qualify_session_id, shared_runtime, split_session_id,
};
pub(crate) use transport::{session_client, viewport_client};

#[derive(Clone, Debug)]
pub(crate) struct DaemonMeta {
    pub(crate) daemon_version: String,
    pub(crate) daemon_pid: u32,
    pub(crate) capabilities: Vec<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct HostStatusSnapshot {
    pub(crate) id: String,
    pub(crate) label: String,
    pub(crate) kind: String,
    pub(crate) target: String,
    pub(crate) state: String,
    pub(crate) daemon_version: Option<String>,
    pub(crate) daemon_pid: Option<u32>,
    pub(crate) session_count: u64,
    pub(crate) capabilities: Vec<String>,
    pub(crate) error: Option<String>,
}

pub(super) struct NotificationCache {
    pub(super) revision: AtomicU64,
    pub(super) list: Mutex<Vec<Notice>>,
}

impl Default for NotificationCache {
    fn default() -> Self {
        Self {
            revision: AtomicU64::new(0),
            list: Mutex::new(Vec::new()),
        }
    }
}

impl NotificationCache {
    pub(super) fn update(&self, revision: u64, notices: Vec<pb::Notice>) {
        let converted: Vec<Notice> = notices.into_iter().map(Into::into).collect();
        *self.list.lock().unwrap() = converted;
        self.revision.store(revision, Ordering::Release);
    }
}

struct Connection {
    channel: Channel,
    workspace_client_id: Option<String>,
    input_tx: mpsc::UnboundedSender<InputCommand>,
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
    target: HostTarget,
    conn: Mutex<Option<Arc<Connection>>>,
    meta: Mutex<Option<DaemonMeta>>,
    last_failure: Mutex<Option<(Instant, String)>>,
    handles: Arc<Mutex<HashMap<String, Arc<SessionHandle>>>>,
    pub(super) live_sessions: Arc<Mutex<HashSet<String>>>,
    images: Arc<Mutex<HashMap<ImageKey, Arc<Pixels>>>>,
    pub(super) notices: Arc<NotificationCache>,
}

impl CoreClient {
    pub(super) fn new(host_id: String, target: HostTarget) -> Self {
        Self {
            host_id,
            target,
            conn: Mutex::new(None),
            meta: Mutex::new(None),
            last_failure: Mutex::new(None),
            handles: Arc::new(Mutex::new(HashMap::new())),
            live_sessions: Arc::new(Mutex::new(HashSet::new())),
            images: Arc::new(Mutex::new(HashMap::new())),
            notices: Arc::new(NotificationCache::default()),
        }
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
        self.conn.lock().unwrap().take();
        self.handles.lock().unwrap().clear();
        self.live_sessions.lock().unwrap().clear();
        self.images.lock().unwrap().clear();
        *self.meta.lock().unwrap() = None;
    }

    pub(crate) fn connect_now(&self) -> Result<(), String> {
        *self.last_failure.lock().unwrap() = None;
        self.connection().map(|_| ())
    }

    pub(crate) fn status_snapshot(&self, spec: &registry::HostSpecRecord) -> HostStatusSnapshot {
        let connected = self.is_connected();
        let meta = self.meta.lock().unwrap().clone();
        let error = if connected {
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
        } else if error.is_some() {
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
            error,
        }
    }

    pub(super) fn ensure_connected(&self) {
        let _ = self.connection();
    }

    fn connection(&self) -> Result<Arc<Connection>, String> {
        let mut slot = self.conn.lock().unwrap();
        if let Some(existing) = slot.as_ref()
            && !existing.is_closed()
        {
            return Ok(existing.clone());
        }
        if let Some((at, err)) = self.last_failure.lock().unwrap().as_ref()
            && at.elapsed() < RECONNECT_BACKOFF
        {
            return Err(err.clone());
        }
        match self.establish_connection() {
            Ok(fresh) => {
                *self.last_failure.lock().unwrap() = None;
                *slot = Some(fresh.clone());
                Ok(fresh)
            }
            Err(err) => {
                *self.last_failure.lock().unwrap() = Some((Instant::now(), err.clone()));
                Err(err)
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

    fn establish_connection(&self) -> Result<Arc<Connection>, String> {
        let target = self.target.clone();
        let handles = self.handles.clone();
        let live_sessions = self.live_sessions.clone();
        let notices = self.notices.clone();
        let meta_slot = self.meta.lock().unwrap().clone();
        let _ = meta_slot;
        let (conn, daemon_meta) = self.runtime().block_on(async move {
            let (channel, isolated_stdin, proxy_guard) = match &target {
                HostTarget::Local => {
                    let (ch, stdin) = transport::connect().await?;
                    (ch, stdin, None)
                }
                _ => {
                    let (ch, guard) = stdio::connect_target(&target).await?;
                    (ch, None, Some(guard))
                }
            };

            let mut daemon = transport::daemon_client(channel.clone());
            let status = daemon
                .get_status(Empty {})
                .await
                .map_err(|e| {
                    let extra = proxy_guard
                        .as_ref()
                        .map(ProxyGuard::stderr_summary)
                        .filter(|s| !s.is_empty());
                    match extra {
                        Some(stderr) => format!("daemon status check failed: {stderr}"),
                        None => format!("daemon status check failed: {}", e.message()),
                    }
                })?
                .into_inner();
            if status.protocol_version != PROTOCOL_VERSION {
                return Err(format!(
                    "Protocol version mismatch: client expects v{PROTOCOL_VERSION}, remote termleveld is v{} ({}).",
                    status.protocol_version, status.daemon_version
                ));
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

            let closed = Arc::new(AtomicBool::new(false));
            let (input_tx, input_rx) = mpsc::unbounded_channel::<InputCommand>();

            let (workspace_client_id, t_ws_lifecycle) =
                streams::attach_workspace_lifecycle(channel.clone(), closed.clone()).await;

            let t_input = streams::spawn_input_stream(channel.clone(), input_rx, closed.clone());
            let t_sessions = streams::spawn_session_watcher(
                channel.clone(),
                handles,
                live_sessions,
                closed.clone(),
            );
            let t_notices = streams::spawn_notification_watcher(channel.clone(), notices);
            let t_bridge = streams::spawn_host_bridge(channel.clone());

            let mut tasks = vec![t_input, t_sessions, t_notices, t_bridge];
            if let Some(task) = t_ws_lifecycle {
                tasks.push(task);
            }

            Ok::<_, String>((
                Arc::new(Connection {
                    channel,
                    workspace_client_id,
                    input_tx,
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
