//! Expanded-directory watch strategy built on `crate::fs_watch`.
//! Only directories explicitly expanded in the Files tree (plus the group root)
//! are watched, non-recursively, with per-directory failure notes.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use std::path::Path;

use crate::fs_watch::{self, EventQueue, PathWatcher, SlotRegistry, lock};

use super::WatchNote;
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use super::path;

const WINDOW: Duration = Duration::from_millis(200);
/// The view's expanded set is capped at 128, plus the group root.
const MAX_WATCHED: usize = 129;
const UNAVAILABLE: &str = "Directory watching is unavailable.";
const NOT_WATCHED: &str = "This folder is not watched.";
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
const CANNOT_WATCH: &str = "This folder cannot be watched.";

static SLOTS: SlotRegistry<Subscription> = SlotRegistry::new();

pub(crate) fn active_count() -> u32 {
    SLOTS.len() as u32
}

struct State {
    request: String,
    watched: HashMap<PathBuf, Vec<String>>,
    failures: Vec<WatchNote>,
}

struct Subscription {
    closed: AtomicBool,
    install_lock: Mutex<()>,
    state: Arc<Mutex<State>>,
    queue: Arc<EventQueue>,
    watcher: Mutex<PathWatcher>,
}

pub fn open() -> u32 {
    SLOTS.insert(Arc::new(Subscription {
        closed: AtomicBool::new(false),
        install_lock: Mutex::new(()),
        state: Arc::new(Mutex::new(State {
            request: String::new(),
            watched: HashMap::new(),
            failures: Vec::new(),
        })),
        queue: Arc::new(EventQueue::new(WINDOW)),
        watcher: Mutex::new(PathWatcher::default()),
    }))
}

pub fn close(id: u32) {
    let Some(subscription) = SLOTS.remove(id) else {
        return;
    };
    subscription.closed.store(true, Ordering::Release);
    subscription.queue.close();
    if let Ok(_guard) = subscription.install_lock.try_lock() {
        lock(&subscription.watcher).clear();
    }
}

pub async fn next(id: u32) -> Vec<String> {
    let Some(subscription) = SLOTS.get(id) else {
        return Vec::new();
    };
    subscription.queue.next().await
}

#[cfg(test)]
pub(crate) fn poll(id: u32) -> Vec<String> {
    let Some(subscription) = SLOTS.get(id) else {
        return Vec::new();
    };
    subscription.queue.drain_ready()
}

pub fn install(id: u32, root: &str, directories: &[String]) -> Vec<WatchNote> {
    let Some(subscription) = SLOTS.get(id) else {
        return Vec::new();
    };
    let _guard = lock(&subscription.install_lock);
    if subscription.closed.load(Ordering::Acquire) {
        lock(&subscription.watcher).clear();
        return Vec::new();
    }
    let (kept, mut notes) = select_directories(directories);
    let mut request_key = kept.clone();
    request_key.sort();
    let request = format!("{root}\0{}", request_key.join("\0"));
    {
        let state = lock(&subscription.state);
        if state.request == request {
            return state.failures.clone();
        }
    }

    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    {
        notes.extend(arm(&subscription, root, &kept));
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = root;
        lock(&subscription.watcher).clear();
        notes.extend(kept.into_iter().map(|directory| WatchNote {
            directory,
            message: UNAVAILABLE.into(),
        }));
        publish(&subscription, HashMap::new());
    }
    if subscription.closed.load(Ordering::Acquire) {
        lock(&subscription.watcher).clear();
        return Vec::new();
    }
    let mut state = lock(&subscription.state);
    state.request = request;
    state.failures = notes.clone();
    notes
}

fn select_directories(directories: &[String]) -> (Vec<String>, Vec<WatchNote>) {
    let mut kept = Vec::new();
    let mut seen = HashSet::new();
    for directory in directories {
        if seen.insert(directory.clone()) {
            kept.push(directory.clone());
        }
    }
    let mut notes = Vec::new();
    if kept.len() > MAX_WATCHED {
        for directory in kept.drain(MAX_WATCHED..) {
            notes.push(WatchNote {
                directory,
                message: NOT_WATCHED.into(),
            });
        }
    }
    (kept, notes)
}

fn publish(subscription: &Subscription, watched: HashMap<PathBuf, Vec<String>>) {
    let active: HashSet<String> = watched.values().flatten().cloned().collect();
    lock(&subscription.state).watched = watched;
    subscription.queue.retain_active(active);
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn directory_to_watch(canonical_root: &Path, relative: &str) -> Result<PathBuf, String> {
    let (resolved, meta) =
        path::resolve_within_root(canonical_root, relative, "The folder is unavailable.")?;
    if !meta.is_dir() {
        return Err("The path is not a folder.".into());
    }
    Ok(resolved)
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn arm(subscription: &Subscription, root: &str, directories: &[String]) -> Vec<WatchNote> {
    let canonical_root = match path::canonical_root(root) {
        Ok(canonical) => canonical,
        Err(message) => {
            lock(&subscription.watcher).clear();
            publish(subscription, HashMap::new());
            return directories
                .iter()
                .map(|directory| WatchNote {
                    directory: directory.clone(),
                    message: message.clone(),
                })
                .collect();
        }
    };
    let mut wanted_ids: HashMap<PathBuf, Vec<String>> = HashMap::new();
    let mut notes = Vec::new();
    for directory in directories {
        if subscription.closed.load(Ordering::Acquire) {
            return Vec::new();
        }
        match directory_to_watch(&canonical_root, directory) {
            Ok(path) => wanted_ids.entry(path).or_default().push(directory.clone()),
            Err(message) => notes.push(WatchNote {
                directory: directory.clone(),
                message,
            }),
        }
    }
    let wanted_paths: HashMap<PathBuf, Option<fs_watch::FileIdentity>> =
        wanted_ids.keys().map(|p| (p.clone(), None)).collect();
    let state = Arc::clone(&subscription.state);
    let queue = Arc::clone(&subscription.queue);
    let sync_result = lock(&subscription.watcher).sync(&wanted_paths, move || {
        Box::new(move |event| record(&state, &queue, event))
    });
    match sync_result {
        Err(_) => {
            publish(subscription, HashMap::new());
            notes.extend(
                wanted_ids
                    .into_values()
                    .flatten()
                    .map(|directory| WatchNote {
                        directory,
                        message: UNAVAILABLE.into(),
                    }),
            );
        }
        Ok(failed) => {
            for (path, reason) in failed {
                if let Some(ids) = wanted_ids.remove(&path) {
                    let msg = if reason.contains("System watch limit")
                        || reason.contains("Too many open file descriptors")
                    {
                        reason
                    } else {
                        CANNOT_WATCH.into()
                    };
                    notes.extend(ids.into_iter().map(|directory| WatchNote {
                        directory,
                        message: msg.clone(),
                    }));
                }
            }
            publish(subscription, wanted_ids);
        }
    }
    notes
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn record(state: &Mutex<State>, queue: &EventQueue, event: notify::Result<notify::Event>) {
    let ids = {
        let state = lock(state);
        match event {
            Err(_) => all_directories(&state),
            Ok(event) if event.need_rescan() => all_directories(&state),
            Ok(event) if fs_watch::is_noise(&event) => return,
            Ok(event) => {
                let mut directories = Vec::new();
                for path in &event.paths {
                    directories.extend(owners(&state, path));
                }
                directories.sort();
                directories.dedup();
                directories
            }
        }
    };
    queue.mark(ids);
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn owners(state: &State, path: &Path) -> Vec<String> {
    let mut current = Some(path);
    while let Some(candidate) = current {
        if let Some(ids) = state.watched.get(candidate) {
            return ids.clone();
        }
        current = candidate.parent();
    }
    Vec::new()
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn all_directories(state: &State) -> Vec<String> {
    let mut directories: Vec<_> = state.watched.values().flatten().cloned().collect();
    directories.sort();
    directories.dedup();
    directories
}
