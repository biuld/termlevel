//! NSH native session service backed by `termlevel daemon` via `CoreClient`.

use crate::core_client::{
    client, client_for_session, connected_clients, host_client, is_local_host, normalize_host_id,
    qualify_session_id, registry, shared_runtime, split_session_id,
};
use nsh_core::prelude::*;
use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicU64, Ordering},
};

pub(crate) use crate::core_client::SessionHandle;
pub(crate) use termlevel_protocol::home_directory;

/// Result of routing pointer/wheel events to the terminal's mouse reporter.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MouseReport {
    Encoded,
    NotReporting { held: bool },
}

/// Latest OSC 9;4 snapshot for one terminal.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ProgressInfo {
    pub state: String,
    pub percent: Option<u32>,
}

/// Aggregate OSC 7501 state for one terminal.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ActivityInfo {
    pub state: String,
    pub id: String,
    pub version: u64,
    pub unread: bool,
    pub pending_count: u32,
    pub kind: Option<String>,
    pub app: Option<String>,
    pub title: Option<String>,
    pub message: Option<String>,
    pub percent: Option<u32>,
}

/// One resolved presentation, shared by the sidebar, tooltip and accessibility.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct TerminalStatusInfo {
    pub state: String,
    pub label: String,
    pub detail: Option<String>,
    pub app: Option<String>,
    pub agent_app: Option<String>,
    pub pending_count: u32,
    pub progress: Option<ResolvedProgress>,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ResolvedProgress {
    pub source: String,
    pub state: String,
    pub percent: Option<u32>,
    pub indeterminate: bool,
    pub animate: bool,
    pub label: String,
}

/// One OSC 3008 hierarchical context.
#[derive(Debug, Clone, PartialEq, Eq, Default, JsObject)]
pub struct SessionContext {
    pub id: String,
    pub kind: String,
    pub user: Option<String>,
    pub hostname: Option<String>,
    pub cwd: Option<String>,
    pub comm: Option<String>,
    pub cmdline: Option<String>,
    pub session: Option<String>,
    pub container: Option<String>,
    pub vm: Option<String>,
    pub pid: Option<u64>,
    pub exit: Option<String>,
    pub status: Option<u64>,
    pub signal: Option<String>,
}

/// One OSC 1337 SetUserVar value.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct UserVar {
    pub name: String,
    pub value: String,
}

/// Low-frequency session metadata. No terminal output crosses this interface.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct SessionInfo {
    pub id: String,
    pub cwd: String,
    pub current_cwd: Option<String>,
    pub title: String,
    pub icon_name: String,
    pub state: String,
    pub exit_code: Option<u32>,
    pub error: Option<String>,
    pub input_warning: Option<String>,
    pub pid: Option<u32>,
    pub progress: Option<ProgressInfo>,
    pub activity: Option<ActivityInfo>,
    pub context: Option<SessionContext>,
    pub comment: String,
    pub user_vars: Vec<UserVar>,
    pub mouse_shape: String,
    pub at_prompt: bool,
    pub shell_phase: String,
    pub last_command: Option<String>,
    pub last_exit_code: Option<i32>,
    pub status_revision: u64,
    pub status: TerminalStatusInfo,
    pub group_id: Option<String>,
}

/// One custom environment variable passed when starting a PTY session.
#[derive(Debug, Clone, Default, PartialEq, Eq, JsObject)]
pub struct EnvVarEntry {
    pub name: String,
    pub value: String,
}

/// Structured options for opening a new PTY session in a target host's daemon.
#[derive(Debug, Clone, Default, PartialEq, Eq, JsObject)]
pub struct SessionOpenOptions {
    pub cwd: String,
    pub foreground: Option<String>,
    pub background: Option<String>,
    pub shell: Option<String>,
    pub args: Option<Vec<String>>,
    pub login_shell: Option<bool>,
    pub env: Option<Vec<EnvVarEntry>>,
    pub identity: Option<String>,
    pub host_id: Option<String>,
    pub group_id: Option<String>,
    pub shell_integration: Option<bool>,
}

/// Structured options for retrying a failed or exited session under the same ID.
#[derive(Debug, Clone, Default, PartialEq, Eq, JsObject)]
pub struct SessionRetryOptions {
    pub session_id: String,
    pub cwd: Option<String>,
    pub foreground: Option<String>,
    pub background: Option<String>,
    pub shell: Option<String>,
    pub args: Option<Vec<String>>,
    pub login_shell: Option<bool>,
    pub env: Option<Vec<EnvVarEntry>>,
    pub replace_args: Option<bool>,
    pub replace_env: Option<bool>,
    pub identity: Option<String>,
    pub group_id: Option<String>,
    pub shell_integration: Option<bool>,
}

/// Active foreground or background work detected inside a running terminal session.
#[derive(Debug, Clone, Default, PartialEq, Eq, JsObject)]
pub struct SessionRunningWorkInfo {
    pub session_id: String,
    pub has_foreground: bool,
    pub has_background: bool,
    pub foreground_commands: Vec<String>,
    pub background_commands: Vec<String>,
    pub status_label: Option<String>,
}

/// Authoritative group metadata stored in `termleveld`.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct DaemonGroupInfo {
    pub id: String,
    pub title: String,
    pub cwd: String,
    pub color: String,
}

/// Live groups and sessions reported by one host's `termleveld`.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct HostWorkspaceSnapshot {
    pub host_id: String,
    pub connected: bool,
    pub groups: Vec<DaemonGroupInfo>,
    pub sessions: Vec<SessionInfo>,
}

fn next_error_session_id(host_id: Option<&str>) -> String {
    static ERROR_SEQ: AtomicU64 = AtomicU64::new(1);
    let seq = ERROR_SEQ.fetch_add(1, Ordering::Relaxed);
    let raw = format!("session-error-{}-{seq}", std::process::id());
    qualify_session_id(normalize_host_id(host_id), &raw)
}

fn error_session_info_with_id(id: String, cwd: String, error: String) -> SessionInfo {
    SessionInfo {
        id,
        cwd,
        current_cwd: None,
        title: String::new(),
        icon_name: String::new(),
        state: "error".into(),
        exit_code: None,
        error: Some(error.clone()),
        input_warning: None,
        pid: None,
        progress: None,
        activity: None,
        context: None,
        comment: String::new(),
        user_vars: Vec::new(),
        mouse_shape: "text".into(),
        at_prompt: false,
        shell_phase: "unknown".into(),
        last_command: None,
        last_exit_code: None,
        status_revision: 0,
        status: TerminalStatusInfo {
            state: "hostError".into(),
            label: "Terminal error".into(),
            detail: Some(error),
            ..Default::default()
        },
        group_id: None,
    }
}

fn error_session_info(host_id: Option<&str>, cwd: String, error: String) -> SessionInfo {
    error_session_info_with_id(next_error_session_id(host_id), cwd, error)
}

pub(crate) fn scrollback_limit() -> usize {
    client().get_scrollback()
}

/// Explicit process operations forwarded to `termlevel daemon`.
#[module]
pub struct Sessions;

#[module]
impl Sessions {
    /// Opens a real PTY in the target host's daemon using the configured shell options.
    pub fn open(options: SessionOpenOptions) -> SessionInfo {
        let cli = match host_client(options.host_id.as_deref()) {
            Ok(cli) => cli,
            Err(error) => {
                return error_session_info(options.host_id.as_deref(), options.cwd, error);
            }
        };
        let env = options
            .env
            .unwrap_or_default()
            .into_iter()
            .map(|e| termlevel_protocol::pb::EnvVar {
                name: e.name,
                value: e.value,
            })
            .collect();
        let req = termlevel_protocol::pb::SessionOpenRequest {
            cwd: options.cwd.clone(),
            foreground: options.foreground,
            background: options.background,
            shell: options.shell,
            identity: options.identity,
            group_id: options.group_id,
            shell_integration: options.shell_integration,
            args: options.args.unwrap_or_default(),
            login_shell: options.login_shell,
            env,
        };
        match cli.open_session(req) {
            Ok(info) => info,
            Err(error) => error_session_info(options.host_id.as_deref(), options.cwd, error),
        }
    }

    /// Retries starting a failed or exited session in place under the same session ID
    /// without blocking the UI thread.
    pub async fn retry(options: SessionRetryOptions) -> SessionInfo {
        let fallback_cwd = options.cwd.clone().unwrap_or_else(|| "~".into());
        let (cli, raw_id) = match client_for_session(&options.session_id) {
            Ok(pair) => pair,
            Err(error) => {
                return error_session_info_with_id(options.session_id, fallback_cwd, error);
            }
        };
        let session_id = options.session_id.clone();
        let (tx, rx) = tokio::sync::oneshot::channel();
        shared_runtime().spawn_blocking(move || {
            let env = options
                .env
                .unwrap_or_default()
                .into_iter()
                .map(|e| termlevel_protocol::pb::EnvVar {
                    name: e.name,
                    value: e.value,
                })
                .collect();
            let req = termlevel_protocol::pb::SessionRetryRequest {
                session_id: raw_id,
                cwd: options.cwd,
                foreground: options.foreground,
                background: options.background,
                shell: options.shell,
                identity: options.identity,
                group_id: options.group_id,
                shell_integration: options.shell_integration,
                args: options.args.unwrap_or_default(),
                login_shell: options.login_shell,
                env,
                replace_args: options.replace_args,
                replace_env: options.replace_env,
            };
            let info = match cli.retry_session(req) {
                Ok(info) => info,
                Err(error) => error_session_info_with_id(session_id, fallback_cwd, error),
            };
            let _ = tx.send(info);
        });
        rx.await.unwrap_or_else(|_| {
            error_session_info_with_id(
                options.session_id,
                "~".into(),
                "Session retry task cancelled.".into(),
            )
        })
    }

    /// Inspects active foreground or background processes for the given sessions
    /// (or all local running sessions when `session_ids` is empty) off the UI thread.
    pub async fn check_running_work(session_ids: Vec<String>) -> Vec<SessionRunningWorkInfo> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        shared_runtime().spawn_blocking(move || {
            let results = if session_ids.is_empty() {
                client().check_running_work(Vec::new())
            } else {
                let mut by_host: BTreeMap<&str, Vec<String>> = BTreeMap::new();
                for qualified in &session_ids {
                    let (host_id, raw_id) = split_session_id(qualified);
                    by_host.entry(host_id).or_default().push(raw_id.to_owned());
                }
                let mut out = Vec::new();
                for (host_id, raw_ids) in by_host {
                    if let Ok(cli) = host_client(Some(host_id)) {
                        out.extend(cli.check_running_work(raw_ids));
                    }
                }
                out
            };
            let _ = tx.send(results);
        });
        rx.await.unwrap_or_default()
    }

    /// Existing sessions across local and connected remote daemons for reattach.
    pub fn list() -> Vec<SessionInfo> {
        let mut sessions = Vec::new();
        for cli in connected_clients() {
            sessions.extend(cli.list_sessions());
        }
        sessions
    }

    /// Authoritative groups stored in a host's daemon (`"local"` when omitted).
    pub fn list_groups(host_id: Option<String>) -> Vec<DaemonGroupInfo> {
        match host_client(host_id.as_deref()) {
            Ok(cli) => cli.list_groups(),
            Err(_) => Vec::new(),
        }
    }

    /// Non-blocking monotonic revision of a host's `WatchGroups` cache.
    pub fn groups_revision(host_id: Option<String>) -> u64 {
        match host_client(host_id.as_deref()) {
            Ok(cli) => cli.groups_revision(),
            Err(_) => 0,
        }
    }

    /// Non-blocking snapshot of a host's `WatchGroups` cache (never stalls the UI thread).
    pub fn cached_groups(host_id: Option<String>) -> Vec<DaemonGroupInfo> {
        match host_client(host_id.as_deref()) {
            Ok(cli) => cli.cached_groups(),
            Err(_) => Vec::new(),
        }
    }

    /// Enqueues an authoritative group upsert in the target host's FIFO control queue.
    pub fn upsert_group(host_id: Option<String>, group: DaemonGroupInfo) {
        if let Ok(cli) = host_client(host_id.as_deref()) {
            cli.upsert_group(group.id, group.title, group.cwd, group.color);
        }
    }

    /// Enqueues removal of a group from the target host's daemon (unassigns its sessions).
    pub fn remove_group(host_id: Option<String>, group_id: String) {
        if let Ok(cli) = host_client(host_id.as_deref()) {
            cli.remove_group(group_id);
        }
    }

    /// Enqueues updating the daemon group ID for a live session.
    pub fn set_group(session_id: String, group_id: Option<String>) {
        if let Ok((cli, raw_id)) = client_for_session(&session_id) {
            cli.set_session_group(raw_id, group_id);
        }
    }

    /// Queries one host's live groups and sessions off the UI thread without auto-connecting remotes.
    pub async fn list_host_workspace(host_id: String) -> Result<HostWorkspaceSnapshot, String> {
        let key = normalize_host_id(Some(&host_id)).to_owned();
        let cli = host_client(Some(&key))?;
        let local = is_local_host(Some(&key));
        let (tx, rx) = tokio::sync::oneshot::channel();
        shared_runtime().spawn_blocking(move || {
            let connected = if local {
                cli.connect_now().is_ok()
            } else {
                cli.is_connected()
            };
            let (groups, sessions) = if connected {
                (cli.list_groups(), cli.list_sessions())
            } else {
                (Vec::new(), Vec::new())
            };
            let _ = tx.send(HostWorkspaceSnapshot {
                host_id: key,
                connected,
                groups,
                sessions,
            });
        });
        rx.await
            .map_err(|_| "Host workspace query cancelled.".to_owned())
    }

    /// Detaches the local client handle from a session while keeping the daemon PTY running.
    pub fn detach(id: String) {
        if let Ok((cli, raw_id)) = client_for_session(&id) {
            cli.detach_session(raw_id);
        }
    }

    /// Terminates a session and removes its identity. Safe to call twice.
    pub fn close(id: String) {
        if let Ok((cli, raw_id)) = client_for_session(&id) {
            cli.close_session(raw_id);
        }
    }

    /// Marks done, blocked and error program status as seen by the user.
    pub fn acknowledge(id: String, observed_revision: u64) {
        if let Ok((cli, raw_id)) = client_for_session(&id) {
            cli.acknowledge_session(raw_id, observed_revision);
        }
    }

    /// Terminates local sessions explicitly and disconnects remote host tunnels.
    pub fn shutdown() {
        client().shutdown_sessions();
        registry::disconnect_all_remote_hosts();
    }

    /// Whether explicitly closed local sessions have reaped their child and stopped I/O.
    pub fn settled() -> bool {
        client().sessions_settled()
    }

    /// Allows terminal programs to read the system clipboard via OSC52.
    pub fn set_clipboard_read(allow: bool) {
        crate::hosts::policy::set_clipboard_read(allow);
    }

    /// Lines kept above the screen. Applies to open sessions and the next one opened.
    pub fn set_scrollback(lines: u32) {
        crate::hosts::policy::set_scrollback(u64::from(lines));
    }
}
