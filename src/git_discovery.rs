//! NSH `GitDiscovery` module forwarding repository catalog subscriptions to
//! `termleveld` via gRPC.

use crate::core_client::workspace::git_discovery as rpc;
use nsh_core::prelude::*;

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct Repository {
    pub id: u32,
    pub root: String,
    pub git_dir: String,
    pub common_dir: String,
    pub label: String,
    pub kind: String,
}

#[derive(Clone, Default, JsObject)]
pub struct ContextRoot {
    pub path: String,
    pub root: String,
}

#[derive(Clone, Default, JsObject)]
pub struct Repositories {
    pub paths: Vec<String>,
    pub context_roots: Vec<ContextRoot>,
    pub repositories: Vec<Repository>,
    pub revision: u32,
    pub total: u32,
    pub reset: bool,
    pub scanning: bool,
    pub done: bool,
    pub preferred_root: Option<String>,
    pub error: Option<String>,
}

/// Discovers working trees separately from activating their Git data.
#[module]
pub struct GitDiscovery;

#[module]
impl GitDiscovery {
    /// Subscribes to a group root and known terminal/explicit directories.
    pub fn start(root: String, contexts: Vec<String>, host_id: Option<String>) -> u32 {
        rpc::start(root, contexts, host_id)
    }

    /// Reads one bounded page; a new revision restarts assembly instead of mixing snapshots.
    pub fn poll(id: u32, revision: u32, offset: u32) -> Repositories {
        rpc::poll(id, revision, offset)
    }

    /// Awaits the next pushed discovery snapshot without polling; returns `None` once cancelled.
    pub async fn watch_next(id: u32) -> Option<Repositories> {
        rpc::watch_next(id).await
    }

    /// Updates contextual roots, coalescing rapid cwd changes and cancelling stale probes.
    pub fn update(id: u32, contexts: Vec<String>) {
        rpc::update(id, contexts)
    }

    /// Explicit recovery when a watcher reports an error or watching is unavailable.
    pub fn refresh(id: u32) {
        rpc::refresh(id)
    }

    /// Releases this subscription. Other groups/views using the same root remain subscribed.
    pub fn cancel(id: u32) {
        rpc::cancel(id)
    }
}
