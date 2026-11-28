//! Async `tokio` + `tonic` gRPC client to `termleveld` over a local Unix socket
//! (or a per-process isolated temp socket during `scripts/nsh test`).

pub(crate) mod convert;
pub(crate) mod handle;
mod rpc;
mod transport;
pub(crate) mod workspace;

use crate::notifications::Notice;
use std::{
    collections::HashMap,
    process::ChildStdin,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use termlevel_protocol::{
    ImageKey,
    input::Pixels,
    pb::{
        self, Empty, FetchImageRequest, HostRequest, HostResponse, InputCommand, SessionId,
        host_request::Payload as HostReqPayload,
    },
};
use tokio::{
    runtime::{Builder, Runtime},
    sync::mpsc,
    task::JoinHandle,
};
use tokio_stream::{StreamExt, wrappers::UnboundedReceiverStream};
use tonic::transport::Channel;

pub(crate) use handle::SessionHandle;
pub(crate) use transport::{session_client, viewport_client};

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
    runtime: Runtime,
    conn: Mutex<Option<Arc<Connection>>>,
    last_failure: Mutex<Option<(Instant, String)>>,
    handles: Arc<Mutex<HashMap<String, Arc<SessionHandle>>>>,
    images: Arc<Mutex<HashMap<ImageKey, Arc<Pixels>>>>,
    pub(super) notices: Arc<NotificationCache>,
}

impl CoreClient {
    fn new() -> Self {
        let runtime = Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("termlevel-grpc")
            .enable_all()
            .build()
            .expect("create termlevel gRPC tokio runtime");
        Self {
            runtime,
            conn: Mutex::new(None),
            last_failure: Mutex::new(None),
            handles: Arc::new(Mutex::new(HashMap::new())),
            images: Arc::new(Mutex::new(HashMap::new())),
            notices: Arc::new(NotificationCache::default()),
        }
    }

    pub(crate) fn runtime(&self) -> &Runtime {
        &self.runtime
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
        &'static self,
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
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.runtime.spawn_blocking(move || {
            let _ = tx.send(self.workspace_channel());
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
        let handles = self.handles.clone();
        let notices = self.notices.clone();
        self.runtime.block_on(async move {
            let (channel, isolated_stdin) = transport::connect().await?;

            let mut daemon = transport::daemon_client(channel.clone());
            daemon
                .get_status(Empty {})
                .await
                .map_err(|e| format!("daemon status check failed: {}", e.message()))?;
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
                attach_workspace_lifecycle(channel.clone(), closed.clone()).await;

            let t_input = spawn_input_stream(channel.clone(), input_rx, closed.clone());
            let t_sessions = spawn_session_watcher(channel.clone(), handles, closed.clone());
            let t_notices = spawn_notification_watcher(channel.clone(), notices);
            let t_bridge = spawn_host_bridge(channel.clone());

            let mut tasks = vec![t_input, t_sessions, t_notices, t_bridge];
            if let Some(task) = t_ws_lifecycle {
                tasks.push(task);
            }

            Ok(Arc::new(Connection {
                channel,
                workspace_client_id,
                input_tx,
                closed,
                _isolated_stdin: isolated_stdin,
                tasks,
            }))
        })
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

    pub(crate) fn get_handle(&'static self, id: &str) -> Result<Arc<SessionHandle>, String> {
        if let Some(existing) = self.handles.lock().unwrap().get(id).cloned()
            && existing.refresh_info().is_ok()
        {
            return Ok(existing);
        }
        let ch = self.channel()?;
        let session_id = id.to_owned();
        let info = self
            .runtime
            .block_on(async move {
                session_client(ch)
                    .get_info(SessionId { session_id })
                    .await
                    .map(|r| r.into_inner())
                    .map_err(|e| e.message().to_owned())
            })
            .map_err(|_| "This terminal session is closed or missing".to_owned())?;
        let handle = Arc::new(SessionHandle::new(self, info));
        self.handles
            .lock()
            .unwrap()
            .insert(id.to_owned(), handle.clone());
        Ok(handle)
    }

    pub(crate) fn remove_handle(&self, id: &str) {
        self.handles.lock().unwrap().remove(id);
    }

    pub(crate) fn clear_handles(&self) {
        self.handles.lock().unwrap().clear();
    }
}

pub(crate) fn client() -> &'static CoreClient {
    static CLIENT: OnceLock<CoreClient> = OnceLock::new();
    CLIENT.get_or_init(CoreClient::new)
}

async fn attach_workspace_lifecycle(
    channel: Channel,
    closed: Arc<AtomicBool>,
) -> (Option<String>, Option<JoinHandle<()>>) {
    let Ok(resp) = transport::workspace_lifecycle_client(channel)
        .attach(Empty {})
        .await
    else {
        return (None, None);
    };
    let mut stream = resp.into_inner();
    let Some(Ok(attached)) = stream.next().await else {
        return (None, None);
    };
    let client_id = attached.client_id;
    let task = tokio::spawn(async move {
        while let Some(Ok(_)) = stream.next().await {}
        closed.store(true, Ordering::Release);
    });
    (Some(client_id), Some(task))
}

fn spawn_input_stream(
    channel: Channel,
    input_rx: mpsc::UnboundedReceiver<InputCommand>,
    closed: Arc<AtomicBool>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let stream = UnboundedReceiverStream::new(input_rx);
        let _ = session_client(channel).stream_input(stream).await;
        closed.store(true, Ordering::Release);
    })
}

fn spawn_session_watcher(
    channel: Channel,
    handles: Arc<Mutex<HashMap<String, Arc<SessionHandle>>>>,
    closed: Arc<AtomicBool>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let Ok(resp) = session_client(channel).watch_sessions(Empty {}).await else {
            closed.store(true, Ordering::Release);
            return;
        };
        let mut stream = resp.into_inner();
        while let Some(Ok(event)) = stream.next().await {
            if event.removed {
                handles.lock().unwrap().remove(&event.session_id);
            } else if let Some(handle) = handles.lock().unwrap().get(&event.session_id).cloned() {
                handle.apply_session_event(event);
            }
        }
        closed.store(true, Ordering::Release);
    })
}

fn spawn_notification_watcher(channel: Channel, notices: Arc<NotificationCache>) -> JoinHandle<()> {
    tokio::spawn(async move {
        let Ok(resp) = transport::notification_client(channel)
            .watch_notifications(Empty {})
            .await
        else {
            return;
        };
        let mut stream = resp.into_inner();
        while let Some(Ok(list)) = stream.next().await {
            notices.update(list.revision, list.notices);
        }
    })
}

fn spawn_host_bridge(channel: Channel) -> JoinHandle<()> {
    tokio::spawn(async move {
        let (resp_tx, resp_rx) = mpsc::unbounded_channel::<HostResponse>();
        let Ok(resp) = transport::bridge_client(channel)
            .attach(UnboundedReceiverStream::new(resp_rx))
            .await
        else {
            return;
        };
        let mut stream = resp.into_inner();
        while let Some(Ok(req)) = stream.next().await {
            let tx = resp_tx.clone();
            tokio::task::spawn_blocking(move || {
                let reply = handle_host_request(req);
                let _ = tx.send(reply);
            });
        }
    })
}

fn handle_host_request(req: HostRequest) -> HostResponse {
    match req.payload {
        Some(HostReqPayload::ClipboardReadGranted(granted)) => {
            match crate::clipboard::read_clipboard(granted) {
                Ok(text) => HostResponse {
                    id: req.id,
                    ok: true,
                    error: String::new(),
                    clipboard_text: Some(text),
                },
                Err(error) => HostResponse {
                    id: req.id,
                    ok: false,
                    error,
                    clipboard_text: None,
                },
            }
        }
        Some(HostReqPayload::ClipboardWriteText(text)) => {
            match crate::clipboard::write_clipboard(&text) {
                Ok(()) => HostResponse {
                    id: req.id,
                    ok: true,
                    error: String::new(),
                    clipboard_text: None,
                },
                Err(error) => HostResponse {
                    id: req.id,
                    ok: false,
                    error,
                    clipboard_text: None,
                },
            }
        }
        None => HostResponse {
            id: req.id,
            ok: false,
            error: "empty host request".into(),
            clipboard_text: None,
        },
    }
}
