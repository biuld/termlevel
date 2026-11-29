//! NSH notification history service backed by `termlevel daemon` via `CoreClient`.

use crate::core_client::{
    client, connected_clients, host_client, split_session_id, watch::daemon as sync_watch,
};
use nsh_core::prelude::*;

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct Notice {
    pub id: String,
    pub source: String,
    pub level: String,
    pub session_id: Option<String>,
    pub title: String,
    pub body: String,
    pub created_at: u64,
    pub unread: bool,
    pub count: u32,
    pub program: Option<ProgramNotice>,
    pub git: Option<GitNotice>,
    pub source_title: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ProgramNotice {
    pub record_id: String,
    pub version: u64,
    pub kind: Option<String>,
    pub app: Option<String>,
    pub title: Option<String>,
    pub message: Option<String>,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct GitNotice {
    pub action: String,
    pub group_id: String,
    pub repo: String,
    pub branch: Option<String>,
}

/// In-app notification history served from `termlevel daemon` via push stream.
#[module]
pub struct Notifications;

#[module]
impl Notifications {
    /// Changes whenever history or read state changes across local or connected remote hosts.
    pub fn revision() -> u64 {
        client().ensure_connected();
        sync_watch::notifications_revision()
    }

    /// Newest first, at most 100 entries aggregated across local and connected remote hosts.
    pub fn list() -> Vec<Notice> {
        client().ensure_connected();
        let mut combined = Vec::new();
        for cli in connected_clients() {
            combined.extend(cli.notifications_list());
        }
        combined.sort_by(|a, b| {
            b.created_at
                .cmp(&a.created_at)
                .then_with(|| b.id.cmp(&a.id))
        });
        combined.truncate(100);
        combined
    }

    /// Mark all current entries read across local and connected remote hosts.
    pub fn read_all() {
        for cli in connected_clients() {
            cli.notifications_read_all();
        }
    }

    /// Remove history across local and connected remote hosts without altering session error state.
    pub fn clear() {
        for cli in connected_clients() {
            cli.notifications_clear();
        }
    }

    /// Remove one entry from its owning host; its source session is unaffected.
    pub fn dismiss(id: String) {
        let (host_id, raw_id) = split_session_id(&id);
        if let Ok(cli) = host_client(Some(host_id)) {
            cli.notifications_dismiss(raw_id.to_owned());
        }
    }

    /// App UI errors share the same history as Rust session diagnostics.
    pub fn report(title: String, body: String) {
        client().notifications_report("error", title, body);
    }

    /// App operations can also publish successful informational notices.
    pub fn report_info(title: String, body: String) {
        client().notifications_report("info", title, body);
    }

    /// Record a Git remote operation result with its repository context.
    pub fn report_git(
        level: String,
        action: String,
        group_id: String,
        repo: String,
        branch: Option<String>,
        title: String,
        body: String,
    ) {
        client().notifications_report_git(level, action, group_id, repo, branch, title, body);
    }
}
