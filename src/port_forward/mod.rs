//! Native NSH bindings and host lifecycle hooks for local-to-remote TCP port forwarding.

mod local;
mod manager;
#[cfg(test)]
mod tests;
pub(crate) mod types;

use crate::runtime::Runtime;
use manager::manager;
use nsh_core::prelude::*;
use types::{PortForwardSnapshot, PortForwardSpec};

/// TCP port forwarding between the local machine and connected remote hosts.
#[module]
pub struct PortForwards;

#[module]
impl PortForwards {
    /// Lists live port-forwarding snapshots (all remote hosts or filtered by `host_id`).
    pub fn list(host_id: Option<String>) -> Vec<PortForwardSnapshot> {
        if Runtime::preview_mode() {
            return Vec::new();
        }
        manager().list(host_id.as_deref())
    }

    /// Synchronizes persisted rules for one remote host without restarting unchanged active listeners.
    pub fn sync_host_rules(
        host_id: String,
        specs: Vec<PortForwardSpec>,
    ) -> Result<Vec<PortForwardSnapshot>, String> {
        if Runtime::preview_mode() {
            return Ok(Vec::new());
        }
        manager().sync_host_rules(&host_id, specs)
    }

    /// Creates or updates one port-forwarding rule, optionally starting it immediately.
    pub fn upsert(
        spec: PortForwardSpec,
        start_now: Option<bool>,
    ) -> Result<PortForwardSnapshot, String> {
        if Runtime::preview_mode() {
            return Err("Port forwarding is unavailable in preview mode.".into());
        }
        manager().upsert(spec, start_now.unwrap_or(true))
    }

    /// Starts (or retries) an existing port-forwarding rule.
    pub fn start(id: String) -> Result<PortForwardSnapshot, String> {
        if Runtime::preview_mode() {
            return Err("Port forwarding is unavailable in preview mode.".into());
        }
        manager().start(&id)
    }

    /// Stops an active or waiting port-forwarding rule without removing its configuration.
    pub fn stop(id: String) -> Result<PortForwardSnapshot, String> {
        if Runtime::preview_mode() {
            return Err("Port forwarding is unavailable in preview mode.".into());
        }
        manager().stop(&id)
    }

    /// Stops and deletes a port-forwarding rule.
    pub fn remove(id: String) -> Result<(), String> {
        if Runtime::preview_mode() {
            return Ok(());
        }
        manager().remove(&id)
    }

    /// Opens a reactive watch handle yielding full port-forward snapshot lists on change.
    pub fn watch_open() -> u32 {
        if Runtime::preview_mode() {
            return 0;
        }
        manager().watch_open()
    }

    /// Awaits the next port-forward state snapshot for `watch_id`.
    pub async fn watch_next(watch_id: u32) -> Result<Vec<PortForwardSnapshot>, String> {
        if Runtime::preview_mode() || watch_id == 0 {
            return Ok(Vec::new());
        }
        manager().watch_next(watch_id).await
    }

    /// Closes a watch handle opened by `watch_open`.
    pub fn watch_close(watch_id: u32) {
        if watch_id != 0 {
            manager().watch_close(watch_id);
        }
    }
}

pub(crate) fn on_host_connected(host_id: &str) {
    if !Runtime::preview_mode() {
        manager().on_host_connected(host_id);
    }
}

pub(crate) fn on_host_disconnected(host_id: &str, keep_desired: bool) {
    if !Runtime::preview_mode() {
        manager().on_host_disconnected(host_id, keep_desired);
    }
}

pub(crate) fn on_host_removed(host_id: &str) {
    if !Runtime::preview_mode() {
        manager().on_host_removed(host_id);
    }
}

pub(crate) fn stop_all() {
    manager().stop_all();
}

pub(crate) fn rewrite_remote_localhost_url(host_id: &str, raw_url: &str) -> Option<String> {
    if Runtime::preview_mode() {
        return None;
    }
    manager().rewrite_remote_localhost_url(host_id, raw_url)
}
