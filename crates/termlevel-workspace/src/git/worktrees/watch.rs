//! Non-recursive `.git/worktrees` and worktree gitdir watch built on
//! `crate::fs_watch`.
//!
//! Watching `<common_dir>`, `<common_dir>/worktrees`, and each linked
//! worktree's gitdir under `<common_dir>/worktrees/<name>` detects dynamic
//! worktree creation/removal, commits (`HEAD`), staging (`index`), and
//! in-progress operations (`MERGE_HEAD` / `rebase-*`) without recursively
//! watching worktree source directories.

use super::super::*;
use super::list::resolve_repo_dirs;
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use crate::fs_watch::{self, FileIdentity, WatchEvent, WatchEventKind};
use crate::fs_watch::{EventQueue, PathWatcher, SlotRegistry, lock};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use tokio::sync::Notify;

const COALESCE_WINDOW: Duration = Duration::from_millis(150);
const MAX_WATCHED_WORKTREE_GITDIRS: usize = 32;
const EVENT_TOKEN: &str = "worktrees";

static SLOTS: SlotRegistry<Subscription> = SlotRegistry::new();

struct State {
    root: String,
    common_dir: Option<PathBuf>,
    watched: HashSet<PathBuf>,
    rearm_epoch: u64,
}

struct Subscription {
    closed: AtomicBool,
    install_lock: Mutex<()>,
    state: Arc<Mutex<State>>,
    queue: Arc<EventQueue>,
    watcher: Mutex<PathWatcher>,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    rearm_notify: Arc<Notify>,
}

pub fn open() -> u32 {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    let rearm_notify = Arc::new(Notify::new());
    let sub = Arc::new(Subscription {
        closed: AtomicBool::new(false),
        install_lock: Mutex::new(()),
        state: Arc::new(Mutex::new(State {
            root: String::new(),
            common_dir: None,
            watched: HashSet::new(),
            rearm_epoch: 0,
        })),
        queue: Arc::new(EventQueue::new(COALESCE_WINDOW)),
        watcher: Mutex::new(PathWatcher::default()),
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        rearm_notify: Arc::clone(&rearm_notify),
    });

    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    {
        let weak = Arc::downgrade(&sub);
        crate::runtime::runtime().spawn(async move {
            loop {
                rearm_notify.notified().await;
                tokio::time::sleep(COALESCE_WINDOW).await;
                let Some(sub) = weak.upgrade() else {
                    break;
                };
                if sub.closed.load(Ordering::Acquire) {
                    break;
                }
                let sub_clone = Arc::clone(&sub);
                let _ = crate::runtime::spawn_blocking(move || {
                    rearm_watched_dirs(&sub_clone);
                })
                .await;
            }
        });
    }

    SLOTS.insert(sub)
}

pub async fn set(id: u32, root: String) -> Result<(), String> {
    let Some(sub) = SLOTS.get(id) else {
        return Ok(());
    };
    crate::runtime::spawn_blocking(move || install(&sub, root))
        .await
        .map_err(|_| "Worktree watch task failed.".to_string())?
}

pub async fn next(id: u32) -> Vec<String> {
    let Some(sub) = SLOTS.get(id) else {
        return Vec::new();
    };
    sub.queue.next().await
}

pub fn close(id: u32) {
    if let Some(sub) = SLOTS.remove(id) {
        sub.closed.store(true, Ordering::Release);
        sub.queue.close();
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        sub.rearm_notify.notify_one();
        let _guard = lock(&sub.install_lock);
        lock(&sub.watcher).clear();
        lock(&sub.state).watched.clear();
    }
}

fn install(sub: &Arc<Subscription>, root: String) -> Result<(), String> {
    if sub.closed.load(Ordering::Acquire) {
        return Ok(());
    }
    let common_dir = resolve_common_dir(&root);
    let _guard = lock(&sub.install_lock);
    if sub.closed.load(Ordering::Acquire) {
        return Ok(());
    }
    {
        let mut state = lock(&sub.state);
        if state.root == root && state.common_dir == common_dir {
            // Re-sync in case new worktree gitdirs appeared while set was called again.
        } else {
            state.root = root;
            state.common_dir = common_dir;
            state.rearm_epoch = state.rearm_epoch.wrapping_add(1);
        }
    }
    sync_watcher(sub);
    Ok(())
}

fn resolve_common_dir(root: &str) -> Option<PathBuf> {
    if root.trim().is_empty() {
        return None;
    }
    let git = git_path().ok()?;
    let resolved = resolve_root(root).ok()?;
    resolve_repo_dirs(&git, &resolved)
        .ok()
        .flatten()
        .map(|(_, common_dir)| common_dir)
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn rearm_watched_dirs(sub: &Arc<Subscription>) {
    let _guard = lock(&sub.install_lock);
    if sub.closed.load(Ordering::Acquire) {
        return;
    }
    sync_watcher(sub);
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
fn sync_watcher(_sub: &Arc<Subscription>) {}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn sync_watcher(sub: &Arc<Subscription>) {
    let common_dir = lock(&sub.state).common_dir.clone();
    let Some(common_dir) = common_dir else {
        lock(&sub.watcher).clear();
        lock(&sub.state).watched.clear();
        return;
    };

    let targets = collect_watch_targets(&common_dir);
    let wanted_set: HashSet<PathBuf> = targets.iter().cloned().collect();
    if lock(&sub.state).watched == wanted_set && !wanted_set.is_empty() {
        return;
    }

    let wanted: HashMap<PathBuf, Option<FileIdentity>> = targets
        .into_iter()
        .map(|path| {
            let id = std::fs::metadata(&path)
                .ok()
                .map(|meta| fs_watch::file_identity(&meta));
            (path, id)
        })
        .collect();

    let queue = Arc::clone(&sub.queue);
    let rearm_notify = Arc::clone(&sub.rearm_notify);
    let common_for_cb = common_dir.clone();
    let worktrees_dir = common_dir.join("worktrees");

    let mut watcher = lock(&sub.watcher);
    let _ = watcher.sync(&wanted, move || {
        let queue = Arc::clone(&queue);
        let rearm_notify = Arc::clone(&rearm_notify);
        let common_for_cb = common_for_cb.clone();
        let worktrees_dir = worktrees_dir.clone();
        Box::new(move |event: WatchEvent| {
            if !is_relevant_event(&event, &common_for_cb, &worktrees_dir) {
                return;
            }
            if needs_rearm(&event, &common_for_cb, &worktrees_dir) {
                rearm_notify.notify_one();
            }
            queue.mark(vec![EVENT_TOKEN.to_string()]);
        })
    });
    lock(&sub.state).watched = wanted_set;
}

fn collect_watch_targets(common_dir: &Path) -> Vec<PathBuf> {
    let mut targets = Vec::new();
    if !common_dir.is_dir() {
        return targets;
    }
    targets.push(common_dir.to_path_buf());
    let worktrees_dir = common_dir.join("worktrees");
    if worktrees_dir.is_dir() {
        targets.push(worktrees_dir.clone());
        if let Ok(entries) = std::fs::read_dir(&worktrees_dir) {
            let mut children: Vec<PathBuf> = entries
                .flatten()
                .filter_map(|entry| {
                    let kind = entry.file_type().ok()?;
                    kind.is_dir().then(|| entry.path())
                })
                .collect();
            children.sort();
            children.truncate(MAX_WATCHED_WORKTREE_GITDIRS);
            targets.extend(children);
        }
    }
    targets
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn is_relevant_event(event: &WatchEvent, common_dir: &Path, worktrees_dir: &Path) -> bool {
    match event.kind {
        WatchEventKind::Metadata => false,
        WatchEventKind::Rescan | WatchEventKind::Error(_) => true,
        _ => {
            if event.paths.is_empty() {
                return true;
            }
            event.paths.iter().any(|path| {
                if path == common_dir || path == worktrees_dir || path.starts_with(worktrees_dir) {
                    return true;
                }
                path.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|name| {
                        matches!(
                            name,
                            "worktrees"
                                | "HEAD"
                                | "index"
                                | "MERGE_HEAD"
                                | "CHERRY_PICK_HEAD"
                                | "REVERT_HEAD"
                                | "BISECT_LOG"
                                | "rebase-merge"
                                | "rebase-apply"
                                | "packed-refs"
                        )
                    })
            })
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn needs_rearm(event: &WatchEvent, common_dir: &Path, worktrees_dir: &Path) -> bool {
    match event.kind {
        WatchEventKind::Create { .. }
        | WatchEventKind::Remove { .. }
        | WatchEventKind::Rename
        | WatchEventKind::Rescan => {
            event.paths.is_empty()
                || event.paths.iter().any(|p| {
                    p == common_dir || p == worktrees_dir || p.parent() == Some(worktrees_dir)
                })
        }
        _ => false,
    }
}
