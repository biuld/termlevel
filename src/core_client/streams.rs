//! Long-lived gRPC stream tasks owned by each `CoreClient` connection.

use super::{
    SessionHandle,
    control::{GroupCache, NotificationCache},
    session_client, transport,
};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use termlevel_protocol::pb::{
    Empty, HostRequest, HostResponse, InputCommand, host_request::Payload as HostReqPayload,
};
use tokio::{sync::mpsc, task::JoinHandle};
use tokio_stream::{StreamExt, wrappers::UnboundedReceiverStream};
use tonic::transport::Channel;

pub(super) async fn attach_workspace_lifecycle(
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

pub(super) fn spawn_input_stream(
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

pub(super) fn spawn_session_watcher(
    channel: Channel,
    handles: Arc<Mutex<HashMap<String, Arc<SessionHandle>>>>,
    live_sessions: Arc<Mutex<HashSet<String>>>,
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
                live_sessions.lock().unwrap().remove(&event.session_id);
                handles.lock().unwrap().remove(&event.session_id);
            } else {
                live_sessions
                    .lock()
                    .unwrap()
                    .insert(event.session_id.clone());
                if let Some(handle) = handles.lock().unwrap().get(&event.session_id).cloned() {
                    handle.apply_session_event(event);
                }
            }
        }
        closed.store(true, Ordering::Release);
    })
}

pub(super) fn spawn_group_watcher(channel: Channel, groups: Arc<GroupCache>) -> JoinHandle<()> {
    tokio::spawn(async move {
        let Ok(resp) = transport::group_client(channel)
            .watch_groups(Empty {})
            .await
        else {
            return;
        };
        let mut stream = resp.into_inner();
        while let Some(Ok(list)) = stream.next().await {
            groups.update(list.revision, list.groups);
        }
    })
}

pub(super) fn spawn_notification_watcher(
    channel: Channel,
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
            notices.update(list.revision, list.notices);
        }
    })
}

pub(super) fn spawn_host_bridge(channel: Channel) -> JoinHandle<()> {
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
