use super::*;

/// Explicit process operations. Unmounting a view calls none of these.
#[module]
pub struct Sessions;

#[module]
impl Sessions {
    /// Opens a real PTY using the user's login shell in an existing directory.
    pub fn open(
        cwd: String,
        foreground: Option<String>,
        background: Option<String>,
        shell: Option<String>,
        identity: Option<String>,
    ) -> SessionInfo {
        let mut command =
            CommandBuilder::new(shell.map(PathBuf::from).unwrap_or_else(default_shell));
        #[cfg(unix)]
        {
            command.arg("-l");
            command.arg("-i");
        }
        // Perform directory canonicalization, PTY creation, and child spawn
        // outside the global manager lock so other sessions never stall.
        let scrollback = manager().lock().unwrap().scrollback();
        let id = manager::next_session_id();
        let (entry, info) = manager::start_entry(
            id.clone(),
            cwd,
            command,
            (foreground.as_deref(), background.as_deref()),
            scrollback,
            identity.as_deref(),
        );
        manager().lock().unwrap().insert_entry(id.clone(), entry);
        if let Some(error) = &info.error {
            crate::notifications::record(
                "app",
                "error",
                Some(&id),
                "Terminal could not start",
                error,
                &info.title,
            );
        }
        info
    }

    /// Existing sessions for rebinding after UI hot reload, including failures.
    pub fn list() -> Vec<SessionInfo> {
        let entries = manager().lock().unwrap().snapshot_entries();
        entries
            .into_iter()
            .map(manager::EntrySnapshot::into_info)
            .collect()
    }

    /// Terminates a session and removes its identity. Safe to call twice.
    pub fn close(id: String) {
        let session = manager().lock().unwrap().take_for_close(&id);
        if let Some(session) = session {
            session.close();
        }
    }

    /// Marks done, blocked and error program status as seen by the user.
    pub fn acknowledge(id: String, observed_revision: u64) {
        let session = manager().lock().unwrap().get(&id).ok();
        if let Some(session) = session {
            session.acknowledge(observed_revision);
        }
    }

    /// Terminates all sessions on explicit window/application close.
    pub fn shutdown() {
        let sessions = manager().lock().unwrap().take_all_for_shutdown();
        for session in sessions {
            session.close();
        }
    }

    /// Whether explicitly closed sessions have reaped their child and stopped I/O.
    pub fn settled() -> bool {
        manager().lock().unwrap().settled()
    }

    /// Allows terminal programs to read the system clipboard via OSC52.
    pub fn set_clipboard_read(allow: bool) {
        crate::clipboard::allow_read(allow);
    }

    /// Lines kept above the screen. Applies to open sessions and the next one opened.
    pub fn set_scrollback(lines: u32) {
        let (lines, sessions) = manager()
            .lock()
            .unwrap()
            .set_scrollback_limit(lines as usize);
        for session in sessions {
            session.set_scrollback(lines);
        }
    }
}
