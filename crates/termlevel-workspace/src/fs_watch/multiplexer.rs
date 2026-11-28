//! Process-wide shared OS watcher multiplexer.
//!
//! All `PathWatcher` instances (directory trees, open files, and Git discovery)
//! share a single `notify::RecommendedWatcher` handle with reference-counted
//! path watches, reducing `inotify` / `kqueue` file-descriptor usage and
//! automatically releasing the OS watcher when idle.
//!
//! Lock ordering is strictly `OS_WATCHER` -> `DISPATCH_TABLE`. The OS event
//! thread (`dispatch`) only ever locks `DISPATCH_TABLE` and never touches
//! `OS_WATCHER`, preventing any AB-BA deadlock when watching, unwatching, or
//! dropping the OS watcher thread.

use std::collections::HashMap;
use std::path::PathBuf;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use std::{
    collections::HashSet,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
};

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use notify::Watcher;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use super::{FileIdentity, lock};

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
type Callback = Arc<dyn Fn(notify::Result<notify::Event>) + Send + Sync>;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
#[derive(Default)]
struct DispatchTable {
    paths: HashMap<PathBuf, HashSet<u64>>,
    subscribers: HashMap<u64, Callback>,
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
#[derive(Default)]
struct OsWatcherState {
    watcher: Option<notify::RecommendedWatcher>,
    identities: HashMap<PathBuf, Option<FileIdentity>>,
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
static NEXT_SUB: AtomicU64 = AtomicU64::new(1);

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
static DISPATCH_TABLE: OnceLock<Mutex<DispatchTable>> = OnceLock::new();

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
static OS_WATCHER: OnceLock<Mutex<OsWatcherState>> = OnceLock::new();

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn dispatch_table() -> &'static Mutex<DispatchTable> {
    DISPATCH_TABLE.get_or_init(Default::default)
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn os_watcher() -> &'static Mutex<OsWatcherState> {
    OS_WATCHER.get_or_init(Default::default)
}

/// Returns `(os_watched_paths, active_watcher_subscriptions)`.
pub(crate) fn shared_watcher_stats() -> (u32, u32) {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    {
        let Some(mutex) = DISPATCH_TABLE.get() else {
            return (0, 0);
        };
        let table = lock(mutex);
        (table.paths.len() as u32, table.subscribers.len() as u32)
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        (0, 0)
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn format_watch_error(error: &notify::Error) -> String {
    match &error.kind {
        notify::ErrorKind::MaxFilesWatch => {
            "System watch limit reached (inotify). Increase fs.inotify.max_user_watches or use Refresh.".into()
        }
        notify::ErrorKind::Io(io_err) => {
            let msg = io_err.to_string();
            let lower = msg.to_ascii_lowercase();
            if lower.contains("no space left") || io_err.raw_os_error() == Some(28) {
                "System watch limit reached (inotify). Increase fs.inotify.max_user_watches or use Refresh.".into()
            } else if lower.contains("too many open files") {
                "Too many open file descriptors for watching. Use Refresh.".into()
            } else {
                msg
            }
        }
        _ => error.to_string(),
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn dispatch(event: notify::Result<notify::Event>) {
    let targets: Vec<Callback> = {
        let table = lock(dispatch_table());
        if table.subscribers.is_empty() {
            return;
        }
        match &event {
            Err(_) => table.subscribers.values().cloned().collect(),
            Ok(ev) if ev.need_rescan() => table.subscribers.values().cloned().collect(),
            Ok(ev) => {
                let mut ids = HashSet::new();
                for path in &ev.paths {
                    if let Some(subs) = table.paths.get(path) {
                        ids.extend(subs.iter().copied());
                    }
                    if let Some(parent) = path.parent()
                        && let Some(subs) = table.paths.get(parent)
                    {
                        ids.extend(subs.iter().copied());
                    }
                }
                ids.into_iter()
                    .filter_map(|id| table.subscribers.get(&id).cloned())
                    .collect()
            }
        }
    };
    if targets.is_empty() {
        return;
    }
    match event {
        Ok(ev) => {
            for cb in targets {
                cb(Ok(ev.clone()));
            }
        }
        Err(err) => {
            let summary = err.to_string();
            for cb in targets {
                cb(Err(notify::Error::generic(&summary)));
            }
        }
    }
}

/// Non-recursive OS path watcher backed by the shared process-wide multiplexer.
#[derive(Default)]
pub(crate) struct PathWatcher {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    sub_id: Option<u64>,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    watched: HashMap<PathBuf, Option<FileIdentity>>,
}

impl PathWatcher {
    pub(crate) fn clear(&mut self) {
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        {
            let Some(sub_id) = self.sub_id.take() else {
                self.watched.clear();
                return;
            };
            let removed_paths = std::mem::take(&mut self.watched);
            let mut os = lock(os_watcher());
            let (unwatch, empty) = {
                let mut table = lock(dispatch_table());
                table.subscribers.remove(&sub_id);
                let mut unwatch = Vec::new();
                for path in removed_paths.into_keys() {
                    if let Some(subs) = table.paths.get_mut(&path) {
                        subs.remove(&sub_id);
                        if subs.is_empty() {
                            table.paths.remove(&path);
                            unwatch.push(path);
                        }
                    }
                }
                (unwatch, table.paths.is_empty())
            };
            if let Some(watcher) = os.watcher.as_mut() {
                for path in &unwatch {
                    let _ = watcher.unwatch(path);
                }
            }
            for path in unwatch {
                os.identities.remove(&path);
            }
            let retired = if empty { os.watcher.take() } else { None };
            drop(os);
            drop(retired);
        }
    }

    /// Synchronizes the watched path set incrementally against the shared OS watcher.
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    pub(crate) fn sync<F>(
        &mut self,
        wanted: &HashMap<PathBuf, Option<FileIdentity>>,
        make_handler: F,
    ) -> Result<Vec<(PathBuf, String)>, String>
    where
        F: FnOnce() -> Box<dyn Fn(notify::Result<notify::Event>) + Send + Sync + 'static>,
    {
        if wanted.is_empty() {
            self.clear();
            return Ok(Vec::new());
        }
        let mut os = lock(os_watcher());
        let sub_id = match self.sub_id {
            Some(id) => id,
            None => {
                let id = NEXT_SUB.fetch_add(1, Ordering::Relaxed);
                lock(dispatch_table())
                    .subscribers
                    .insert(id, Arc::from(make_handler()));
                self.sub_id = Some(id);
                id
            }
        };

        if os.watcher.is_none() {
            #[cfg(unix)]
            crate::runtime::ensure_nofile_limit();
            match notify::recommended_watcher(dispatch) {
                Ok(watcher) => os.watcher = Some(watcher),
                Err(error) => {
                    lock(dispatch_table()).subscribers.remove(&sub_id);
                    self.sub_id = None;
                    self.watched.clear();
                    return Err(format_watch_error(&error));
                }
            }
        }

        // Remove paths no longer wanted by this subscription.
        let to_unwatch = {
            let mut table = lock(dispatch_table());
            let mut unwatch = Vec::new();
            for removed in self.watched.keys() {
                if !wanted.contains_key(removed)
                    && let Some(subs) = table.paths.get_mut(removed)
                {
                    subs.remove(&sub_id);
                    if subs.is_empty() {
                        table.paths.remove(removed);
                        unwatch.push(removed.clone());
                    }
                }
            }
            unwatch
        };
        if let Some(watcher) = os.watcher.as_mut() {
            for path in &to_unwatch {
                let _ = watcher.unwatch(path);
            }
        }
        for path in to_unwatch {
            os.identities.remove(&path);
        }

        let mut next_watched = HashMap::with_capacity(wanted.len());
        let mut failed = Vec::new();
        for (path, identity) in wanted {
            let prev_identity = os.identities.get(path).copied().flatten();
            let already_watched = os.identities.contains_key(path);
            let replaced =
                matches!((prev_identity, identity), (Some(old), Some(new)) if old != *new);
            let need_watch = !already_watched || replaced;
            if replaced && let Some(watcher) = os.watcher.as_mut() {
                let _ = watcher.unwatch(path);
            }
            if need_watch {
                let Some(watcher) = os.watcher.as_mut() else {
                    break;
                };
                if let Err(error) = watcher.watch(path, notify::RecursiveMode::NonRecursive) {
                    failed.push((path.clone(), format_watch_error(&error)));
                    if replaced {
                        os.identities.remove(path);
                        lock(dispatch_table()).paths.remove(path);
                    }
                    continue;
                }
            }
            os.identities
                .entry(path.clone())
                .and_modify(|slot| {
                    if identity.is_some() {
                        *slot = *identity;
                    }
                })
                .or_insert(*identity);
            lock(dispatch_table())
                .paths
                .entry(path.clone())
                .or_default()
                .insert(sub_id);
            next_watched.insert(path.clone(), *identity);
        }

        self.watched = next_watched;
        let empty = {
            let mut table = lock(dispatch_table());
            if self.watched.is_empty() {
                table.subscribers.remove(&sub_id);
                self.sub_id = None;
            }
            table.paths.is_empty()
        };
        let retired = if empty { os.watcher.take() } else { None };
        drop(os);
        drop(retired);
        Ok(failed)
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    pub(crate) fn sync_unsupported(&mut self) -> Result<Vec<(PathBuf, String)>, String> {
        Err("Directory watching is unavailable.".into())
    }
}

impl Drop for PathWatcher {
    fn drop(&mut self) {
        self.clear();
    }
}

#[cfg(all(
    test,
    any(target_os = "macos", target_os = "linux", target_os = "windows")
))]
mod tests {
    use super::*;

    #[test]
    fn multiplexer_refcounts_shared_paths_and_releases_on_drop() {
        let dir = std::env::temp_dir().join(format!("termlevel-mux-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let canonical = dir.canonicalize().unwrap();
        let mut wanted = HashMap::new();
        wanted.insert(canonical.clone(), None);

        let mut w1 = PathWatcher::default();
        let mut w2 = PathWatcher::default();
        assert!(w1.sync(&wanted, || Box::new(|_| {})).unwrap().is_empty());
        assert!(w2.sync(&wanted, || Box::new(|_| {})).unwrap().is_empty());
        {
            let table = lock(dispatch_table());
            assert_eq!(table.paths.get(&canonical).unwrap().len(), 2);
        }

        w1.clear();
        {
            let table = lock(dispatch_table());
            assert_eq!(table.paths.get(&canonical).unwrap().len(), 1);
        }

        drop(w2);
        {
            let table = lock(dispatch_table());
            assert!(!table.paths.contains_key(&canonical));
        }

        let _ = std::fs::remove_dir_all(&dir);
    }
}
