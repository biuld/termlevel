//! Global port-forwarding manager, lifecycle hooks, watch fan-out, and remote URL rewriter.

use super::{
    local::{ForwardStats, RunningListener, spawn_local_listener},
    types::{
        NormalizedRule, PortForwardSnapshot, PortForwardSpec, is_loopback_target, normalize_spec,
        rewrite_localhost_url,
    },
};
use crate::core_client::{host_client, normalize_host_id};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
};
use tokio::sync::Notify;

static NEXT_WATCH_ID: AtomicU32 = AtomicU32::new(1);

enum ForwardState {
    Stopped,
    WaitingHost,
    Active(RunningListener),
    Error { code: String, message: String },
}

struct ManagedForward {
    rule: NormalizedRule,
    desired_active: bool,
    state: ForwardState,
    stats: Arc<ForwardStats>,
}

impl ManagedForward {
    fn snapshot(&self) -> PortForwardSnapshot {
        let (status, bound_port, error, error_code) = match &self.state {
            ForwardState::Stopped => ("stopped", None, None, None),
            ForwardState::WaitingHost => ("waiting_host", None, None, None),
            ForwardState::Active(listener) => (
                "active",
                Some(listener.bound_port as u32),
                self.stats.last_error(),
                None,
            ),
            ForwardState::Error { code, message } => {
                ("error", None, Some(message.clone()), Some(code.clone()))
            }
        };
        PortForwardSnapshot {
            id: self.rule.id.clone(),
            host_id: self.rule.host_id.clone(),
            label: self.rule.label.clone(),
            local_host: self.rule.local_host.clone(),
            local_port: self.rule.local_port as u32,
            bound_port,
            remote_host: self.rule.remote_host.clone(),
            remote_port: self.rule.remote_port as u32,
            auto_start: self.rule.auto_start,
            status: status.into(),
            active_connections: self.stats.active_connections.load(Ordering::Acquire),
            total_connections: self.stats.total_connections.load(Ordering::Acquire),
            bytes_sent: self.stats.bytes_sent.load(Ordering::Relaxed),
            bytes_received: self.stats.bytes_received.load(Ordering::Relaxed),
            error,
            error_code,
        }
    }
}

struct WatcherSlot {
    notify: Arc<Notify>,
    dirty: AtomicBool,
    closed: AtomicBool,
}

#[derive(Default)]
struct ManagerState {
    order: Vec<String>,
    entries: HashMap<String, ManagedForward>,
}

#[derive(Default)]
pub(crate) struct PortForwardManager {
    state: Mutex<ManagerState>,
    watchers: Mutex<HashMap<u32, Arc<WatcherSlot>>>,
}

pub(crate) fn manager() -> &'static PortForwardManager {
    static MANAGER: OnceLock<PortForwardManager> = OnceLock::new();
    MANAGER.get_or_init(|| PortForwardManager {
        state: Mutex::new(ManagerState::default()),
        watchers: Mutex::new(HashMap::new()),
    })
}

enum HostReadiness {
    Disconnected,
    Unsupported,
    Ready,
}

fn check_host_readiness(host_id: &str) -> HostReadiness {
    let Ok(client) = host_client(Some(host_id)) else {
        return HostReadiness::Disconnected;
    };
    if !client.is_connected() {
        return HostReadiness::Disconnected;
    }
    if !client.supports_port_forward() {
        return HostReadiness::Unsupported;
    }
    HostReadiness::Ready
}

impl PortForwardManager {
    pub(crate) fn list(&self, host_id: Option<&str>) -> Vec<PortForwardSnapshot> {
        let filter = host_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| normalize_host_id(Some(s)));
        let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .order
            .iter()
            .filter_map(|id| guard.entries.get(id))
            .filter(|entry| filter.is_none_or(|hid| entry.rule.host_id == hid))
            .map(ManagedForward::snapshot)
            .collect()
    }

    pub(crate) fn watch_open(&self) -> u32 {
        let id = NEXT_WATCH_ID.fetch_add(1, Ordering::Relaxed);
        let slot = Arc::new(WatcherSlot {
            notify: Arc::new(Notify::new()),
            dirty: AtomicBool::new(true),
            closed: AtomicBool::new(false),
        });
        self.watchers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, slot);
        id
    }

    pub(crate) async fn watch_next(&self, id: u32) -> Result<Vec<PortForwardSnapshot>, String> {
        let slot = self
            .watchers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&id)
            .cloned();
        let Some(slot) = slot else {
            return Ok(Vec::new());
        };
        loop {
            if slot.closed.load(Ordering::Acquire) {
                return Ok(Vec::new());
            }
            if slot.dirty.swap(false, Ordering::AcqRel) {
                return Ok(self.list(None));
            }
            slot.notify.notified().await;
        }
    }

    pub(crate) fn watch_close(&self, id: u32) {
        let removed = self
            .watchers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
        if let Some(slot) = removed {
            slot.closed.store(true, Ordering::Release);
            slot.notify.notify_waiters();
        }
    }

    fn emit_changed(&self) {
        let watchers = self.watchers.lock().unwrap_or_else(|e| e.into_inner());
        for slot in watchers.values() {
            slot.dirty.store(true, Ordering::Release);
            slot.notify.notify_one();
        }
    }

    fn start_entry(entry: &mut ManagedForward) {
        let prev = std::mem::replace(&mut entry.state, ForwardState::Stopped);
        if let ForwardState::Active(listener) = prev {
            listener.stop();
        }
        entry.stats.set_error(None);
        match check_host_readiness(&entry.rule.host_id) {
            HostReadiness::Disconnected => {
                entry.state = ForwardState::WaitingHost;
            }
            HostReadiness::Unsupported => {
                entry.state = ForwardState::Error {
                    code: "unsupported".into(),
                    message: "Remote termleveld does not support port forwarding yet. Update termleveld on the remote host.".into(),
                };
            }
            HostReadiness::Ready => {
                let stats = Arc::clone(&entry.stats);
                match spawn_local_listener(&entry.rule, stats, || manager().emit_changed()) {
                    Ok(listener) => {
                        entry.state = ForwardState::Active(listener);
                    }
                    Err(failure) => {
                        entry.state = ForwardState::Error {
                            code: failure.code.into(),
                            message: failure.message,
                        };
                    }
                }
            }
        }
    }

    fn stop_entry(entry: &mut ManagedForward, next_state: ForwardState) {
        let prev = std::mem::replace(&mut entry.state, next_state);
        if let ForwardState::Active(listener) = prev {
            listener.stop();
        }
    }

    pub(crate) fn sync_host_rules(
        &self,
        host_id: &str,
        specs: Vec<PortForwardSpec>,
    ) -> Result<Vec<PortForwardSnapshot>, String> {
        let hid = host_id.trim();
        if hid.is_empty() || hid == "local" {
            return Err("Port forwarding is only available for remote hosts.".into());
        }
        let mut normalized = Vec::with_capacity(specs.len());
        let mut keep_ids = HashSet::new();
        for mut spec in specs {
            spec.host_id = hid.to_owned();
            let rule = normalize_spec(spec)?;
            if keep_ids.insert(rule.id.clone()) {
                normalized.push(rule);
            }
        }

        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let remove_ids: Vec<String> = guard
            .entries
            .iter()
            .filter(|(id, entry)| entry.rule.host_id == hid && !keep_ids.contains(*id))
            .map(|(id, _)| id.clone())
            .collect();
        for id in remove_ids {
            if let Some(mut removed) = guard.entries.remove(&id) {
                Self::stop_entry(&mut removed, ForwardState::Stopped);
            }
            guard.order.retain(|existing| existing != &id);
        }

        for rule in normalized {
            if let Some(existing) = guard.entries.get_mut(&rule.id) {
                let transport_changed = existing.rule.local_ip != rule.local_ip
                    || existing.rule.local_port != rule.local_port
                    || existing.rule.remote_host != rule.remote_host
                    || existing.rule.remote_port != rule.remote_port;
                existing.rule = rule;
                if transport_changed && existing.desired_active {
                    Self::start_entry(existing);
                }
            } else {
                let desired_active = rule.auto_start;
                let id = rule.id.clone();
                let mut entry = ManagedForward {
                    rule,
                    desired_active,
                    state: ForwardState::Stopped,
                    stats: Arc::new(ForwardStats::default()),
                };
                if desired_active {
                    Self::start_entry(&mut entry);
                }
                guard.order.push(id.clone());
                guard.entries.insert(id, entry);
            }
        }
        let snapshots: Vec<PortForwardSnapshot> = guard
            .order
            .iter()
            .filter_map(|id| guard.entries.get(id))
            .filter(|e| e.rule.host_id == hid)
            .map(ManagedForward::snapshot)
            .collect();
        drop(guard);
        self.emit_changed();
        Ok(snapshots)
    }

    pub(crate) fn upsert(
        &self,
        spec: PortForwardSpec,
        start_now: bool,
    ) -> Result<PortForwardSnapshot, String> {
        let rule = normalize_spec(spec)?;
        let id = rule.id.clone();
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let snap = if let Some(existing) = guard.entries.get_mut(&id) {
            let transport_changed = existing.rule.host_id != rule.host_id
                || existing.rule.local_ip != rule.local_ip
                || existing.rule.local_port != rule.local_port
                || existing.rule.remote_host != rule.remote_host
                || existing.rule.remote_port != rule.remote_port;
            existing.rule = rule;
            if start_now {
                existing.desired_active = true;
                if transport_changed || !matches!(existing.state, ForwardState::Active(_)) {
                    Self::start_entry(existing);
                }
            } else if transport_changed && existing.desired_active {
                Self::start_entry(existing);
            }
            existing.snapshot()
        } else {
            let desired_active = start_now || rule.auto_start;
            let mut entry = ManagedForward {
                rule,
                desired_active,
                state: ForwardState::Stopped,
                stats: Arc::new(ForwardStats::default()),
            };
            if desired_active {
                Self::start_entry(&mut entry);
            }
            let snap = entry.snapshot();
            guard.order.push(id.clone());
            guard.entries.insert(id, entry);
            snap
        };
        drop(guard);
        self.emit_changed();
        Ok(snap)
    }

    pub(crate) fn start(&self, id: &str) -> Result<PortForwardSnapshot, String> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let entry = guard
            .entries
            .get_mut(id)
            .ok_or_else(|| format!("Unknown port forward '{id}'."))?;
        entry.desired_active = true;
        Self::start_entry(entry);
        let snap = entry.snapshot();
        drop(guard);
        self.emit_changed();
        Ok(snap)
    }

    pub(crate) fn stop(&self, id: &str) -> Result<PortForwardSnapshot, String> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let entry = guard
            .entries
            .get_mut(id)
            .ok_or_else(|| format!("Unknown port forward '{id}'."))?;
        entry.desired_active = false;
        Self::stop_entry(entry, ForwardState::Stopped);
        let snap = entry.snapshot();
        drop(guard);
        self.emit_changed();
        Ok(snap)
    }

    pub(crate) fn remove(&self, id: &str) -> Result<(), String> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(mut removed) = guard.entries.remove(id) {
            Self::stop_entry(&mut removed, ForwardState::Stopped);
        }
        guard.order.retain(|existing| existing != id);
        drop(guard);
        self.emit_changed();
        Ok(())
    }

    pub(crate) fn on_host_connected(&self, host_id: &str) {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let mut changed = false;
        for entry in guard.entries.values_mut() {
            if entry.rule.host_id != host_id {
                continue;
            }
            if (entry.desired_active || entry.rule.auto_start)
                && !matches!(entry.state, ForwardState::Active(_))
            {
                entry.desired_active = true;
                Self::start_entry(entry);
                changed = true;
            }
        }
        drop(guard);
        if changed {
            self.emit_changed();
        }
    }

    pub(crate) fn on_host_disconnected(&self, host_id: &str, keep_desired: bool) {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let mut changed = false;
        for entry in guard.entries.values_mut() {
            if entry.rule.host_id != host_id {
                continue;
            }
            let was_active = matches!(entry.state, ForwardState::Active(_));
            if keep_desired {
                if was_active {
                    Self::stop_entry(entry, ForwardState::WaitingHost);
                    changed = true;
                }
            } else {
                entry.desired_active = entry.rule.auto_start;
                let next = if entry.rule.auto_start {
                    ForwardState::WaitingHost
                } else {
                    ForwardState::Stopped
                };
                if was_active || !matches!(entry.state, ForwardState::Stopped) {
                    Self::stop_entry(entry, next);
                    changed = true;
                }
            }
        }
        drop(guard);
        if changed {
            self.emit_changed();
        }
    }

    pub(crate) fn on_host_removed(&self, host_id: &str) {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let ids: Vec<String> = guard
            .entries
            .iter()
            .filter(|(_, e)| e.rule.host_id == host_id)
            .map(|(id, _)| id.clone())
            .collect();
        if ids.is_empty() {
            return;
        }
        for id in ids {
            if let Some(mut removed) = guard.entries.remove(&id) {
                Self::stop_entry(&mut removed, ForwardState::Stopped);
            }
            guard.order.retain(|existing| existing != &id);
        }
        drop(guard);
        self.emit_changed();
    }

    pub(crate) fn stop_all(&self) {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        for entry in guard.entries.values_mut() {
            Self::stop_entry(entry, ForwardState::Stopped);
        }
        drop(guard);
        self.emit_changed();
    }

    /// Rewrites an HTTP/HTTPS loopback URL clicked inside a remote terminal session
    /// to the active locally forwarded port when a matching rule is running.
    pub(crate) fn rewrite_remote_localhost_url(
        &self,
        host_id: &str,
        raw_url: &str,
    ) -> Option<String> {
        if host_id.is_empty() || host_id == "local" {
            return None;
        }
        rewrite_localhost_url(raw_url, |remote_port| {
            let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            guard.order.iter().find_map(|id| {
                let entry = guard.entries.get(id)?;
                if entry.rule.host_id != host_id
                    || entry.rule.remote_port != remote_port
                    || !is_loopback_target(&entry.rule.remote_host)
                {
                    return None;
                }
                match &entry.state {
                    ForwardState::Active(listener) => Some(listener.bound_port),
                    _ => None,
                }
            })
        })
    }
}
