//! Push-updated client caches and per-connection ordered async control queue.

use super::{qualify_session_id, transport, watch::daemon as sync_watch};
use crate::{notifications::Notice, sessions::DaemonGroupInfo};
use std::sync::{
    Mutex,
    atomic::{AtomicU64, Ordering},
};
use termlevel_protocol::pb::{
    self, AcknowledgeRequest, ClipboardPolicy, GroupId, ScrollbackValue, SessionId,
    SetSessionGroupRequest,
};
use tokio::{
    sync::{mpsc, oneshot},
    task::JoinHandle,
};
use tonic::transport::Channel;

pub(crate) struct NotificationCache {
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
    pub(super) fn update(&self, host_id: &str, revision: u64, notices: Vec<pb::Notice>) {
        let converted: Vec<Notice> = notices
            .into_iter()
            .map(|n| {
                let mut notice: Notice = n.into();
                notice.id = qualify_session_id(host_id, &notice.id);
                notice.session_id = notice
                    .session_id
                    .map(|sid| qualify_session_id(host_id, &sid));
                notice
            })
            .collect();
        let changed = {
            let mut slot = self.list.lock().unwrap();
            let diff = *slot != converted || self.revision.load(Ordering::Acquire) != revision;
            *slot = converted;
            diff
        };
        self.revision.store(revision, Ordering::Release);
        if changed {
            sync_watch::emit_notifications_changed();
        }
    }

    pub(super) fn clear(&self) {
        let had_items = {
            let mut slot = self.list.lock().unwrap();
            let non_empty = !slot.is_empty();
            slot.clear();
            non_empty
        };
        let prev = self.revision.swap(0, Ordering::AcqRel);
        if had_items || prev > 0 {
            sync_watch::emit_notifications_changed();
        }
    }
}

pub(crate) struct GroupCache {
    revision: AtomicU64,
    list: Mutex<Vec<DaemonGroupInfo>>,
}

impl Default for GroupCache {
    fn default() -> Self {
        Self {
            revision: AtomicU64::new(0),
            list: Mutex::new(Vec::new()),
        }
    }
}

impl GroupCache {
    pub(super) fn update(&self, host_id: &str, revision: u64, groups: Vec<pb::GroupInfo>) {
        let converted: Vec<DaemonGroupInfo> = groups.into_iter().map(Into::into).collect();
        let changed = {
            let mut slot = self.list.lock().unwrap();
            let diff = *slot != converted || self.revision.load(Ordering::Acquire) != revision;
            *slot = converted;
            diff
        };
        self.revision.store(revision, Ordering::Release);
        if changed {
            sync_watch::emit_groups_changed(host_id);
        }
    }

    pub(super) fn revision(&self) -> u64 {
        self.revision.load(Ordering::Acquire)
    }

    pub(super) fn snapshot(&self) -> (u64, Vec<DaemonGroupInfo>) {
        let list = self.list.lock().unwrap().clone();
        (self.revision.load(Ordering::Acquire), list)
    }

    pub(super) fn clear(&self) {
        self.list.lock().unwrap().clear();
        self.revision.store(0, Ordering::Release);
    }
}

/// Fire-and-forget control operations drained strictly in FIFO order per connection.
pub(crate) enum ControlCommand {
    CloseSession(String),
    AcknowledgeSession {
        session_id: String,
        observed_revision: u64,
    },
    UpsertGroup(pb::GroupInfo),
    RemoveGroup(String),
    SetSessionGroup {
        session_id: String,
        group_id: Option<String>,
    },
    SetClipboardRead(bool),
    SetScrollback(u64),
    Flush(oneshot::Sender<()>),
}

pub(super) fn spawn_control_worker(
    channel: Channel,
    mut rx: mpsc::UnboundedReceiver<ControlCommand>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        while let Some(cmd) = rx.recv().await {
            match cmd {
                ControlCommand::CloseSession(session_id) => {
                    let _ = transport::session_client(channel.clone())
                        .close(SessionId { session_id })
                        .await;
                }
                ControlCommand::AcknowledgeSession {
                    session_id,
                    observed_revision,
                } => {
                    let _ = transport::session_client(channel.clone())
                        .acknowledge(AcknowledgeRequest {
                            session_id,
                            observed_revision,
                        })
                        .await;
                }
                ControlCommand::UpsertGroup(group) => {
                    let _ = transport::group_client(channel.clone()).upsert(group).await;
                }
                ControlCommand::RemoveGroup(group_id) => {
                    let _ = transport::group_client(channel.clone())
                        .remove(GroupId { group_id })
                        .await;
                }
                ControlCommand::SetSessionGroup {
                    session_id,
                    group_id,
                } => {
                    let _ = transport::group_client(channel.clone())
                        .set_session_group(SetSessionGroupRequest {
                            session_id,
                            group_id,
                        })
                        .await;
                }
                ControlCommand::SetClipboardRead(allow_read) => {
                    let _ = transport::daemon_client(channel.clone())
                        .set_clipboard_read(ClipboardPolicy { allow_read })
                        .await;
                }
                ControlCommand::SetScrollback(lines) => {
                    let _ = transport::daemon_client(channel.clone())
                        .set_scrollback(ScrollbackValue { lines })
                        .await;
                }
                ControlCommand::Flush(done) => {
                    let _ = done.send(());
                }
            }
        }
    })
}
