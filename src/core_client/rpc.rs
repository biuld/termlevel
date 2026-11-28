//! Unary gRPC operations for sessions, notifications, output search, and debug probes.

use super::{CoreClient, qualify_session_id, session_client, transport};
use crate::{notifications::Notice, search::output::OutputResults, sessions::SessionInfo};
use std::sync::atomic::Ordering;
use termlevel_protocol::{
    SCROLLBACK_LIMIT,
    pb::{
        AcknowledgeRequest, ClipboardPolicy, DismissNoticeRequest, Empty, OutputSearchQueryRequest,
        OutputSearchRevealRequest, ReportGitNoticeRequest, ReportNoticeRequest, ScrollbackValue,
        SessionId, SessionOpenRequest,
    },
};

impl CoreClient {
    pub(crate) fn open_session(
        &self,
        cwd: String,
        foreground: Option<String>,
        background: Option<String>,
        shell: Option<String>,
        identity: Option<String>,
    ) -> Result<SessionInfo, String> {
        let ch = self.channel()?;
        let host_id = self.host_id().to_owned();
        let mut info: SessionInfo = self.runtime().block_on(async move {
            session_client(ch)
                .open(SessionOpenRequest {
                    cwd,
                    foreground,
                    background,
                    shell,
                    identity,
                })
                .await
                .map(|r| r.into_inner().into())
                .map_err(|e| e.message().to_owned())
        })?;
        let raw_id = info.id.clone();
        if info.error.is_none() {
            self.live_sessions.lock().unwrap().insert(raw_id);
        }
        info.id = qualify_session_id(&host_id, &info.id);
        if info.error.is_some() {
            self.sync_notifications();
        }
        Ok(info)
    }

    pub(crate) fn list_sessions(&self) -> Vec<SessionInfo> {
        let Ok(ch) = self.channel() else {
            return Vec::new();
        };
        let host_id = self.host_id().to_owned();
        let raw_list = self.runtime().block_on(async move {
            session_client(ch)
                .list(Empty {})
                .await
                .map(|r| r.into_inner().sessions)
                .ok()
        });
        let Some(sessions) = raw_list else {
            return Vec::new();
        };
        {
            let mut set = self.live_sessions.lock().unwrap();
            set.clear();
            for s in &sessions {
                set.insert(s.id.clone());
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

    pub(crate) fn close_session(&self, id: String) {
        self.live_sessions.lock().unwrap().remove(&id);
        self.remove_handle(&id);
        let Ok(ch) = self.channel() else {
            return;
        };
        let _ = self
            .runtime()
            .block_on(async move { session_client(ch).close(SessionId { session_id: id }).await });
    }

    pub(crate) fn acknowledge_session(&self, id: String, observed_revision: u64) {
        let Ok(ch) = self.channel() else {
            return;
        };
        let _ = self.runtime().block_on(async move {
            session_client(ch)
                .acknowledge(AcknowledgeRequest {
                    session_id: id,
                    observed_revision,
                })
                .await
        });
    }

    pub(crate) fn shutdown_sessions(&self) {
        self.live_sessions.lock().unwrap().clear();
        self.clear_handles();
        let Ok(ch) = self.channel() else {
            return;
        };
        let _ = self
            .runtime()
            .block_on(async move { session_client(ch).shutdown(Empty {}).await });
    }

    pub(crate) fn sessions_settled(&self) -> bool {
        let Ok(ch) = self.channel() else {
            return false;
        };
        self.runtime().block_on(async move {
            session_client(ch)
                .settled(Empty {})
                .await
                .is_ok_and(|r| r.into_inner().value)
        })
    }

    pub(crate) fn set_clipboard_read(&self, allow_read: bool) {
        let Ok(ch) = self.channel() else {
            return;
        };
        let _ = self.runtime().block_on(async move {
            transport::daemon_client(ch)
                .set_clipboard_read(ClipboardPolicy { allow_read })
                .await
        });
    }

    pub(crate) fn get_scrollback(&self) -> usize {
        let Ok(ch) = self.channel() else {
            return SCROLLBACK_LIMIT;
        };
        self.runtime().block_on(async move {
            transport::daemon_client(ch)
                .get_scrollback(Empty {})
                .await
                .map(|r| r.into_inner().lines as usize)
                .unwrap_or(SCROLLBACK_LIMIT)
        })
    }

    pub(crate) fn set_scrollback(&self, lines: u64) {
        let Ok(ch) = self.channel() else {
            return;
        };
        let _ = self.runtime().block_on(async move {
            transport::daemon_client(ch)
                .set_scrollback(ScrollbackValue { lines })
                .await
        });
    }

    fn sync_notifications(&self) {
        let Ok(ch) = self.channel() else {
            return;
        };
        let notices = self.notices.clone();
        self.runtime().block_on(async move {
            if let Ok(resp) = transport::notification_client(ch).list(Empty {}).await {
                let payload = resp.into_inner();
                notices.update(payload.revision, payload.notices);
            }
        });
    }

    pub(crate) fn notifications_revision(&self) -> u64 {
        self.ensure_connected();
        self.notices.revision.load(Ordering::Acquire)
    }

    pub(crate) fn notifications_list(&self) -> Vec<Notice> {
        self.ensure_connected();
        self.notices.list.lock().unwrap().clone()
    }

    pub(crate) fn notifications_read_all(&self) {
        let Ok(ch) = self.channel() else {
            return;
        };
        let _ = self
            .runtime()
            .block_on(async move { transport::notification_client(ch).read_all(Empty {}).await });
        self.sync_notifications();
    }

    pub(crate) fn notifications_clear(&self) {
        let Ok(ch) = self.channel() else {
            return;
        };
        let _ = self
            .runtime()
            .block_on(async move { transport::notification_client(ch).clear(Empty {}).await });
        self.sync_notifications();
    }

    pub(crate) fn notifications_dismiss(&self, id: String) {
        let Ok(ch) = self.channel() else {
            return;
        };
        let _ = self.runtime().block_on(async move {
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
        let _ = self.runtime().block_on(async move {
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
        let _ = self.runtime().block_on(async move {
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
        let ch = self.channel()?;
        self.runtime().block_on(async move {
            session_client(ch)
                .output_search_query(OutputSearchQueryRequest { ids, query })
                .await
                .map(|r| r.into_inner().into())
                .map_err(|e| e.message().to_owned())
        })
    }

    pub(crate) fn output_search_cancel(&self) {
        let Ok(ch) = self.channel() else {
            return;
        };
        let _ = self
            .runtime()
            .block_on(async move { session_client(ch).output_search_cancel(Empty {}).await });
    }

    pub(crate) fn output_search_reveal(
        &self,
        session_id: String,
        hit: String,
    ) -> Result<(), String> {
        let ch = self.channel()?;
        self.runtime().block_on(async move {
            session_client(ch)
                .output_search_reveal(OutputSearchRevealRequest { session_id, hit })
                .await
                .map(|_| ())
                .map_err(|e| e.message().to_owned())
        })
    }

    #[cfg(debug_assertions)]
    pub(crate) fn debug_columns(&self, session_id: String) -> Result<u32, String> {
        let ch = self.channel()?;
        self.runtime().block_on(async move {
            session_client(ch)
                .debug_columns(SessionId { session_id })
                .await
                .map(|r| r.into_inner().value)
                .map_err(|e| e.message().to_owned())
        })
    }

    #[cfg(debug_assertions)]
    pub(crate) fn debug_output(&self, session_id: String) -> Result<String, String> {
        let ch = self.channel()?;
        self.runtime().block_on(async move {
            session_client(ch)
                .debug_output(SessionId { session_id })
                .await
                .map(|r| r.into_inner().value)
                .map_err(|e| e.message().to_owned())
        })
    }

    #[cfg(debug_assertions)]
    pub(crate) fn selection_text(&self, session_id: String) -> Result<Option<String>, String> {
        let ch = self.channel()?;
        self.runtime().block_on(async move {
            session_client(ch)
                .get_selection_text(SessionId { session_id })
                .await
                .map(|r| r.into_inner().value)
                .map_err(|e| e.message().to_owned())
        })
    }
}
