use super::*;

pub(super) enum Entry {
    Session(Arc<Session>),
    Failed(Box<SessionInfo>),
}

pub(crate) struct SessionManager {
    entries: BTreeMap<String, Entry>,
    closing: Vec<Weak<Session>>,
    scrollback: usize,
}

impl Default for SessionManager {
    fn default() -> Self {
        Self {
            entries: BTreeMap::new(),
            closing: Vec::new(),
            scrollback: crate::terminal::SCROLLBACK_LIMIT,
        }
    }
}

pub(super) fn next_session_id() -> String {
    static SEQUENCE: AtomicU64 = AtomicU64::new(1);
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!(
        "session-{time:x}-{:x}",
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    )
}

pub(super) fn start_entry(
    id: String,
    cwd: String,
    command: CommandBuilder,
    colors: (Option<&str>, Option<&str>),
    scrollback: usize,
    identity: Option<&str>,
) -> (Entry, SessionInfo) {
    let entry = match resolve_cwd(&cwd)
        .and_then(|cwd| Session::start(id.clone(), cwd, command, colors, scrollback, identity))
    {
        Ok(session) => Entry::Session(session),
        Err(error) => {
            let mut info = SessionInfo::new(id, cwd, "error", None);
            info.error = Some(error);
            Entry::Failed(Box::new(info))
        }
    };
    let info = match &entry {
        Entry::Session(session) => session.info(),
        Entry::Failed(info) => info.as_ref().clone().resolved(),
    };
    (entry, info)
}

impl SessionManager {
    #[cfg(test)]
    pub(super) fn open(&mut self, cwd: String, command: CommandBuilder) -> SessionInfo {
        self.open_with_colors(cwd, command, (None, None), None)
    }

    #[cfg(test)]
    pub(super) fn open_with_colors(
        &mut self,
        cwd: String,
        command: CommandBuilder,
        colors: (Option<&str>, Option<&str>),
        identity: Option<&str>,
    ) -> SessionInfo {
        let id = next_session_id();
        let (entry, info) =
            start_entry(id.clone(), cwd, command, colors, self.scrollback, identity);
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
        self.entries.insert(id, entry);
        info
    }

    pub(super) fn insert_entry(&mut self, id: String, entry: Entry) {
        self.entries.insert(id, entry);
    }

    pub(crate) fn get(&self, id: &str) -> Result<Arc<Session>, String> {
        match self.entries.get(id) {
            Some(Entry::Session(session)) => Ok(session.clone()),
            Some(Entry::Failed(info)) => Err(info.error.clone().unwrap_or_default()),
            None => Err("This terminal session is closed or missing".into()),
        }
    }

    pub(crate) fn scrollback(&self) -> usize {
        self.scrollback
    }

    pub(super) fn set_scrollback_limit(&mut self, lines: usize) -> (usize, Vec<Arc<Session>>) {
        let lines = crate::terminal::clamp_scrollback(lines);
        self.scrollback = lines;
        let sessions = self
            .entries
            .values()
            .filter_map(|entry| match entry {
                Entry::Session(session) => Some(session.clone()),
                Entry::Failed(_) => None,
            })
            .collect();
        (lines, sessions)
    }

    #[cfg(test)]
    pub(crate) fn set_scrollback(&mut self, lines: usize) {
        let (lines, sessions) = self.set_scrollback_limit(lines);
        for session in sessions {
            session.set_scrollback(lines);
        }
    }

    pub(super) fn snapshot_entries(&self) -> Vec<EntrySnapshot> {
        self.entries
            .values()
            .map(|entry| match entry {
                Entry::Session(session) => EntrySnapshot::Session(session.clone()),
                Entry::Failed(info) => {
                    EntrySnapshot::Failed(Box::new(info.as_ref().clone().resolved()))
                }
            })
            .collect()
    }

    #[cfg(test)]
    pub(super) fn list(&self) -> Vec<SessionInfo> {
        self.snapshot_entries()
            .into_iter()
            .map(EntrySnapshot::into_info)
            .collect()
    }

    pub(super) fn take_for_close(&mut self, id: &str) -> Option<Arc<Session>> {
        let removed = match self.entries.remove(id) {
            Some(Entry::Session(session)) => {
                self.closing.push(Arc::downgrade(&session));
                Some(session)
            }
            _ => None,
        };
        self.settled();
        removed
    }

    #[cfg(test)]
    pub(super) fn close(&mut self, id: &str) {
        if let Some(session) = self.take_for_close(id) {
            session.close();
        }
    }

    pub(super) fn take_all_for_shutdown(&mut self) -> Vec<Arc<Session>> {
        let mut sessions = Vec::new();
        for (_, entry) in std::mem::take(&mut self.entries) {
            if let Entry::Session(session) = entry {
                self.closing.push(Arc::downgrade(&session));
                sessions.push(session);
            }
        }
        sessions
    }

    pub(super) fn shutdown(&mut self) {
        for session in self.take_all_for_shutdown() {
            session.close();
        }
    }

    pub(super) fn settled(&mut self) -> bool {
        self.closing.retain(|session| {
            session.upgrade().is_some_and(|session| {
                !session
                    .workers
                    .lock()
                    .unwrap()
                    .iter()
                    .all(thread::JoinHandle::is_finished)
            })
        });
        self.closing.is_empty()
    }
}

pub(super) enum EntrySnapshot {
    Session(Arc<Session>),
    Failed(Box<SessionInfo>),
}

impl EntrySnapshot {
    pub(super) fn into_info(self) -> SessionInfo {
        match self {
            Self::Session(session) => session.info(),
            Self::Failed(info) => *info,
        }
    }
}

impl Drop for SessionManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub(crate) fn manager() -> &'static Mutex<SessionManager> {
    static MANAGER: OnceLock<Mutex<SessionManager>> = OnceLock::new();
    MANAGER.get_or_init(Mutex::default)
}

fn resolve_cwd(cwd: &str) -> Result<String, String> {
    let path = crate::paths::expand_home(cwd);
    let path = path
        .canonicalize()
        .map_err(|e| format!("Cannot open directory {}: {e}", path.display()))?;
    if !path.is_dir() {
        return Err(format!("Not a directory: {}", path.display()));
    }
    Ok(path.to_string_lossy().into_owned())
}

pub(crate) fn home_directory() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/"))
}

pub(super) fn default_shell() -> PathBuf {
    if let Some(shell) = std::env::var_os("SHELL") {
        let path = PathBuf::from(shell);
        if path.is_absolute() && path.is_file() {
            return path;
        }
    }
    #[cfg(unix)]
    unsafe {
        let mut passwd = std::mem::zeroed::<libc::passwd>();
        let mut result = std::ptr::null_mut();
        let mut buffer = vec![0; 16384];
        if libc::getpwuid_r(
            libc::getuid(),
            &mut passwd,
            buffer.as_mut_ptr(),
            buffer.len(),
            &mut result,
        ) == 0
            && !result.is_null()
            && !passwd.pw_shell.is_null()
        {
            let shell = std::ffi::CStr::from_ptr(passwd.pw_shell).to_string_lossy();
            if Path::new(shell.as_ref()).is_file() {
                return PathBuf::from(shell.as_ref());
            }
        }
    }
    PathBuf::from(if cfg!(windows) { "cmd.exe" } else { "/bin/sh" })
}
