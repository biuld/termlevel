//! Daemon-sync Watch resource aggregating low-frequency state changes across
//! local and connected remote `CoreClient` instances on top of `watch::WatchHub`.

use super::{WatchBuffer, WatchHub};
use crate::sessions::SessionInfo;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{
        OnceLock,
        atomic::{AtomicU64, Ordering},
    },
};

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct SyncBatch {
    pub(crate) hosts_changed: Vec<String>,
    pub(crate) groups_changed: Vec<String>,
    pub(crate) sessions_removed: Vec<String>,
    pub(crate) sessions_upserted: Vec<SessionInfo>,
    pub(crate) notifications_changed: bool,
    pub(crate) auth_prompt_changed: bool,
}

/// Coalescing strategy for daemon workspace state events:
/// - host and group changes deduplicate by host ID,
/// - session removals supersede pending upserts for the same ID (and vice versa),
/// - notification and SSH auth prompt changes fold into dirty flags.
#[derive(Default)]
struct DaemonSyncBuffer {
    hosts_changed: BTreeSet<String>,
    groups_changed: BTreeSet<String>,
    sessions_removed: BTreeSet<String>,
    sessions_upserted: BTreeMap<String, SessionInfo>,
    notifications_changed: bool,
    auth_prompt_changed: bool,
}

impl WatchBuffer for DaemonSyncBuffer {
    type Batch = SyncBatch;

    fn is_empty(&self) -> bool {
        self.hosts_changed.is_empty()
            && self.groups_changed.is_empty()
            && self.sessions_removed.is_empty()
            && self.sessions_upserted.is_empty()
            && !self.notifications_changed
            && !self.auth_prompt_changed
    }

    fn take_batch(&mut self) -> SyncBatch {
        let notifications_changed = self.notifications_changed;
        self.notifications_changed = false;
        let auth_prompt_changed = self.auth_prompt_changed;
        self.auth_prompt_changed = false;
        SyncBatch {
            hosts_changed: std::mem::take(&mut self.hosts_changed)
                .into_iter()
                .collect(),
            groups_changed: std::mem::take(&mut self.groups_changed)
                .into_iter()
                .collect(),
            sessions_removed: std::mem::take(&mut self.sessions_removed)
                .into_iter()
                .collect(),
            sessions_upserted: std::mem::take(&mut self.sessions_upserted)
                .into_values()
                .collect(),
            notifications_changed,
            auth_prompt_changed,
        }
    }

    fn clear(&mut self) {
        *self = Self::default();
    }
}

static HUB: OnceLock<WatchHub<DaemonSyncBuffer>> = OnceLock::new();
static NOTIFICATIONS_REV: AtomicU64 = AtomicU64::new(0);

fn hub() -> &'static WatchHub<DaemonSyncBuffer> {
    HUB.get_or_init(WatchHub::default)
}

pub(crate) fn open() -> u32 {
    hub().open()
}

pub(crate) fn close(id: u32) {
    hub().close(id);
}

/// Awaits the next coalesced daemon sync batch without polling.
/// Returns an empty batch when the watch is closed.
pub(crate) async fn next(id: u32) -> SyncBatch {
    hub().next(id).await
}

pub(crate) fn notifications_revision() -> u64 {
    NOTIFICATIONS_REV.load(Ordering::Acquire)
}

pub(crate) fn emit_host_changed(host_id: &str) {
    hub().broadcast(|pending| {
        pending.hosts_changed.insert(host_id.to_owned());
    });
}

pub(crate) fn emit_groups_changed(host_id: &str) {
    hub().broadcast(|pending| {
        pending.groups_changed.insert(host_id.to_owned());
    });
}

pub(crate) fn emit_session_removed(qualified_id: String) {
    hub().broadcast(|pending| {
        pending.sessions_upserted.remove(&qualified_id);
        pending.sessions_removed.insert(qualified_id.clone());
    });
}

pub(crate) fn emit_session_upserted(info: SessionInfo) {
    hub().broadcast(|pending| {
        pending.sessions_removed.remove(&info.id);
        pending
            .sessions_upserted
            .insert(info.id.clone(), info.clone());
    });
}

pub(crate) fn emit_notifications_changed() {
    NOTIFICATIONS_REV.fetch_add(1, Ordering::AcqRel);
    hub().broadcast(|pending| {
        pending.notifications_changed = true;
    });
}

pub(crate) fn emit_auth_prompt_changed() {
    hub().broadcast(|pending| {
        pending.auth_prompt_changed = true;
    });
}
