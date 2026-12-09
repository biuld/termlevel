//! gRPC operations for sessions, groups, notifications, output search, and debug probes.
//!
//! Void mutations enqueue onto the per-connection FIFO `ControlCommand` worker so
//! remote SSH round-trips never stall the UI thread, while linearizable reads flush
//! the queue first so read-after-write semantics remain deterministic.

use super::{
    CoreClient, LiveSessionState,
    control::ControlCommand,
    debug_session_client, group_client, qualify_session_id,
    registry::LOCAL_HOST_ID,
    session_client, terminal_search_client,
    timeout::{
        CONTROL_RPC_TIMEOUT, SEARCH_RPC_TIMEOUT, SELECTION_RPC_TIMEOUT, block_on_opt,
        block_on_result,
    },
    transport,
    watch::daemon as sync_watch,
};
use crate::{
    notifications::Notice,
    search::output::OutputResults,
    sessions::{DaemonGroupInfo, SessionInfo},
};
use termlevel_protocol::{
    SCROLLBACK_LIMIT,
    pb::{
        DismissNoticeRequest, Empty, GroupInfo, OutputSearchQueryRequest,
        OutputSearchRevealRequest, ReportGitNoticeRequest, ReportNoticeRequest, SessionId,
        SessionOpenRequest,
    },
};
use tokio::sync::oneshot;

impl CoreClient {
    fn enqueue_control(&self, cmd: ControlCommand) {
        let tx = {
            let slot = self.conn.lock().unwrap();
            slot.as_ref()
                .filter(|c| !c.is_closed())
                .map(|c| c.control_tx.clone())
        };
        if let Some(tx) = tx {
            let _ = tx.send(cmd);
            return;
        }
        if self.host_id() == LOCAL_HOST_ID
            && let Ok(conn) = self.connection()
        {
            let _ = conn.control_tx.send(cmd);
        }
    }

    pub(crate) fn flush_control(&self) {
        let tx = {
            let slot = self.conn.lock().unwrap();
            slot.as_ref()
                .filter(|c| !c.is_closed())
                .map(|c| c.control_tx.clone())
        };
        let Some(tx) = tx else {
            return;
        };
        let (done_tx, done_rx) = oneshot::channel();
        if tx.send(ControlCommand::Flush(done_tx)).is_ok() {
            let _ = block_on_opt(self.runtime(), CONTROL_RPC_TIMEOUT, done_rx);
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn open_session(
        &self,
        cwd: String,
        foreground: Option<String>,
        background: Option<String>,
        shell: Option<String>,
        identity: Option<String>,
        group_id: Option<String>,
        shell_integration: Option<bool>,
    ) -> Result<SessionInfo, String> {
        let ch = self.channel()?;
        self.flush_control();
        let host_id = self.host_id().to_owned();
        let mut info: SessionInfo =
            block_on_result(self.runtime(), CONTROL_RPC_TIMEOUT, async move {
                session_client(ch)
                    .open(SessionOpenRequest {
                        cwd,
                        foreground,
                        background,
                        shell,
                        identity,
                        group_id,
                        shell_integration,
                    })
                    .await
                    .map(|r| r.into_inner().into())
                    .map_err(|e| e.message().to_owned())
            })?;
        let raw_id = info.id.clone();
        if info.error.is_none() {
            self.live_sessions.lock().unwrap().insert(
                raw_id,
                LiveSessionState {
                    group_id: info.group_id.clone(),
                    state: info.state.clone(),
                },
            );
            sync_watch::emit_host_changed(&host_id);
        }
        info.id = qualify_session_id(&host_id, &info.id);
        if info.error.is_some() {
            self.sync_notifications();
        }
        Ok(info)
    }

    pub(crate) fn list_sessions(&self) -> Vec<SessionInfo> {
        if !self.is_local() && !self.is_connected() {
            return Vec::new();
        }
        let Ok(ch) = self.live_channel() else {
            return Vec::new();
        };
        self.flush_control();
        let host_id = self.host_id().to_owned();
        let raw_list = block_on_opt(self.runtime(), CONTROL_RPC_TIMEOUT, async move {
            session_client(ch)
                .list(Empty {})
                .await
                .map(|r| r.into_inner().sessions)
                .ok()
        })
        .flatten();
        let Some(sessions) = raw_list else {
            return Vec::new();
        };
        {
            let mut map = self.live_sessions.lock().unwrap();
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
        sessions
            .into_iter()
            .map(|s| {
                let mut info: SessionInfo = s.into();
                info.id = qualify_session_id(&host_id, &info.id);
                info
            })
            .collect()
    }

    pub(crate) fn detach_session(&self, id: String) {
        self.remove_handle(&id);
    }

    pub(crate) fn groups_revision(&self) -> u64 {
        self.groups.revision()
    }

    pub(crate) fn cached_groups(&self) -> Vec<DaemonGroupInfo> {
        self.groups.snapshot().1
    }

    pub(crate) fn list_groups(&self) -> Vec<DaemonGroupInfo> {
        if self.host_id() != LOCAL_HOST_ID && !self.is_connected() {
            return Vec::new();
        }
        let Ok(ch) = self.live_channel() else {
            return Vec::new();
        };
        self.flush_control();
        let groups = self.groups.clone();
        let host_id = self.host_id().to_owned();
        block_on_opt(self.runtime(), CONTROL_RPC_TIMEOUT, async move {
            let payload = group_client(ch).list(Empty {}).await.ok()?.into_inner();
            groups.update(&host_id, payload.revision, payload.groups.clone());
            Some(payload.groups.into_iter().map(Into::into).collect())
        })
        .flatten()
        .unwrap_or_default()
    }

    pub(crate) fn upsert_group(&self, id: String, title: String, cwd: String, color: String) {
        self.enqueue_control(ControlCommand::UpsertGroup(GroupInfo {
            id,
            title,
            cwd,
            color,
        }));
    }

    pub(crate) fn remove_group(&self, group_id: String) {
        self.enqueue_control(ControlCommand::RemoveGroup(group_id));
    }

    pub(crate) fn set_session_group(&self, session_id: String, group_id: Option<String>) {
        self.enqueue_control(ControlCommand::SetSessionGroup {
            session_id,
            group_id,
        });
    }

    pub(crate) fn close_session(&self, id: String) {
        if self.live_sessions.lock().unwrap().remove(&id).is_some() {
            sync_watch::emit_host_changed(self.host_id());
        }
        self.remove_handle(&id);
        self.enqueue_control(ControlCommand::CloseSession(id));
    }

    pub(crate) fn acknowledge_session(&self, session_id: String, observed_revision: u64) {
        self.enqueue_control(ControlCommand::AcknowledgeSession {
            session_id,
            observed_revision,
        });
    }

    pub(crate) fn shutdown_sessions(&self) {
        self.live_sessions.lock().unwrap().clear();
        self.clear_handles();
        self.groups.clear();
        let Ok(ch) = self.channel() else {
            return;
        };
        self.flush_control();
        let _ = block_on_opt(self.runtime(), CONTROL_RPC_TIMEOUT, async move {
            session_client(ch).shutdown(Empty {}).await
        });
    }

    pub(crate) fn sessions_settled(&self) -> bool {
        let Ok(ch) = self.channel() else {
            return false;
        };
        self.flush_control();
        block_on_opt(self.runtime(), CONTROL_RPC_TIMEOUT, async move {
            session_client(ch)
                .settled(Empty {})
                .await
                .is_ok_and(|r| r.into_inner().value)
        })
        .unwrap_or(false)
    }

    pub(crate) fn set_clipboard_read(&self, allow_read: bool) {
        self.enqueue_control(ControlCommand::SetClipboardRead(allow_read));
    }

    pub(crate) fn get_scrollback(&self) -> usize {
        let Ok(ch) = self.channel() else {
            return SCROLLBACK_LIMIT;
        };
        self.flush_control();
        block_on_opt(self.runtime(), CONTROL_RPC_TIMEOUT, async move {
            transport::daemon_client(ch)
                .get_scrollback(Empty {})
                .await
                .map(|r| r.into_inner().lines as usize)
                .unwrap_or(SCROLLBACK_LIMIT)
        })
        .unwrap_or(SCROLLBACK_LIMIT)
    }

    pub(crate) fn set_scrollback(&self, lines: u64) {
        self.enqueue_control(ControlCommand::SetScrollback(lines));
    }

    pub(super) fn sync_notifications(&self) {
        let Ok(ch) = self.live_channel() else {
            return;
        };
        let notices = self.notices.clone();
        let host_id = self.host_id().to_owned();
        let _ = block_on_opt(self.runtime(), CONTROL_RPC_TIMEOUT, async move {
            if let Ok(resp) = transport::notification_client(ch).list(Empty {}).await {
                let payload = resp.into_inner();
                notices.update(&host_id, payload.revision, payload.notices);
            }
        });
    }

    pub(crate) fn notifications_list(&self) -> Vec<Notice> {
        if self.is_local() {
            self.ensure_connected();
        }
        self.notices.list.lock().unwrap().clone()
    }

    pub(crate) fn notifications_read_all(&self) {
        let Ok(ch) = self.live_channel() else {
            return;
        };
        let _ = block_on_opt(self.runtime(), CONTROL_RPC_TIMEOUT, async move {
            transport::notification_client(ch).read_all(Empty {}).await
        });
        self.sync_notifications();
    }

    pub(crate) fn notifications_clear(&self) {
        let Ok(ch) = self.live_channel() else {
            return;
        };
        let _ = block_on_opt(self.runtime(), CONTROL_RPC_TIMEOUT, async move {
            transport::notification_client(ch).clear(Empty {}).await
        });
        self.sync_notifications();
    }

    pub(crate) fn notifications_dismiss(&self, id: String) {
        let Ok(ch) = self.live_channel() else {
            return;
        };
        let _ = block_on_opt(self.runtime(), CONTROL_RPC_TIMEOUT, async move {
            transport::notification_client(ch)
                .dismiss(DismissNoticeRequest { id })
                .await
        });
        self.sync_notifications();
    }

    pub(crate) fn notifications_report(&self, level: &str, title: String, body: String) {
        let Ok(ch) = self.channel() else {
            return;
        };
        let level = level.to_owned();
        let _ = block_on_opt(self.runtime(), CONTROL_RPC_TIMEOUT, async move {
            transport::notification_client(ch)
                .report(ReportNoticeRequest { level, title, body })
                .await
        });
        self.sync_notifications();
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn notifications_report_git(
        &self,
        level: String,
        action: String,
        group_id: String,
        repo: String,
        branch: Option<String>,
        title: String,
        body: String,
    ) {
        let Ok(ch) = self.channel() else {
            return;
        };
        let _ = block_on_opt(self.runtime(), CONTROL_RPC_TIMEOUT, async move {
            transport::notification_client(ch)
                .report_git(ReportGitNoticeRequest {
                    level,
                    action,
                    group_id,
                    repo,
                    branch,
                    title,
                    body,
                })
                .await
        });
        self.sync_notifications();
    }

    pub(crate) fn output_search_query(
        &self,
        ids: Vec<String>,
        query: String,
    ) -> Result<OutputResults, String> {
        let ch = self.live_channel()?;
        block_on_result(self.runtime(), SEARCH_RPC_TIMEOUT, async move {
            terminal_search_client(ch)
                .query_output(OutputSearchQueryRequest { ids, query })
                .await
                .map(|r| r.into_inner().into())
                .map_err(|e| e.message().to_owned())
        })
    }

    pub(crate) fn output_search_cancel(&self) {
        let Ok(ch) = self.live_channel() else {
            return;
        };
        let _ = block_on_opt(self.runtime(), SEARCH_RPC_TIMEOUT, async move {
            terminal_search_client(ch).cancel_output(Empty {}).await
        });
    }

    pub(crate) fn output_search_reveal(
        &self,
        session_id: String,
        hit: String,
    ) -> Result<(), String> {
        let ch = self.live_channel()?;
        block_on_result(self.runtime(), SEARCH_RPC_TIMEOUT, async move {
            terminal_search_client(ch)
                .reveal_output(OutputSearchRevealRequest { session_id, hit })
                .await
                .map(|_| ())
                .map_err(|e| e.message().to_owned())
        })
    }

    #[cfg(debug_assertions)]
    pub(crate) fn debug_columns(&self, session_id: String) -> Result<u32, String> {
        let ch = self.channel()?;
        block_on_result(self.runtime(), SELECTION_RPC_TIMEOUT, async move {
            debug_session_client(ch)
                .columns(SessionId { session_id })
                .await
                .map(|r| r.into_inner().value)
                .map_err(|e| e.message().to_owned())
        })
    }

    #[cfg(debug_assertions)]
    pub(crate) fn debug_output(&self, session_id: String) -> Result<String, String> {
        let ch = self.channel()?;
        block_on_result(self.runtime(), SELECTION_RPC_TIMEOUT, async move {
            debug_session_client(ch)
                .output(SessionId { session_id })
                .await
                .map(|r| r.into_inner().value)
                .map_err(|e| e.message().to_owned())
        })
    }

    #[cfg(debug_assertions)]
    pub(crate) fn selection_text(&self, session_id: String) -> Result<Option<String>, String> {
        let ch = self.channel()?;
        block_on_result(self.runtime(), SELECTION_RPC_TIMEOUT, async move {
            session_client(ch)
                .get_selection_text(SessionId { session_id })
                .await
                .map(|r| r.into_inner().value)
                .map_err(|e| e.message().to_owned())
        })
    }
}
