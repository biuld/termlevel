//! Open-file watch strategy built on `crate::fs_watch`.
//! Watches each open editor file directly (for in-place writes) alongside its
//! parent directory (for atomic rename saves and delete/recreate cycles),
//! filtering parent-directory churn by target metadata and re-attaching the OS
//! watcher only when a file's `(dev, ino)` identity actually changes.

mod resolve;
#[cfg(all(test, target_os = "macos"))]
mod tests;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use crate::fs_watch::{self, FileIdentity};
use crate::fs_watch::{EventQueue, PathWatcher, SlotRegistry, lock};

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use super::path;
use resolve::{FileSnapshot, ParentWatchTarget};
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use resolve::{resolve_group_target, resolve_standalone_target};

const WINDOW: Duration = Duration::from_millis(150);
/// Covers the 32-tab cap plus any extra dirty tabs kept open past eviction.
const MAX_WATCHED_FILES: usize = 64;

static SLOTS: SlotRegistry<Subscription> = SlotRegistry::new();

pub(crate) fn active_count() -> u32 {
    SLOTS.len() as u32
}

struct State {
    request: String,
    rearm_epoch: u64,
    armed_epoch: u64,
    watched_files: HashMap<PathBuf, Vec<String>>,
    watched_parents: HashMap<PathBuf, Vec<ParentWatchTarget>>,
    snapshots: HashMap<String, FileSnapshot>,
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
            rearm_epoch: 0,
            armed_epoch: 0,
            watched_files: HashMap::new(),
            watched_parents: HashMap::new(),
            snapshots: HashMap::new(),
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

pub fn install(id: u32, root: &str, paths: &[String]) {
    let Some(subscription) = SLOTS.get(id) else {
        return;
    };
    let _guard = lock(&subscription.install_lock);
    if subscription.closed.load(Ordering::Acquire) {
        lock(&subscription.watcher).clear();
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
        arm(&subscription, root, &kept);
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = (root, kept);
        lock(&subscription.watcher).clear();
        publish(
            &subscription,
            HashMap::new(),
            HashMap::new(),
            HashMap::new(),
        );
    }

    if subscription.closed.load(Ordering::Acquire) {
        lock(&subscription.watcher).clear();
        return;
    }
    let mut state = lock(&subscription.state);
    state.request = request;
    state.armed_epoch = start_epoch;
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
    snapshots: HashMap<String, FileSnapshot>,
) {
    let active: HashSet<String> = watched_files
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
    {
        let mut state = lock(&subscription.state);
        state.watched_files = watched_files;
        state.watched_parents = watched_parents;
        state.snapshots = snapshots;
    }
    subscription.queue.retain_active(active);
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn push_unique(map: &mut HashMap<PathBuf, Vec<String>>, key: PathBuf, id: &str) {
    let list = map.entry(key).or_default();
    if !list.iter().any(|existing| existing == id) {
        list.push(id.to_owned());
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn push_parent_target(
    map: &mut HashMap<PathBuf, Vec<ParentWatchTarget>>,
    key: PathBuf,
    target: ParentWatchTarget,
) {
    let list = map.entry(key).or_default();
    if !list.iter().any(|existing| existing.id == target.id) {
        list.push(target);
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn arm(subscription: &Subscription, root: &str, paths: &[String]) {
    let canonical_root = if root.is_empty() {
        None
    } else {
        match path::canonical_root(root) {
            Ok(canonical) => Some(canonical),
            Err(_) => {
                lock(&subscription.watcher).clear();
                publish(subscription, HashMap::new(), HashMap::new(), HashMap::new());
                return;
            }
        }
    };

    let mut wanted_files: HashMap<PathBuf, Vec<String>> = HashMap::new();
    let mut wanted_parents: HashMap<PathBuf, Vec<ParentWatchTarget>> = HashMap::new();
    let mut wanted_paths: HashMap<PathBuf, Option<FileIdentity>> = HashMap::new();
    let mut snapshots: HashMap<String, FileSnapshot> = HashMap::new();

    for entry in paths {
        if subscription.closed.load(Ordering::Acquire) {
            return;
        }
        let resolved = match &canonical_root {
            Some(root_dir) => resolve_group_target(root_dir, entry),
            None => resolve_standalone_target(entry),
        };
        let Some(target) = resolved else {
            continue;
        };
        if let Some((file, identity, snapshot)) = target.file {
            wanted_paths.insert(file.clone(), Some(identity));
            push_unique(&mut wanted_files, file, entry);
            snapshots.insert(entry.clone(), snapshot);
        } else {
            snapshots.insert(entry.clone(), FileSnapshot::missing());
        }
        for parent in target.parents {
            wanted_paths.entry(parent.clone()).or_insert(None);
            push_parent_target(
                &mut wanted_parents,
                parent,
                ParentWatchTarget {
                    id: entry.clone(),
                    target_path: target.target_path.clone(),
                    link_path: target.link_path.clone(),
                },
            );
        }
    }

    let state = Arc::clone(&subscription.state);
    let queue = Arc::clone(&subscription.queue);
    match lock(&subscription.watcher).sync(&wanted_paths, move || {
        Box::new(move |event| record(&state, &queue, event))
    }) {
        Err(_) => publish(subscription, HashMap::new(), HashMap::new(), HashMap::new()),
        Ok(failed) => {
            for (path, _) in failed {
                wanted_files.remove(&path);
                wanted_parents.remove(&path);
            }
            publish(subscription, wanted_files, wanted_parents, snapshots);
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn record(state: &Mutex<State>, queue: &EventQueue, event: notify::Result<notify::Event>) {
    let ids = {
        let mut state = lock(state);
        match event {
            Err(_) => mark_all(&mut state),
            Ok(event) if event.need_rescan() => mark_all(&mut state),
            Ok(event) if fs_watch::is_noise(&event) => return,
            Ok(event) => {
                let structural = matches!(
                    event.kind,
                    notify::EventKind::Create(_)
                        | notify::EventKind::Remove(_)
                        | notify::EventKind::Modify(notify::event::ModifyKind::Name(_))
                        | notify::EventKind::Any
                );
                let mut matched = Vec::new();
                let mut rearm = false;
                for path in &event.paths {
                    if let Some(ids) = state.watched_files.get(path).cloned() {
                        let current = FileSnapshot::probe(path);
                        for id in ids {
                            let identity_changed = state
                                .snapshots
                                .get(&id)
                                .is_none_or(|prev| prev.identity != current.identity);
                            state.snapshots.insert(id.clone(), current.clone());
                            matched.push(id);
                            if structural || identity_changed {
                                rearm = true;
                            }
                        }
                    } else if let Some(targets) = state.watched_parents.get(path).cloned() {
                        // Directory-level notification (e.g. macOS kqueue): only report open files
                        // whose metadata or inode actually changed, ignoring unrelated sibling churn.
                        for target in targets {
                            let current = FileSnapshot::probe(&target.target_path);
                            let prev = state.snapshots.get(&target.id);
                            if prev == Some(&current) {
                                continue;
                            }
                            if prev.is_none_or(|old| old.identity != current.identity) {
                                rearm = true;
                            }
                            state.snapshots.insert(target.id.clone(), current);
                            matched.push(target.id);
                        }
                    } else if let Some(parent) = path.parent()
                        && let Some(targets) = state.watched_parents.get(parent).cloned()
                    {
                        // Child-path notification (e.g. inotify / Windows): match only the exact file.
                        for target in targets {
                            let is_target = target.target_path == *path
                                || target.link_path.as_deref() == Some(path.as_path());
                            if !is_target {
                                continue;
                            }
                            let current = FileSnapshot::probe(&target.target_path);
                            if state
                                .snapshots
                                .get(&target.id)
                                .is_none_or(|old| old.identity != current.identity)
                            {
                                rearm = true;
                            }
                            state.snapshots.insert(target.id.clone(), current);
                            matched.push(target.id);
                        }
                    }
                }
                if rearm {
                    state.rearm_epoch = state.rearm_epoch.wrapping_add(1);
                }
                matched.sort();
                matched.dedup();
                matched
            }
        }
    };
    if !ids.is_empty() {
        queue.mark(ids);
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn mark_all(state: &mut State) -> Vec<String> {
    state.rearm_epoch = state.rearm_epoch.wrapping_add(1);
    let mut ids: Vec<_> = state
        .watched_files
        .values()
        .flatten()
        .cloned()
        .chain(
            state
                .watched_parents
                .values()
                .flatten()
                .map(|target| target.id.clone()),
        )
        .collect();
    ids.sort();
    ids.dedup();
    ids
}
