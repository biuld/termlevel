//! Long-lived gRPC stream tasks owned by each `CoreClient` connection.

use super::{
    LiveSessionState, RpcChannel, SessionHandle,
    control::{GroupCache, NotificationCache},
    qualify_session_id, session_client, transport,
    watch::daemon as sync_watch,
};
use crate::sessions::SessionInfo;
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};
use termlevel_protocol::pb::{
    Empty, HostRequest, HostResponse, InputCommand, host_request::Payload as HostReqPayload,
};
use tokio::{sync::mpsc, task::JoinHandle};
use tokio_stream::{StreamExt, wrappers::UnboundedReceiverStream};

#[derive(Clone)]
pub(super) struct DropContext {
    pub(super) host_id: String,
    pub(super) closed: Arc<AtomicBool>,
    pub(super) disconnect_epoch: Arc<AtomicU64>,
    pub(super) expected_epoch: u64,
    pub(super) connection_lost: Arc<AtomicBool>,
}

fn mark_connection_closed(ctx: &DropContext) {
    if !ctx.closed.swap(true, Ordering::AcqRel) {
        let unexpected = ctx.disconnect_epoch.load(Ordering::Acquire) == ctx.expected_epoch;
        if unexpected {
            ctx.connection_lost.store(true, Ordering::Release);
            if ctx.host_id != "local" {
                crate::port_forward::on_host_disconnected(&ctx.host_id, true);
            }
        }
        sync_watch::emit_host_changed(&ctx.host_id);
        sync_watch::emit_notifications_changed();
    }
}

pub(super) async fn attach_workspace_lifecycle(
    channel: RpcChannel,
    ctx: DropContext,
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
        mark_connection_closed(&ctx);
    });
    (Some(client_id), Some(task))
}

pub(super) fn spawn_input_stream(
    channel: RpcChannel,
    input_rx: mpsc::UnboundedReceiver<InputCommand>,
    ctx: DropContext,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let stream = UnboundedReceiverStream::new(input_rx);
        let _ = session_client(channel).stream_input(stream).await;
        mark_connection_closed(&ctx);
    })
}

pub(super) fn spawn_session_watcher(
    channel: RpcChannel,
    handles: Arc<Mutex<HashMap<String, Arc<SessionHandle>>>>,
    live_sessions: Arc<Mutex<HashMap<String, LiveSessionState>>>,
    ctx: DropContext,
) -> JoinHandle<()> {
    let host_id = ctx.host_id.clone();
    tokio::spawn(async move {
        let Ok(resp) = session_client(channel).watch_sessions(Empty {}).await else {
            mark_connection_closed(&ctx);
            return;
        };
        let mut stream = resp.into_inner();
        while let Some(Ok(event)) = stream.next().await {
            let removed = event.removed
                || event
                    .info
                    .as_ref()
                    .is_some_and(|info| info.state == "closed");
            if removed {
                let existed = live_sessions
                    .lock()
                    .unwrap()
                    .remove(&event.session_id)
                    .is_some();
                if let Some(handle) = handles.lock().unwrap().remove(&event.session_id) {
                    handle.mark_removed(event.revision);
                }
                if existed {
                    sync_watch::emit_host_changed(&host_id);
                }
                sync_watch::emit_session_removed(qualify_session_id(&host_id, &event.session_id));
            } else {
                let mut should_emit_upsert = false;
                let mut host_count_changed = false;
                {
                    let mut map = live_sessions.lock().unwrap();
                    match (map.get_mut(&event.session_id), event.info.as_ref()) {
                        (None, Some(info)) => {
                            map.insert(
                                event.session_id.clone(),
                                LiveSessionState {
                                    group_id: info.group_id.clone(),
                                    state: info.state.clone(),
                                },
                            );
                            host_count_changed = true;
                            should_emit_upsert = true;
                        }
                        (None, None) => {
                            map.insert(event.session_id.clone(), LiveSessionState::default());
                            host_count_changed = true;
                        }
                        (Some(prev), Some(info)) => {
                            let group_changed = prev.group_id != info.group_id;
                            let exited_now = prev.state != "exited" && info.state == "exited";
                            if group_changed || exited_now {
                                should_emit_upsert = true;
                            }
                            prev.group_id = info.group_id.clone();
                            prev.state = info.state.clone();
                        }
                        (Some(_), None) => {}
                    }
                }
                if host_count_changed {
                    sync_watch::emit_host_changed(&host_id);
                }
                if should_emit_upsert && let Some(pb_info) = event.info.clone() {
                    let mut info: SessionInfo = pb_info.into();
                    info.id = qualify_session_id(&host_id, &event.session_id);
                    sync_watch::emit_session_upserted(info);
                }
                if let Some(handle) = handles.lock().unwrap().get(&event.session_id).cloned() {
                    handle.apply_session_event(event);
                }
            }
        }
        mark_connection_closed(&ctx);
    })
}

pub(super) fn spawn_group_watcher(
    host_id: String,
    channel: RpcChannel,
    groups: Arc<GroupCache>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let Ok(resp) = transport::group_client(channel)
            .watch_groups(Empty {})
            .await
        else {
            return;
        };
        let mut stream = resp.into_inner();
        while let Some(Ok(list)) = stream.next().await {
            groups.update(&host_id, list.revision, list.groups);
        }
    })
}

pub(super) fn spawn_notification_watcher(
    host_id: String,
    channel: RpcChannel,
    notices: Arc<NotificationCache>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let Ok(resp) = transport::notification_client(channel)
            .watch_notifications(Empty {})
            .await
        else {
            return;
        };
        let mut stream = resp.into_inner();
        while let Some(Ok(list)) = stream.next().await {
            notices.update(&host_id, list.revision, list.notices);
        }
    })
}

pub(super) fn spawn_host_bridge(channel: RpcChannel) -> JoinHandle<()> {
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
