//! Open-file watch strategy built on `crate::fs_watch`.
//! Watches each open editor file directly (for in-place writes) alongside its
//! parent directory (for atomic rename saves and delete/recreate cycles),
//! re-attaching the OS watcher when a file's `(dev, ino)` identity changes.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use std::path::Path;

use crate::fs_watch::{self, EventQueue, FileIdentity, PathWatcher, SlotRegistry, lock};

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use super::path;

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
    watched_parents: HashMap<PathBuf, Vec<String>>,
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
        publish(&subscription, HashMap::new(), HashMap::new());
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
    watched_parents: HashMap<PathBuf, Vec<String>>,
) {
    let active: HashSet<String> = watched_files
        .values()
        .chain(watched_parents.values())
        .flatten()
        .cloned()
        .collect();
    {
        let mut state = lock(&subscription.state);
        state.watched_files = watched_files;
        state.watched_parents = watched_parents;
    }
    subscription.queue.retain_active(active);
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
struct ResolvedTarget {
    file: Option<(PathBuf, FileIdentity)>,
    parents: Vec<PathBuf>,
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn resolve_group_target(canonical_root: &Path, relative: &str) -> Option<ResolvedTarget> {
    let mut parents = Vec::new();
    if let Ok((file, meta)) =
        path::resolve_within_root(canonical_root, relative, "The file is unavailable.")
        && meta.is_file()
    {
        if let Some(parent) = file.parent()
            && path::within(canonical_root, parent)
        {
            parents.push(parent.to_path_buf());
        }
        if let Ok(located) = path::locate_with_root(canonical_root, relative)
            && let Some(link_parent) = located.path.parent()
            && path::within(canonical_root, link_parent)
            && !parents.iter().any(|existing| existing == link_parent)
        {
            parents.push(link_parent.to_path_buf());
        }
        return Some(ResolvedTarget {
            file: Some((file, fs_watch::file_identity(&meta))),
            parents,
        });
    }
    let parent_rel = Path::new(relative)
        .parent()
        .map(|parent| parent.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (parent_dir, meta) =
        path::resolve_within_root(canonical_root, &parent_rel, "The folder is unavailable.")
            .ok()?;
    if !meta.is_dir() {
        return None;
    }
    parents.push(parent_dir);
    Some(ResolvedTarget {
        file: None,
        parents,
    })
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn resolve_standalone_target(absolute: &str) -> Option<ResolvedTarget> {
    if let Ok((file, meta)) = path::resolve_absolute_file(absolute) {
        let mut parents = Vec::new();
        if let Some(parent) = file.parent() {
            parents.push(parent.to_path_buf());
        }
        let expanded = crate::paths::expand_home(absolute);
        if let Some(link_parent) = expanded.parent()
            && let Ok(canonical_parent) = link_parent.canonicalize()
            && !parents.iter().any(|existing| existing == &canonical_parent)
        {
            parents.push(canonical_parent);
        }
        return Some(ResolvedTarget {
            file: Some((file, fs_watch::file_identity(&meta))),
            parents,
        });
    }
    let expanded = crate::paths::expand_home(absolute);
    if !expanded.is_absolute() {
        return None;
    }
    let parent = expanded.parent()?.canonicalize().ok()?;
    if !parent.is_dir() {
        return None;
    }
    Some(ResolvedTarget {
        file: None,
        parents: vec![parent],
    })
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn push_unique(map: &mut HashMap<PathBuf, Vec<String>>, key: PathBuf, id: &str) {
    let list = map.entry(key).or_default();
    if !list.iter().any(|existing| existing == id) {
        list.push(id.to_owned());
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
                publish(subscription, HashMap::new(), HashMap::new());
                return;
            }
        }
    };

    let mut wanted_files: HashMap<PathBuf, Vec<String>> = HashMap::new();
    let mut wanted_parents: HashMap<PathBuf, Vec<String>> = HashMap::new();
    let mut wanted_paths: HashMap<PathBuf, Option<FileIdentity>> = HashMap::new();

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
        if let Some((file, identity)) = target.file {
            wanted_paths.insert(file.clone(), Some(identity));
            push_unique(&mut wanted_files, file, entry);
        }
        for parent in target.parents {
            wanted_paths.entry(parent.clone()).or_insert(None);
            push_unique(&mut wanted_parents, parent, entry);
        }
    }

    let state = Arc::clone(&subscription.state);
    let queue = Arc::clone(&subscription.queue);
    match lock(&subscription.watcher).sync(&wanted_paths, move || {
        Box::new(move |event| record(&state, &queue, event))
    }) {
        Err(_) => publish(subscription, HashMap::new(), HashMap::new()),
        Ok(failed) => {
            for (path, _) in failed {
                wanted_files.remove(&path);
                wanted_parents.remove(&path);
            }
            publish(subscription, wanted_files, wanted_parents);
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
                    if let Some(ids) = state.watched_files.get(path) {
                        matched.extend(ids.iter().cloned());
                        if structural {
                            rearm = true;
                        }
                    } else if let Some(ids) = state.watched_parents.get(path) {
                        matched.extend(ids.iter().cloned());
                        rearm = true;
                    } else if let Some(parent) = path.parent()
                        && let Some(ids) = state.watched_parents.get(parent)
                    {
                        matched.extend(ids.iter().cloned());
                        rearm = true;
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
    queue.mark(ids);
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn mark_all(state: &mut State) -> Vec<String> {
    state.rearm_epoch = state.rearm_epoch.wrapping_add(1);
    let mut ids: Vec<_> = state
        .watched_files
        .values()
        .chain(state.watched_parents.values())
        .flatten()
        .cloned()
        .collect();
    ids.sort();
    ids.dedup();
    ids
}
