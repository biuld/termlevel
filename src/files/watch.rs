//! Expanded-directory watches. This is separate from Git discovery and its
//! 1_024 directory quota. Only the directories the view asks for are watched,
//! non-recursively. macOS uses kqueue; other platforms report that watching is
//! unavailable and leave refresh to the user.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

#[cfg(target_os = "macos")]
use std::path::Path;
#[cfg(target_os = "macos")]
use std::time::Duration;

#[cfg(target_os = "macos")]
use notify::Watcher;

use super::WatchNote;
#[cfg(target_os = "macos")]
use super::path;

#[cfg(target_os = "macos")]
const WINDOW: Duration = Duration::from_millis(200);
/// The view's expanded set is capped at 64, plus the group root.
const MAX_WATCHED: usize = 65;
const UNAVAILABLE: &str = "Directory watching is unavailable.";
const NOT_WATCHED: &str = "This folder is not watched.";
#[cfg(target_os = "macos")]
const CANNOT_WATCH: &str = "This folder cannot be watched.";

static NEXT: AtomicU32 = AtomicU32::new(1);
static SLOTS: OnceLock<Mutex<HashMap<u32, Arc<Subscription>>>> = OnceLock::new();

struct State {
    request: String,
    watched: HashMap<PathBuf, Vec<String>>,
    due: HashMap<String, Instant>,
    failures: Vec<WatchNote>,
}

struct Subscription {
    /// Set by `close()` so synchronous close never blocks waiting on background `install()`.
    closed: AtomicBool,
    /// Serializes `install` calls so concurrent `watch_set` calls cannot interleave.
    install_lock: Mutex<()>,
    state: Arc<Mutex<State>>,
    #[cfg(target_os = "macos")]
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
}

fn slots() -> &'static Mutex<HashMap<u32, Arc<Subscription>>> {
    SLOTS.get_or_init(Default::default)
}

fn lock<'a, T>(mutex: &'a Mutex<T>) -> std::sync::MutexGuard<'a, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(crate) fn open() -> u32 {
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let subscription = Subscription {
        closed: AtomicBool::new(false),
        install_lock: Mutex::new(()),
        state: Arc::new(Mutex::new(State {
            request: String::new(),
            watched: HashMap::new(),
            due: HashMap::new(),
            failures: Vec::new(),
        })),
        #[cfg(target_os = "macos")]
        watcher: Mutex::new(None),
    };
    lock(slots()).insert(id, Arc::new(subscription));
    id
}

pub(crate) fn close(id: u32) {
    let Some(subscription) = lock(slots()).remove(&id) else {
        return;
    };
    subscription.closed.store(true, Ordering::Release);
    // Drop the watcher immediately when idle; if a background `install()` holds
    // `install_lock`, return without stalling the JS engine thread and let
    // `install()` drop the watcher as soon as it checks `closed`.
    if let Ok(_guard) = subscription.install_lock.try_lock() {
        drop_watcher(&subscription);
    }
}

pub(crate) fn poll(id: u32) -> Vec<String> {
    let Some(subscription) = lock(slots()).get(&id).cloned() else {
        return Vec::new();
    };
    let mut state = lock(&subscription.state);
    let now = Instant::now();
    let mut ready: Vec<_> = state
        .due
        .iter()
        .filter(|(_, due)| **due <= now)
        .map(|(directory, _)| directory.clone())
        .collect();
    for directory in &ready {
        state.due.remove(directory);
    }
    ready.sort();
    ready
}

pub(crate) fn install(id: u32, root: &str, directories: &[String]) -> Vec<WatchNote> {
    let Some(subscription) = lock(slots()).get(&id).cloned() else {
        return Vec::new();
    };
    let _guard = lock(&subscription.install_lock);
    if subscription.closed.load(Ordering::Acquire) {
        drop_watcher(&subscription);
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

    #[cfg(target_os = "macos")]
    {
        notes.extend(arm(&subscription, root, &kept));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = root;
        drop_watcher(&subscription);
        notes.extend(kept.into_iter().map(|directory| WatchNote {
            directory,
            message: UNAVAILABLE.into(),
        }));
        let mut state = lock(&subscription.state);
        state.watched.clear();
        state.due.clear();
    }
    if subscription.closed.load(Ordering::Acquire) {
        drop_watcher(&subscription);
        return Vec::new();
    }
    {
        let mut state = lock(&subscription.state);
        state.request = request;
        state.failures = notes.clone();
    }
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

#[cfg(target_os = "macos")]
fn publish(subscription: &Subscription, watched: HashMap<PathBuf, Vec<String>>) {
    let mut state = lock(&subscription.state);
    let active: HashSet<&str> = watched
        .values()
        .flat_map(|ids| ids.iter().map(String::as_str))
        .collect();
    state
        .due
        .retain(|directory, _| active.contains(directory.as_str()));
    state.watched = watched;
}

#[cfg(target_os = "macos")]
fn directory_to_watch(canonical_root: &Path, relative: &str) -> Result<PathBuf, String> {
    let (resolved, meta) =
        path::resolve_within_root(canonical_root, relative, "The folder is unavailable.")?;
    if !meta.is_dir() {
        return Err("The path is not a folder.".into());
    }
    // `resolve_within_root` already canonicalizes symlink components under `canonical_root`.
    Ok(resolved)
}

#[cfg(target_os = "macos")]
fn arm(subscription: &Subscription, root: &str, directories: &[String]) -> Vec<WatchNote> {
    let canonical_root = match path::canonical_root(root) {
        Ok(canonical) => canonical,
        Err(message) => {
            drop_watcher(subscription);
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
    let mut wanted: HashMap<PathBuf, Vec<String>> = HashMap::new();
    let mut notes = Vec::new();
    for directory in directories {
        if subscription.closed.load(Ordering::Acquire) {
            return Vec::new();
        }
        match directory_to_watch(&canonical_root, directory) {
            Ok(path) => wanted.entry(path).or_default().push(directory.clone()),
            Err(message) => notes.push(WatchNote {
                directory: directory.clone(),
                message,
            }),
        }
    }
    if wanted.is_empty() {
        drop_watcher(subscription);
        publish(subscription, HashMap::new());
        return notes;
    }

    let previous_paths: HashSet<PathBuf> =
        lock(&subscription.state).watched.keys().cloned().collect();
    let mut watcher_slot = lock(&subscription.watcher);
    let created = watcher_slot.is_none();
    if created {
        let state = Arc::clone(&subscription.state);
        match notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            record(&state, event)
        }) {
            Ok(watcher) => *watcher_slot = Some(watcher),
            Err(_) => {
                publish(subscription, HashMap::new());
                notes.extend(wanted.into_values().flatten().map(|directory| WatchNote {
                    directory,
                    message: UNAVAILABLE.into(),
                }));
                return notes;
            }
        }
    }
    let watcher = watcher_slot.as_mut().unwrap();
    if !created {
        for removed in &previous_paths {
            if !wanted.contains_key(removed) {
                let _ = watcher.unwatch(removed);
            }
        }
    }
    let mut failed = Vec::new();
    for path in wanted.keys() {
        if (created || !previous_paths.contains(path))
            && watcher
                .watch(path, notify::RecursiveMode::NonRecursive)
                .is_err()
        {
            failed.push(path.clone());
        }
    }
    for path in failed {
        if let Some(ids) = wanted.remove(&path) {
            notes.extend(ids.into_iter().map(|directory| WatchNote {
                directory,
                message: CANNOT_WATCH.into(),
            }));
        }
    }
    if wanted.is_empty() {
        watcher_slot.take();
    }
    drop(watcher_slot);
    publish(subscription, wanted);
    notes
}

#[cfg(target_os = "macos")]
fn record(state: &Mutex<State>, event: notify::Result<notify::Event>) {
    let mut state = lock(state);
    match event {
        Err(_) => mark_all(&mut state),
        Ok(event) if event.need_rescan() => mark_all(&mut state),
        // Reading a directory can update its metadata. Listing that again would loop.
        Ok(event)
            if matches!(
                event.kind,
                notify::EventKind::Access(_)
                    | notify::EventKind::Modify(notify::event::ModifyKind::Metadata(_))
            ) => {}
        Ok(event) => {
            let mut directories = Vec::new();
            for path in &event.paths {
                directories.extend(owners(&state, path));
            }
            directories.sort();
            directories.dedup();
            let due = Instant::now() + WINDOW;
            for directory in directories {
                state.due.entry(directory).or_insert(due);
            }
        }
    }
}

#[cfg(target_os = "macos")]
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

#[cfg(target_os = "macos")]
fn mark_all(state: &mut State) {
    let mut directories: Vec<_> = state.watched.values().flatten().cloned().collect();
    directories.sort();
    directories.dedup();
    let due = Instant::now() + WINDOW;
    for directory in directories {
        state.due.entry(directory).or_insert(due);
    }
}

fn drop_watcher(subscription: &Subscription) {
    #[cfg(target_os = "macos")]
    {
        lock(&subscription.watcher).take();
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = subscription;
    }
}
