//! Expanded-directory and workspace Git watch strategy built on `crate::fs_watch`.
//!
//! On macOS, one persistent recursive `FSEventStream` (`RootWatcher`) per canonical
//! workspace root watches the entire tree with zero per-folder file descriptors:
//! - Structural changes inside the root or any explicitly expanded folder refresh
//!   only those watched directory levels.
//! - Changes inside collapsed folders or meaningful `.git` state files (`HEAD`,
//!   `index`, `refs/**`, etc.) emit `GIT_REFRESH_MARKER` (`"\0git"`) so Changes
//!   and Git tree overlays refresh immediately without listing collapsed folders.
//! - Heavy build/cache directories (`target`, `node_modules`, `.git/objects`, etc.)
//!   are filtered out before triggering Git refreshes unless explicitly expanded.
//!
//! On Linux (`inotify`) and Windows (`ReadDirectoryChangesW`), only explicitly
//! expanded directories (plus root) are watched non-recursively via `PathWatcher`.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(any(target_os = "linux", target_os = "windows"))]
mod paths;

use std::collections::{HashMap, HashSet};
#[cfg(target_os = "macos")]
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use tokio::sync::Notify;

#[cfg(any(target_os = "linux", target_os = "windows"))]
use crate::fs_watch::PathWatcher;
#[cfg(target_os = "macos")]
use crate::fs_watch::RootWatcher;
use crate::fs_watch::{EventQueue, SlotRegistry, lock};

use super::WatchNote;

/// Sentinel directory token signaling a Git-relevant workspace change (in a
/// collapsed subdirectory or `.git` metadata) that does not require re-listing
/// any expanded directory.
#[cfg(target_os = "macos")]
pub(crate) const GIT_REFRESH_MARKER: &str = "\0git";

const WINDOW: Duration = Duration::from_millis(50);
/// The view's expanded set is capped at 128, plus the group root.
const MAX_WATCHED: usize = 129;
const UNAVAILABLE: &str = "Directory watching is unavailable.";
const NOT_WATCHED: &str = "This folder is not watched.";

static SLOTS: SlotRegistry<Subscription> = SlotRegistry::new();

pub(crate) fn active_count() -> u32 {
    SLOTS.len() as u32
}

struct State {
    request: String,
    #[cfg(target_os = "macos")]
    canonical_root: Option<PathBuf>,
    #[cfg(target_os = "macos")]
    known_children: HashMap<PathBuf, Option<HashSet<OsString>>>,
    #[cfg(target_os = "macos")]
    pending_dirs: Vec<PathBuf>,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    root: String,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    directories: Vec<String>,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    rearm_epoch: u64,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    armed_epoch: u64,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    has_unattached: bool,
    watched: HashMap<PathBuf, Vec<String>>,
    failures: Vec<WatchNote>,
}

struct Subscription {
    closed: AtomicBool,
    install_lock: Mutex<()>,
    state: Arc<Mutex<State>>,
    queue: Arc<EventQueue>,
    #[cfg(target_os = "macos")]
    watcher: Mutex<RootWatcher>,
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    watcher: Mutex<PathWatcher>,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    rearm_notify: Arc<Notify>,
}

pub fn open() -> u32 {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    let rearm_notify = Arc::new(Notify::new());
    let subscription = Arc::new(Subscription {
        closed: AtomicBool::new(false),
        install_lock: Mutex::new(()),
        state: Arc::new(Mutex::new(State {
            request: String::new(),
            #[cfg(target_os = "macos")]
            canonical_root: None,
            #[cfg(target_os = "macos")]
            known_children: HashMap::new(),
            #[cfg(target_os = "macos")]
            pending_dirs: Vec::new(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            root: String::new(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            directories: Vec::new(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            rearm_epoch: 0,
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            armed_epoch: 0,
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            has_unattached: false,
            watched: HashMap::new(),
            failures: Vec::new(),
        })),
        queue: Arc::new(EventQueue::new(WINDOW)),
        #[cfg(target_os = "macos")]
        watcher: Mutex::new(RootWatcher::default()),
        #[cfg(any(target_os = "linux", target_os = "windows"))]
        watcher: Mutex::new(PathWatcher::default()),
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        rearm_notify: Arc::clone(&rearm_notify),
    });

    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    {
        let weak = Arc::downgrade(&subscription);
        crate::runtime::runtime().spawn(async move {
            loop {
                rearm_notify.notified().await;
                let Some(sub) = weak.upgrade() else {
                    break;
                };
                if sub.closed.load(Ordering::Acquire) {
                    break;
                }
                let _ = crate::runtime::spawn_blocking(move || {
                    #[cfg(target_os = "macos")]
                    macos::rearm_if_needed(&sub);
                    #[cfg(any(target_os = "linux", target_os = "windows"))]
                    paths::rearm_if_needed(&sub);
                })
                .await;
            }
        });
    }

    SLOTS.insert(subscription)
}

pub fn close(id: u32) {
    let Some(subscription) = SLOTS.remove(id) else {
        return;
    };
    subscription.closed.store(true, Ordering::Release);
    subscription.queue.close();
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    subscription.rearm_notify.notify_waiters();
    if let Ok(_guard) = subscription.install_lock.try_lock() {
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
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
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        lock(&subscription.watcher).clear();
        return Vec::new();
    }
    let (kept, mut notes) = select_directories(directories);
    let mut request_key = kept.clone();
    request_key.sort();
    let request = format!("{root}\0{}", request_key.join("\0"));

    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    let start_epoch = {
        let state = lock(&subscription.state);
        if state.request == request && state.armed_epoch == state.rearm_epoch {
            return state.failures.clone();
        }
        state.rearm_epoch
    };
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let state = lock(&subscription.state);
        if state.request == request {
            return state.failures.clone();
        }
    }

    #[cfg(target_os = "macos")]
    {
        notes.extend(macos::arm(&subscription, root, &kept));
    }
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    {
        notes.extend(paths::arm(&subscription, root, &kept));
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = root;
        notes.extend(kept.into_iter().map(|directory| WatchNote {
            directory,
            message: UNAVAILABLE.into(),
        }));
        publish(&subscription, HashMap::new());
    }
    if subscription.closed.load(Ordering::Acquire) {
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        lock(&subscription.watcher).clear();
        return Vec::new();
    }
    let mut state = lock(&subscription.state);
    state.request = request;
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    {
        state.root = root.to_owned();
        state.directories = kept;
        state.armed_epoch = start_epoch;
        state.has_unattached = !notes.is_empty();
    }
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
    #[allow(unused_mut)]
    let mut active: HashSet<String> = watched.values().flatten().cloned().collect();
    #[cfg(target_os = "macos")]
    {
        if lock(&subscription.state).canonical_root.is_some() {
            active.insert(GIT_REFRESH_MARKER.to_owned());
        }
    }
    lock(&subscription.state).watched = watched;
    subscription.queue.retain_active(active);
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn all_directories(state: &State) -> Vec<String> {
    let mut directories: Vec<_> = state.watched.values().flatten().cloned().collect();
    directories.sort();
    directories.dedup();
    directories
}
