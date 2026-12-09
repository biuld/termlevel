//! Session retry and running-work inspection RPC helpers for `CoreClient`.

use super::{
    CoreClient, LiveSessionState, qualify_session_id, session_client,
    timeout::{CONTROL_RPC_TIMEOUT, INTERACTIVE_RPC_TIMEOUT, block_on_opt, block_on_result},
    watch::daemon as sync_watch,
};
use crate::sessions::{SessionInfo, SessionRunningWorkInfo};
use termlevel_protocol::pb::{CheckRunningWorkRequest, SessionRetryRequest};

impl CoreClient {
    /// Retries starting a failed or exited session in place under the exact same
    /// daemon session ID without creating a replacement session.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn retry_session(
        &self,
        raw_id: String,
        cwd: Option<String>,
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
        let req_id = raw_id.clone();
        let mut info: SessionInfo = block_on_result(
            self.runtime(),
            CONTROL_RPC_TIMEOUT,
            async move {
                session_client(ch)
                    .retry(SessionRetryRequest {
                        session_id: req_id,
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
                    .map_err(|e| {
                        if e.code() == tonic::Code::Unimplemented {
                            "Remote termleveld does not support in-place retry yet. Upgrade termleveld on this host.".into()
                        } else {
                            e.message().to_owned()
                        }
                    })
            },
        )?;
        let returned_raw = info.id.clone();
        if info.error.is_none() {
            self.live_sessions.lock().unwrap().insert(
                returned_raw.clone(),
                LiveSessionState {
                    group_id: info.group_id.clone(),
                    state: info.state.clone(),
                },
            );
            sync_watch::emit_host_changed(&host_id);
        }
        info.id = qualify_session_id(&host_id, &returned_raw);
        if let Some(handle) = self.handles.lock().unwrap().get(&returned_raw).cloned() {
            handle.apply_retried_info(info.clone());
        }
        if info.error.is_some() {
            self.sync_notifications();
        }
        Ok(info)
    }

    /// Inspects active foreground or background processes for `raw_ids` (or all
    /// live sessions on this daemon when `raw_ids` is empty). Returns empty on
    /// disconnected hosts or older daemons without `CheckRunningWork`.
    pub(crate) fn check_running_work(&self, raw_ids: Vec<String>) -> Vec<SessionRunningWorkInfo> {
        if !self.is_local() && !self.is_connected() {
            return Vec::new();
        }
        let Ok(ch) = self.live_channel() else {
            return Vec::new();
        };
        let host_id = self.host_id().to_owned();
        let reply = block_on_opt(self.runtime(), INTERACTIVE_RPC_TIMEOUT, async move {
            session_client(ch)
                .check_running_work(CheckRunningWorkRequest {
                    session_ids: raw_ids,
                })
                .await
                .map(|r| r.into_inner().sessions)
                .ok()
        })
        .flatten();
        let Some(items) = reply else {
            return Vec::new();
        };
        items
            .into_iter()
            .map(|item| SessionRunningWorkInfo {
                session_id: qualify_session_id(&host_id, &item.session_id),
                has_foreground: item.has_foreground,
                has_background: item.has_background,
                foreground_commands: item.foreground_commands,
                background_commands: item.background_commands,
                status_label: item.status_label,
            })
            .collect()
    }
}
