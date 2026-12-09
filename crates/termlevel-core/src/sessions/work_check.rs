//! On-demand inspection of active foreground and background work in a live PTY session.

use super::*;
use termlevel_protocol::pb::SessionRunningWork;

impl Session {
    /// Inspects whether this session currently has foreground or background work
    /// running (via POSIX PTY session/process-group inspection plus OSC status).
    /// Returns `None` when the shell is idle, exited, errored, or closed.
    pub fn inspect_running_work(&self) -> Option<SessionRunningWork> {
        if self.is_closed() {
            return None;
        }
        let (session_id, pid, state, shell_phase, osc_label, osc_active) = {
            let info = status::resolved(self.info.lock().unwrap().clone());
            let status_info = info.status.as_ref();
            let status_state = status_info.map(|s| s.state.as_str()).unwrap_or("");
            let osc_active =
                matches!(status_state, "working" | "blocked") || info.shell_phase == "running";
            let osc_label = if osc_active {
                status_info
                    .and_then(|s| {
                        s.detail
                            .clone()
                            .or_else(|| (!s.label.is_empty()).then(|| s.label.clone()))
                    })
                    .or_else(|| info.last_command.clone())
            } else {
                None
            };
            (
                info.id,
                info.pid,
                info.state,
                info.shell_phase,
                osc_label,
                osc_active,
            )
        };
        if state != "running" {
            return None;
        }
        let (still_running, foreground_group) = {
            let mut control = self.control.lock().unwrap();
            let still_running = matches!(control.child.try_wait(), Ok(None));
            let fg = if still_running {
                control.foreground_group()
            } else {
                None
            };
            (still_running, fg)
        };
        if !still_running {
            return None;
        }

        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let work = pid
            .map(|p| job_control::inspect_session_work(p as libc::pid_t, foreground_group))
            .unwrap_or_default();
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let work = {
            let _ = (pid, foreground_group);
            Default::default()
        };

        let has_foreground = work.has_foreground || osc_active || shell_phase == "running";
        let has_background = work.has_background;
        if !has_foreground && !has_background {
            return None;
        }
        Some(SessionRunningWork {
            session_id,
            has_foreground,
            has_background,
            foreground_commands: work.foreground_commands,
            background_commands: work.background_commands,
            status_label: osc_label,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use portable_pty::CommandBuilder;
    use tokio::sync::broadcast;

    fn wait_until(timeout: Duration, mut pred: impl FnMut() -> bool) -> bool {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if pred() {
                return true;
            }
            thread::sleep(Duration::from_millis(25));
        }
        pred()
    }

    #[test]
    fn detects_idle_shell_vs_background_and_foreground_work() {
        let (tx, _rx) = broadcast::channel(32);
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.arg("-i");
        let session = Session::start(
            "test-work-check".into(),
            "/tmp".into(),
            cmd,
            (None, None),
            100,
            None,
            Arc::new(NotificationStore::default()),
            Arc::new(ClipboardRouter::default()),
            tx,
        )
        .expect("start shell session");

        // Wait briefly for the interactive shell to settle at its prompt.
        assert!(
            wait_until(Duration::from_secs(3), || {
                session.inspect_running_work().is_none()
            }),
            "idle shell should not report running work"
        );

        // Start a background child process inside the session.
        session.input(b"sleep 30 &\n");
        assert!(
            wait_until(Duration::from_secs(3), || {
                session.inspect_running_work().is_some_and(|w| {
                    w.has_background && w.background_commands.iter().any(|c| c.contains("sleep"))
                })
            }),
            "expected background sleep to be detected: {:?}",
            session.inspect_running_work()
        );

        // Clean up background job and start a foreground job.
        session.input(b"kill %1 2>/dev/null; wait 2>/dev/null; sleep 30\n");
        assert!(
            wait_until(Duration::from_secs(3), || {
                session.inspect_running_work().is_some_and(|w| {
                    w.has_foreground && w.foreground_commands.iter().any(|c| c.contains("sleep"))
                })
            }),
            "expected foreground sleep to be detected: {:?}",
            session.inspect_running_work()
        );

        session.close();
        assert!(session.inspect_running_work().is_none());
    }
}
