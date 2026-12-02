//! Open-file watch strategy built on `crate::fs_watch`.
//!
//! Watches each open file directly alongside its parent directory via
//! `PathWatcher` (macOS kqueue, Linux inotify, Windows ReadDirectoryChangesW),
//! filtering sibling churn and re-attaching server-side when `(dev, ino)` changes.
//! macOS FSEvents alone can suppress successive writes while a writer keeps the
//! file open, so workspace and standalone editors both use vnode watches.

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
mod dispatch;
mod resolve;
#[cfg(all(test, target_os = "macos"))]
mod tests;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use tokio::sync::Notify;

#[cfg(target_os = "macos")]
use crate::fs_watch::RootWatcher;
use crate::fs_watch::{EventQueue, PathWatcher, SlotRegistry, lock};

use resolve::{FileSnapshot, ParentWatchTarget};

const WINDOW: Duration = Duration::from_millis(50);
/// Covers the 32-tab cap plus any extra dirty tabs kept open past eviction.
const MAX_WATCHED_FILES: usize = 64;

static SLOTS: SlotRegistry<Subscription> = SlotRegistry::new();

pub(crate) fn active_count() -> u32 {
    SLOTS.len() as u32
}

struct State {
    request: String,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    root: String,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    paths: Vec<String>,
    rearm_epoch: u64,
    armed_epoch: u64,
    watched_files: HashMap<PathBuf, Vec<String>>,
    watched_parents: HashMap<PathBuf, Vec<ParentWatchTarget>>,
    #[cfg(target_os = "macos")]
    tracked_targets: Vec<ParentWatchTarget>,
    snapshots: HashMap<String, FileSnapshot>,
}

struct Subscription {
    closed: AtomicBool,
    install_lock: Mutex<()>,
    state: Arc<Mutex<State>>,
    queue: Arc<EventQueue>,
    watcher: Mutex<PathWatcher>,
    #[cfg(target_os = "macos")]
    root_watcher: Mutex<RootWatcher>,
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
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            root: String::new(),
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            paths: Vec::new(),
            rearm_epoch: 0,
            armed_epoch: 0,
            watched_files: HashMap::new(),
            watched_parents: HashMap::new(),
            #[cfg(target_os = "macos")]
            tracked_targets: Vec::new(),
            snapshots: HashMap::new(),
        })),
        queue: Arc::new(EventQueue::new(WINDOW)),
        watcher: Mutex::new(PathWatcher::default()),
        #[cfg(target_os = "macos")]
        root_watcher: Mutex::new(RootWatcher::default()),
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
                let _ = crate::runtime::spawn_blocking(move || rearm_if_needed(&sub)).await;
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
        clear_watchers(&subscription);
    }
}

fn clear_watchers(subscription: &Subscription) {
    lock(&subscription.watcher).clear();
    #[cfg(target_os = "macos")]
    lock(&subscription.root_watcher).clear();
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

pub fn install(id: u32, root: &str, paths: &[String]) {
    let Some(subscription) = SLOTS.get(id) else {
        return;
    };
    let _guard = lock(&subscription.install_lock);
    if subscription.closed.load(Ordering::Acquire) {
        clear_watchers(&subscription);
        return;
    }
    let kept = select_paths(paths);
    let mut request_key = kept.clone();
    request_key.sort();
    let request = format!("{root}\0{}", request_key.join("\0"));
    let start_epoch = {
        let state = lock(&subscription.state);
        if state.request == request && state.armed_epoch == state.rearm_epoch {
            return;
        }
        state.rearm_epoch
    };

    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    {
        dispatch::arm(&subscription, root, &kept);
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = (root, kept);
        clear_watchers(&subscription);
        publish(
            &subscription,
            HashMap::new(),
            HashMap::new(),
            HashMap::new(),
        );
    }

    if subscription.closed.load(Ordering::Acquire) {
        clear_watchers(&subscription);
        return;
    }
    let mut state = lock(&subscription.state);
    state.request = request;
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    {
        state.root = root.to_owned();
        state.paths = kept;
    }
    state.armed_epoch = start_epoch;
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn rearm_if_needed(subscription: &Subscription) {
    let _guard = lock(&subscription.install_lock);
    if subscription.closed.load(Ordering::Acquire) {
        clear_watchers(subscription);
        return;
    }
    let (root, paths, start_epoch) = {
        let state = lock(&subscription.state);
        if state.armed_epoch == state.rearm_epoch || state.request.is_empty() {
            return;
        }
        (state.root.clone(), state.paths.clone(), state.rearm_epoch)
    };
    dispatch::arm(subscription, &root, &paths);
    if subscription.closed.load(Ordering::Acquire) {
        clear_watchers(subscription);
        return;
    }
    lock(&subscription.state).armed_epoch = start_epoch;
}

fn select_paths(paths: &[String]) -> Vec<String> {
    let mut kept = Vec::new();
    let mut seen = HashSet::new();
    for entry in paths {
        if entry.is_empty() || entry.contains('\0') {
            continue;
        }
        if seen.insert(entry.clone()) {
            kept.push(entry.clone());
            if kept.len() == MAX_WATCHED_FILES {
                break;
            }
        }
    }
    kept
}

fn publish(
    subscription: &Subscription,
    watched_files: HashMap<PathBuf, Vec<String>>,
    watched_parents: HashMap<PathBuf, Vec<ParentWatchTarget>>,
    #[cfg(target_os = "macos")] tracked_targets: Vec<ParentWatchTarget>,
    snapshots: HashMap<String, FileSnapshot>,
) {
    #[allow(unused_mut)]
    let mut active: HashSet<String> = watched_files
        .values()
        .flatten()
        .cloned()
        .chain(
            watched_parents
                .values()
                .flatten()
                .map(|target| target.id.clone()),
        )
        .collect();
    #[cfg(target_os = "macos")]
    {
        for target in &tracked_targets {
            active.insert(target.id.clone());
        }
    }
    let changed = {
        let mut state = lock(&subscription.state);
        // Diff previously-known snapshots before updating so mutations occurring
        // during a re-arm / vnode-retirement window are never silently absorbed.
        let mut changed = Vec::new();
        for (id, next_snapshot) in &snapshots {
            if let Some(prev_snapshot) = state.snapshots.get(id)
                && prev_snapshot != next_snapshot
            {
                changed.push(id.clone());
            }
        }
        state.watched_files = watched_files;
        state.watched_parents = watched_parents;
        #[cfg(target_os = "macos")]
        {
            state.tracked_targets = tracked_targets;
        }
        state.snapshots = snapshots;
        changed
    };
    subscription.queue.retain_active(active);
    if !changed.is_empty() {
        subscription.queue.mark(changed);
    }
}
