//! Connection lifecycle for `CoreClient`: establishing local Unix-socket or
//! remote P2P QUIC channels, refreshing surviving session handles on
//! reconnect, and supporting background connects.

use super::{
    Connection, CoreClient, DaemonMeta, LiveSessionState, RECONNECT_BACKOFF, StageGuard,
    control::{self, ControlCommand},
    group_client,
    host_error::{HostTarget, RemoteFailure},
    iroh as iroh_transport, session_client, streams, transport,
    watch::daemon as sync_watch,
};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use termlevel_protocol::{
    DAEMON_BUILD_ID, PROTOCOL_VERSION,
    pb::{DaemonStatus, Empty, InputCommand},
};
use tokio::sync::mpsc;

fn parse_semver_core(version: &str) -> Option<(u64, u64, u64)> {
    let head = version.split(['-', '+']).next()?.trim();
    let core = head.strip_prefix('v').unwrap_or(head);
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    Some((major, minor, patch))
}

fn is_daemon_stale(
    status: &DaemonStatus,
    is_local: bool,
    expected_local_mtime: Option<u64>,
) -> bool {
    if is_local {
        if status.build_id.as_deref() != Some(DAEMON_BUILD_ID) {
            return true;
        }
        if let (Some(expected), Some(running)) = (expected_local_mtime, status.binary_mtime_ms)
            && expected != running
        {
            return true;
        }
        return false;
    }

    if status.build_id.as_deref() == Some(DAEMON_BUILD_ID) {
        return false;
    }
    if status.build_id.is_none() {
        return true;
    }
    // Compatible newer remote daemons (same PROTOCOL_VERSION, higher semver)
    // are not older/stale relative to this client.
    if let (Some(remote_ver), Some(client_ver)) = (
        parse_semver_core(&status.daemon_version),
        parse_semver_core(env!("CARGO_PKG_VERSION")),
    ) {
        if remote_ver > client_ver {
            return false;
        }
        if remote_ver < client_ver {
            return true;
        }
    }
    true
}

impl CoreClient {
    pub(crate) fn connect_now(&self) -> Result<(), String> {
        *self.last_failure.lock().unwrap() = None;
        self.connection_with_mode(true).map(|_| ())
    }

    /// Attempts a background connection without persisting failure state when
    /// network access is unavailable.
    pub(crate) fn connect_silent(&self) -> Result<(), String> {
        self.connection_with_mode(false).map(|_| ())
    }

    pub(super) fn connection(&self) -> Result<Arc<Connection>, String> {
        self.connection_with_mode(true)
    }

    pub(super) fn connection_with_mode(
        &self,
        record_failure: bool,
    ) -> Result<Arc<Connection>, String> {
        if let Some(existing) = self.conn.lock().unwrap().as_ref()
            && !existing.is_closed()
        {
            return Ok(existing.clone());
        }
        let _connect_guard = self.connect_lock.lock().unwrap();
        {
            let mut slot = self.conn.lock().unwrap();
            if let Some(existing) = slot.as_ref() {
                if !existing.is_closed() {
                    return Ok(existing.clone());
                }
                slot.take();
            }
        }
        if record_failure
            && let Some((at, err)) = self.last_failure.lock().unwrap().as_ref()
            && at.elapsed() < RECONNECT_BACKOFF
        {
            return Err(err.summary.clone());
        }
        let epoch = self.disconnect_epoch.load(Ordering::Acquire);
        let next_connect_epoch = self.connect_epoch.load(Ordering::Acquire) + 1;
        match self.establish_connection(next_connect_epoch) {
            Ok(fresh) => {
                if self.disconnect_epoch.load(Ordering::Acquire) != epoch {
                    return Err("Connection cancelled.".into());
                }
                *self.last_failure.lock().unwrap() = None;
                self.connection_lost.store(false, Ordering::Release);
                self.connect_epoch
                    .store(next_connect_epoch, Ordering::Release);
                *self.conn.lock().unwrap() = Some(fresh.clone());
                sync_watch::emit_host_changed(&self.host_id);
                Ok(fresh)
            }
            Err(err) => {
                let msg = err.summary.clone();
                if record_failure {
                    *self.last_failure.lock().unwrap() = Some((Instant::now(), err));
                    sync_watch::emit_host_changed(&self.host_id);
                }
                Err(msg)
            }
        }
    }

    fn establish_connection(&self, connect_epoch: u64) -> Result<Arc<Connection>, RemoteFailure> {
        let target = self.target.clone();
        let host_id = self.host_id.clone();
        let stage_slot = self.connect_stage.clone();
        let _stage_guard = StageGuard {
            host_id: host_id.clone(),
            slot: stage_slot.clone(),
        };
        match &target {
            HostTarget::Local => {
                *stage_slot.lock().unwrap() = Some("local_daemon".into());
                sync_watch::emit_host_changed(&host_id);
            }
            HostTarget::Remote { .. } => {
                *stage_slot.lock().unwrap() = Some("remote".into());
                sync_watch::emit_host_changed(&host_id);
            }
            #[cfg(test)]
            HostTarget::UnixSocket(_) => {}
        }
        let pair_token = self.pending_pair_token.lock().unwrap().clone();
        let handles = self.handles.clone();
        let live_sessions = self.live_sessions.clone();
        let notices = self.notices.clone();
        let groups = self.groups.clone();
        let disconnect_epoch_ref = self.disconnect_epoch.clone();
        let connect_disconnect_epoch = disconnect_epoch_ref.load(Ordering::Acquire);
        let connection_lost = self.connection_lost.clone();
        let (conn, daemon_meta, paired_remote) = self.runtime().block_on(async move {
            let is_local = matches!(target, HostTarget::Local);
            let expected_local_mtime = if is_local && !transport::use_isolated_test_daemon() {
                transport::local_cli_binary_mtime_ms()
            } else {
                None
            };

            let (mut channel, mut isolated_stdin, transport_guard, paired_remote) = match &target {
                HostTarget::Local => {
                    let (ch, stdin) = transport::connect()
                        .await
                        .map_err(|e| RemoteFailure::new("connection_failed", e.clone(), Some(e)))?;
                    (transport::RpcChannel::local(ch), stdin, None, false)
                }
                HostTarget::Remote {
                    endpoint_id,
                    relay_url,
                    direct_addrs,
                    ..
                } => {
                    let (ch, guard, paired) = iroh_transport::connect_target(
                        endpoint_id,
                        relay_url.as_deref(),
                        direct_addrs,
                        pair_token.as_deref(),
                    )
                    .await?;
                    (transport::RpcChannel::remote(ch), None, Some(guard), paired)
                }
                #[cfg(test)]
                HostTarget::UnixSocket(path) => {
                    let ch = transport::try_connect_unix(path)
                        .await
                        .map_err(|e| RemoteFailure::new("connection_failed", e.clone(), Some(e)))?;
                    (transport::RpcChannel::remote(ch), None, None, false)
                }
            };

            let mut daemon = transport::daemon_client(channel.clone());
            let mut status = match daemon.get_status(Empty {}).await {
                Ok(resp) => resp.into_inner(),
                Err(e) => {
                    let msg = e.message().to_owned();
                    return Err(RemoteFailure::new("connection_failed", msg.clone(), Some(msg)));
                }
            };
            if matches!(target, HostTarget::Remote { .. }) {
                *stage_slot.lock().unwrap() = Some("daemon".into());
                sync_watch::emit_host_changed(&host_id);
            }
            if status.protocol_version != PROTOCOL_VERSION {
                let msg = format!(
                    "Protocol version mismatch: client expects v{PROTOCOL_VERSION}, remote termleveld is v{} ({}).",
                    status.protocol_version, status.daemon_version
                );
                return Err(RemoteFailure::new(
                    "protocol_mismatch",
                    msg.clone(),
                    Some(msg),
                ));
            }

            // If an older local `termleveld` is idling with zero active PTY sessions and a
            // fresh binary is available on disk, transparently restart it so updates apply
            // without disrupting any live terminal process.
            let mut daemon_stale = is_daemon_stale(&status, is_local, expected_local_mtime);
            if daemon_stale
                && is_local
                && !transport::use_isolated_test_daemon()
                && status.session_count == 0
                && transport::find_cli_binary().is_some()
            {
                let _ = daemon.stop(Empty {}).await;
                drop(daemon);
                drop(channel);
                transport::wait_local_socket_closed(Duration::from_secs(2)).await;
                let (fresh_ch, fresh_stdin) = transport::connect()
                    .await
                    .map_err(|e| RemoteFailure::new("connection_failed", e.clone(), Some(e)))?;
                channel = transport::RpcChannel::local(fresh_ch);
                isolated_stdin = fresh_stdin;
                let mut fresh_daemon = transport::daemon_client(channel.clone());
                status = fresh_daemon
                    .get_status(Empty {})
                    .await
                    .map_err(|e| {
                        let msg = format!("reconnect termleveld: {}", e.message());
                        RemoteFailure::new("connection_failed", msg.clone(), Some(msg))
                    })?
                    .into_inner();
                daemon_stale = is_daemon_stale(&status, is_local, expected_local_mtime);
            }

            let daemon_meta = DaemonMeta {
                daemon_version: status.daemon_version,
                daemon_pid: status.daemon_pid,
                daemon_stale,
                capabilities: status.capabilities,
                hostname: status.hostname.filter(|h| !h.trim().is_empty()),
                home_dir: status.home_dir.filter(|h| !h.trim().is_empty()),
            };

            // Sync global runtime policies (clipboard_read, scrollback) on every
            // connect/reconnect so late-connecting hosts never drift from UI settings.
            crate::hosts::policy::apply_to_channel(channel.clone()).await;

            if let Ok(resp) = session_client(channel.clone()).list(Empty {}).await {
                let sessions = resp.into_inner().sessions;
                {
                    let mut map = live_sessions.lock().unwrap();
                    map.clear();
                    for s in &sessions {
                        map.insert(
                            s.id.clone(),
                            LiveSessionState {
                                group_id: s.group_id.clone(),
                                state: s.state.clone(),
                            },
                        );
                    }
                }
                // Refresh mounted handles for surviving sessions and prune handles
                // whose sessions ended while disconnected.
                let mut by_id: std::collections::HashMap<_, _> = sessions
                    .into_iter()
                    .map(|info| (info.id.clone(), info))
                    .collect();
                let mut hmap = handles.lock().unwrap();
                hmap.retain(|id, handle| {
                    if let Some(info) = by_id.remove(id) {
                        handle.apply_info(info);
                        true
                    } else {
                        false
                    }
                });
            }

            if let Ok(resp) = transport::notification_client(channel.clone())
                .list(Empty {})
                .await
            {
                let payload = resp.into_inner();
                notices.update(&host_id, payload.revision, payload.notices);
            }
            if let Ok(resp) = group_client(channel.clone()).list(Empty {}).await {
                let payload = resp.into_inner();
                groups.update(&host_id, payload.revision, payload.groups);
            }

            let closed = Arc::new(AtomicBool::new(false));
            let drop_ctx = streams::DropContext {
                host_id: host_id.clone(),
                closed: closed.clone(),
                disconnect_epoch: disconnect_epoch_ref,
                expected_epoch: connect_disconnect_epoch,
                connection_lost,
            };
            let (input_tx, input_rx) = mpsc::unbounded_channel::<InputCommand>();
            let (control_tx, control_rx) = mpsc::unbounded_channel::<ControlCommand>();

            let (workspace_client_id, t_ws_lifecycle) =
                streams::attach_workspace_lifecycle(channel.clone(), drop_ctx.clone()).await;

            let t_input =
                streams::spawn_input_stream(channel.clone(), input_rx, drop_ctx.clone());
            let t_control = control::spawn_control_worker(channel.clone(), control_rx);
            let t_sessions = streams::spawn_session_watcher(
                channel.clone(),
                handles,
                live_sessions,
                drop_ctx,
            );
            let t_groups = streams::spawn_group_watcher(host_id.clone(), channel.clone(), groups);
            let t_notices =
                streams::spawn_notification_watcher(host_id.clone(), channel.clone(), notices);
            let t_bridge = streams::spawn_host_bridge(channel.clone());

            let mut tasks = vec![t_input, t_control, t_sessions, t_groups, t_notices, t_bridge];
            if let Some(task) = t_ws_lifecycle {
                tasks.push(task);
            }
            if let Some(task) = transport_guard
                .as_ref()
                .and_then(|guard| guard.spawn_path_watcher(host_id.clone()))
            {
                tasks.push(task);
            }

            Ok::<_, RemoteFailure>((
                Arc::new(Connection {
                    channel,
                    workspace_client_id,
                    connect_epoch,
                    input_tx,
                    control_tx,
                    closed,
                    _isolated_stdin: isolated_stdin,
                    transport_guard,
                    tasks,
                }),
                daemon_meta,
                paired_remote,
            ))
        })?;
        if paired_remote {
            *self.pending_pair_token.lock().unwrap() = None;
        }
        *self.meta.lock().unwrap() = Some(daemon_meta);
        Ok(conn)
    }

    pub(crate) async fn workspace_channel_with_epoch_async(
        self: &Arc<Self>,
    ) -> Result<(transport::RpcChannel, Option<String>, u64), String> {
        {
            let slot = self.conn.lock().unwrap();
            if let Some(existing) = slot.as_ref()
                && !existing.is_closed()
            {
                return Ok((
                    existing.channel.clone(),
                    existing.workspace_client_id.clone(),
                    existing.connect_epoch,
                ));
            }
        }
        if !self.is_local() {
            return Err("Remote host is disconnected.".into());
        }
        let client = Arc::clone(self);
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.runtime().spawn_blocking(move || {
            let _ = tx.send(client.workspace_channel_with_epoch());
        });
        rx.await
            .map_err(|_| "Daemon connection task failed.".to_owned())?
    }
}

#[cfg(test)]
mod tests {
    use super::is_daemon_stale;
    use termlevel_protocol::{DAEMON_BUILD_ID, PROTOCOL_VERSION, pb::DaemonStatus};

    fn status(
        daemon_version: &str,
        build_id: Option<&str>,
        binary_mtime_ms: Option<u64>,
    ) -> DaemonStatus {
        DaemonStatus {
            protocol_version: PROTOCOL_VERSION,
            daemon_version: daemon_version.into(),
            daemon_pid: 1,
            session_count: 0,
            scrollback: 10_000,
            capabilities: Vec::new(),
            hostname: None,
            home_dir: None,
            build_id: build_id.map(str::to_owned),
            binary_mtime_ms,
        }
    }

    #[test]
    fn stale_check_detects_missing_or_mismatched_build_and_local_mtime() {
        let current = env!("CARGO_PKG_VERSION");
        assert!(is_daemon_stale(&status(current, None, None), true, None));
        assert!(is_daemon_stale(
            &status("0.1.0", Some("0.1.0+old"), None),
            true,
            None
        ));
        assert!(!is_daemon_stale(
            &status(current, Some(DAEMON_BUILD_ID), Some(1000)),
            true,
            Some(1000)
        ));
        assert!(is_daemon_stale(
            &status(current, Some(DAEMON_BUILD_ID), Some(1000)),
            true,
            Some(2000)
        ));
        // Remote daemons ignore local binary mtime differences.
        assert!(!is_daemon_stale(
            &status(current, Some(DAEMON_BUILD_ID), Some(1000)),
            false,
            Some(2000)
        ));
        // Older remote daemons remain stale; compatible newer remote daemons do not.
        assert!(is_daemon_stale(
            &status("0.0.1", Some("0.0.1+search-v3"), None),
            false,
            None
        ));
        assert!(!is_daemon_stale(
            &status("99.0.0", Some("99.0.0+search-v3"), None),
            false,
            None
        ));
        // Same semver with a different build suffix is still flagged stale.
        assert!(is_daemon_stale(
            &status(current, Some("0.2.0+old"), None),
            false,
            None
        ));
    }
}
