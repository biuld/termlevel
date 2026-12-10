use super::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LaunchConfig {
    pub cwd: String,
    pub shell: Option<String>,
    pub args: Vec<String>,
    pub login_shell: bool,
    pub env: Vec<(String, String)>,
    pub foreground: Option<String>,
    pub background: Option<String>,
    pub identity: Option<String>,
    pub group_id: Option<String>,
    pub shell_integration: bool,
}

impl Default for LaunchConfig {
    fn default() -> Self {
        Self {
            cwd: String::new(),
            shell: None,
            args: Vec::new(),
            login_shell: true,
            env: Vec::new(),
            foreground: None,
            background: None,
            identity: None,
            group_id: None,
            shell_integration: true,
        }
    }
}

pub struct FailedEntry {
    pub info: SessionInfo,
    pub launch: LaunchConfig,
}

pub enum Entry {
    Session(Arc<Session>),
    Failed(Box<FailedEntry>),
}

pub struct SessionManager {
    entries: BTreeMap<String, Entry>,
    groups: BTreeMap<String, GroupInfo>,
    group_order: Vec<String>,
    group_revision: u64,
    group_notify: Arc<Notify>,
    closing: Vec<Weak<Session>>,
    scrollback: usize,
    notifications: Arc<NotificationStore>,
    clipboard: Arc<ClipboardRouter>,
    events_tx: broadcast::Sender<SessionEvent>,
}

impl SessionManager {
    pub fn new(
        notifications: Arc<NotificationStore>,
        clipboard: Arc<ClipboardRouter>,
        events_tx: broadcast::Sender<SessionEvent>,
    ) -> Self {
        Self {
            entries: BTreeMap::new(),
            groups: BTreeMap::new(),
            group_order: Vec::new(),
            group_revision: 0,
            group_notify: Arc::new(Notify::new()),
            closing: Vec::new(),
            scrollback: termlevel_protocol::SCROLLBACK_LIMIT,
            notifications,
            clipboard,
            events_tx,
        }
    }

    pub fn group_notifier(&self) -> Arc<Notify> {
        self.group_notify.clone()
    }

    pub fn groups_snapshot(&self) -> (u64, Vec<GroupInfo>) {
        (
            self.group_revision,
            self.group_order
                .iter()
                .filter_map(|id| self.groups.get(id).cloned())
                .collect(),
        )
    }

    pub fn upsert_group(&mut self, mut group: GroupInfo) -> Result<GroupInfo, String> {
        group.id = group.id.trim().to_owned();
        if group.id.is_empty() {
            return Err("Group id must not be empty.".into());
        }
        group.title = group.title.trim().to_owned();
        if group.title.is_empty() {
            group.title = group.id.clone();
        }
        group.cwd = group.cwd.trim().to_owned();
        if group.cwd.is_empty() {
            group.cwd = "~".into();
        }
        group.color = group.color.trim().to_owned();
        if group.color.is_empty() {
            group.color = "purple".into();
        }
        let unchanged = self.groups.get(&group.id) == Some(&group);
        if !self.groups.contains_key(&group.id) {
            self.group_order.push(group.id.clone());
        }
        self.groups.insert(group.id.clone(), group.clone());
        if !unchanged {
            self.group_revision += 1;
            self.group_notify.notify_waiters();
        }
        Ok(group)
    }

    pub fn remove_group(&mut self, id: &str) -> Vec<Arc<Session>> {
        let key = id.trim();
        let removed = self.groups.remove(key).is_some();
        self.group_order.retain(|item| item != key);
        if removed {
            self.group_revision += 1;
            self.group_notify.notify_waiters();
        }
        let mut affected = Vec::new();
        for entry in self.entries.values_mut() {
            match entry {
                Entry::Session(session) => {
                    if session.info.lock().unwrap().group_id.as_deref() == Some(key) {
                        affected.push(session.clone());
                    }
                }
                Entry::Failed(failed) => {
                    if failed.info.group_id.as_deref() == Some(key) {
                        failed.info.group_id = None;
                        failed.launch.group_id = None;
                    }
                }
            }
        }
        affected
    }

    pub fn set_entry_group(
        &mut self,
        session_id: &str,
        group_id: Option<String>,
    ) -> Option<Arc<Session>> {
        let normalized = group_id
            .map(|id| id.trim().to_owned())
            .filter(|id| !id.is_empty());
        match self.entries.get_mut(session_id) {
            Some(Entry::Session(session)) => Some(session.clone()),
            Some(Entry::Failed(failed)) => {
                failed.info.group_id = normalized.clone();
                failed.launch.group_id = normalized;
                None
            }
            None => None,
        }
    }

    pub fn events_tx(&self) -> broadcast::Sender<SessionEvent> {
        self.events_tx.clone()
    }

    pub fn notifications(&self) -> Arc<NotificationStore> {
        self.notifications.clone()
    }

    pub fn clipboard(&self) -> Arc<ClipboardRouter> {
        self.clipboard.clone()
    }

    pub fn open_command(
        &mut self,
        cwd: String,
        command: CommandBuilder,
        colors: (Option<&str>, Option<&str>),
        identity: Option<&str>,
    ) -> SessionInfo {
        let id = next_session_id();
        let (entry, info) = start_entry(
            id.clone(),
            cwd,
            command,
            &[],
            None,
            colors,
            self.scrollback,
            identity,
            self.notifications.clone(),
            self.clipboard.clone(),
            self.events_tx.clone(),
        );
        if let Some(error) = &info.error {
            self.notifications.record(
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

    pub fn insert_entry(&mut self, id: String, entry: Entry) {
        self.entries.insert(id, entry);
    }

    pub fn get(&self, id: &str) -> Result<Arc<Session>, String> {
        match self.entries.get(id) {
            Some(Entry::Session(session)) => Ok(session.clone()),
            Some(Entry::Failed(failed)) => Err(failed.info.error.clone().unwrap_or_default()),
            None => Err("This terminal session is closed or missing".into()),
        }
    }

    /// Validates an explicit in-place retry request for `id`, returning the
    /// prior launch configuration (if known) and any dead session to shut down.
    /// Running sessions are rejected so retry never disrupts a live shell.
    pub fn prepare_retry(
        &self,
        id: &str,
    ) -> Result<(Option<LaunchConfig>, Option<Arc<Session>>), String> {
        let key = id.trim();
        if key.is_empty() {
            return Err("Session id must not be empty.".into());
        }
        match self.entries.get(key) {
            Some(Entry::Failed(failed)) => Ok((Some(failed.launch.clone()), None)),
            Some(Entry::Session(session)) => {
                let info = session.info();
                if info.state == "running" {
                    return Err("This terminal session is already running.".into());
                }
                let mut launch = session.launch_config();
                if launch.group_id.is_none() {
                    launch.group_id = info.group_id;
                }
                Ok((Some(launch), Some(session.clone())))
            }
            None => Ok((None, None)),
        }
    }

    pub fn sessions_for_work_check(&self, ids: &[String]) -> Vec<Arc<Session>> {
        if ids.is_empty() {
            return self
                .entries
                .values()
                .filter_map(|entry| match entry {
                    Entry::Session(session) => Some(session.clone()),
                    Entry::Failed(_) => None,
                })
                .collect();
        }
        ids.iter()
            .filter_map(|id| match self.entries.get(id) {
                Some(Entry::Session(session)) => Some(session.clone()),
                _ => None,
            })
            .collect()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn scrollback(&self) -> usize {
        self.scrollback
    }

    pub fn set_scrollback_limit(&mut self, lines: usize) -> (usize, Vec<Arc<Session>>) {
        let lines = termlevel_protocol::clamp_scrollback(lines);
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

    pub fn snapshot_entries(&self) -> Vec<EntrySnapshot> {
        self.entries
            .values()
            .map(|entry| match entry {
                Entry::Session(session) => EntrySnapshot::Session(session.clone()),
                Entry::Failed(failed) => {
                    EntrySnapshot::Failed(Box::new(status::resolved(failed.info.clone())))
                }
            })
            .collect()
    }

    pub fn take_for_close(&mut self, id: &str) -> Option<Arc<Session>> {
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

    pub fn take_all_for_shutdown(&mut self) -> Vec<Arc<Session>> {
        if !self.groups.is_empty() {
            self.groups.clear();
            self.group_order.clear();
            self.group_revision += 1;
            self.group_notify.notify_waiters();
        }
        let mut sessions = Vec::new();
        for (_, entry) in std::mem::take(&mut self.entries) {
            if let Entry::Session(session) = entry {
                self.closing.push(Arc::downgrade(&session));
                sessions.push(session);
            }
        }
        sessions
    }

    pub fn shutdown(&mut self) {
        for session in self.take_all_for_shutdown() {
            session.close();
        }
    }

    pub fn settled(&mut self) -> bool {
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

pub enum EntrySnapshot {
    Session(Arc<Session>),
    Failed(Box<SessionInfo>),
}

impl EntrySnapshot {
    pub fn into_info(self) -> SessionInfo {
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

pub fn next_session_id() -> String {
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

#[allow(clippy::too_many_arguments)]
pub(crate) fn start_entry(
    id: String,
    cwd: String,
    command: CommandBuilder,
    user_env: &[(String, String)],
    integration_env: Option<&shell_integration::IntegrationEnvPlan>,
    colors: (Option<&str>, Option<&str>),
    scrollback: usize,
    identity: Option<&str>,
    notifications: Arc<NotificationStore>,
    clipboard: Arc<ClipboardRouter>,
    events_tx: broadcast::Sender<SessionEvent>,
) -> (Entry, SessionInfo) {
    let entry = match resolve_cwd(&cwd).and_then(|cwd| {
        Session::start_with_env(
            id.clone(),
            cwd,
            command,
            user_env,
            integration_env,
            colors,
            scrollback,
            identity,
            notifications,
            clipboard,
            events_tx,
        )
    }) {
        Ok(session) => Entry::Session(session),
        Err(error) => {
            let mut info = status::new_session_info(id, cwd.clone(), "error", None);
            info.error = Some(error);
            let launch = LaunchConfig {
                cwd,
                foreground: colors.0.map(str::to_owned),
                background: colors.1.map(str::to_owned),
                identity: identity.map(str::to_owned),
                ..LaunchConfig::default()
            };
            Entry::Failed(Box::new(FailedEntry { info, launch }))
        }
    };
    let info = match &entry {
        Entry::Session(session) => session.info(),
        Entry::Failed(failed) => status::resolved(failed.info.clone()),
    };
    (entry, info)
}

pub fn expand_home(path: &str) -> PathBuf {
    if path == "~" {
        return home_directory();
    }
    if let Some(rest) = path.strip_prefix("~/") {
        return home_directory().join(rest);
    }
    PathBuf::from(path)
}

fn resolve_cwd(cwd: &str) -> Result<String, String> {
    let path = expand_home(cwd);
    let path = path
        .canonicalize()
        .map_err(|e| format!("Cannot open directory {}: {e}", path.display()))?;
    if !path.is_dir() {
        return Err(format!("Not a directory: {}", path.display()));
    }
    Ok(path.to_string_lossy().into_owned())
}

pub fn home_directory() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/"))
}

pub fn default_shell() -> PathBuf {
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
