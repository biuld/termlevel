//! Backend arming and event-dispatch routines for `files::file_watch`.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use tokio::sync::Notify;

use crate::fs_watch::{EventQueue, FileIdentity, WatchEvent, WatchEventKind, lock};

use super::super::path;
use super::resolve::{
    FileSnapshot, ParentWatchTarget, resolve_group_target, resolve_standalone_target,
};
use super::{State, Subscription, clear_watchers, publish};

fn push_unique(map: &mut HashMap<PathBuf, Vec<String>>, key: PathBuf, id: &str) {
    let list = map.entry(key).or_default();
    if !list.iter().any(|existing| existing == id) {
        list.push(id.to_owned());
    }
}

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

pub(super) fn arm(subscription: &Subscription, root: &str, paths: &[String]) {
    let canonical_root = if root.is_empty() {
        None
    } else {
        match path::canonical_root(root) {
            Ok(canonical) => Some(canonical),
            Err(_) => {
                clear_watchers(subscription);
                publish(subscription, HashMap::new(), HashMap::new(), HashMap::new());
                return;
            }
        }
    };

    #[cfg(target_os = "macos")]
    if let Some(root_dir) = &canonical_root {
        arm_group_macos(subscription, root_dir, paths);
        return;
    } else {
        lock(&subscription.root_watcher).clear();
    }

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
            let parent_id = std::fs::metadata(&parent)
                .ok()
                .map(|meta| crate::fs_watch::file_identity(&meta));
            wanted_paths.entry(parent.clone()).or_insert(parent_id);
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
    let rearm_notify = Arc::clone(&subscription.rearm_notify);
    match lock(&subscription.watcher).sync(&wanted_paths, move || {
        Box::new(move |event| record_path(&state, &queue, &rearm_notify, event))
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

#[cfg(target_os = "macos")]
fn arm_group_macos(subscription: &Subscription, root_dir: &std::path::Path, paths: &[String]) {
    lock(&subscription.watcher).clear();
    if paths.is_empty() {
        lock(&subscription.root_watcher).clear();
        publish(subscription, HashMap::new(), HashMap::new(), HashMap::new());
        return;
    }

    let mut wanted_files: HashMap<PathBuf, Vec<String>> = HashMap::new();
    let mut snapshots: HashMap<String, FileSnapshot> = HashMap::new();
    for entry in paths {
        if subscription.closed.load(Ordering::Acquire) {
            return;
        }
        let Some(target) = resolve_group_target(root_dir, entry) else {
            continue;
        };
        if let Some((file, _, snapshot)) = target.file {
            push_unique(&mut wanted_files, file, entry);
            snapshots.insert(entry.clone(), snapshot);
        } else {
            push_unique(&mut wanted_files, target.target_path, entry);
            snapshots.insert(entry.clone(), FileSnapshot::missing());
        }
        if let Some(link) = target.link_path {
            push_unique(&mut wanted_files, link, entry);
        }
    }

    if wanted_files.is_empty() {
        lock(&subscription.root_watcher).clear();
        publish(subscription, HashMap::new(), HashMap::new(), HashMap::new());
        return;
    }

    let state = Arc::clone(&subscription.state);
    let queue = Arc::clone(&subscription.queue);
    if lock(&subscription.root_watcher)
        .watch_root(root_dir, move || {
            Box::new(move |batch| record_macos(&state, &queue, batch))
        })
        .is_err()
    {
        publish(subscription, HashMap::new(), HashMap::new(), HashMap::new());
        return;
    }
    publish(subscription, wanted_files, HashMap::new(), snapshots);
}

#[cfg(target_os = "macos")]
fn record_macos(state: &Mutex<State>, queue: &EventQueue, batch: &[WatchEvent]) {
    let ids = {
        let mut state = lock(state);
        let mut matched = Vec::new();
        let mut rescan = false;
        for event in batch {
            if event.need_rescan() {
                rescan = true;
                break;
            }
            let metadata_only = matches!(event.kind, WatchEventKind::Metadata);
            for path in &event.paths {
                let Some(ids) = state.watched_files.get(path).cloned() else {
                    continue;
                };
                let current = FileSnapshot::probe(path);
                for id in ids {
                    if metadata_only && state.snapshots.get(&id) == Some(&current) {
                        continue;
                    }
                    state.snapshots.insert(id.clone(), current.clone());
                    matched.push(id);
                }
            }
        }
        if rescan {
            mark_all(&mut state)
        } else {
            matched.sort();
            matched.dedup();
            matched
        }
    };
    if !ids.is_empty() {
        queue.mark(ids);
    }
}

fn record_path(state: &Mutex<State>, queue: &EventQueue, rearm_notify: &Notify, event: WatchEvent) {
    let (ids, should_rearm) = {
        let mut state = lock(state);
        if event.need_rescan() {
            (mark_all(&mut state), true)
        } else {
            let metadata_only = matches!(event.kind, WatchEventKind::Metadata);
            let structural = event.is_structural() || event.watch_retired;
            let mut matched = Vec::new();
            let mut rearm = false;
            for path in &event.paths {
                if let Some(ids) = state.watched_files.get(path).cloned() {
                    let current = FileSnapshot::probe(path);
                    for id in ids {
                        let prev = state.snapshots.get(&id);
                        if metadata_only && prev == Some(&current) {
                            continue;
                        }
                        let identity_changed =
                            prev.is_none_or(|old| old.identity != current.identity);
                        state.snapshots.insert(id.clone(), current.clone());
                        matched.push(id);
                        if structural || identity_changed {
                            rearm = true;
                        }
                    }
                } else if let Some(targets) = state.watched_parents.get(path).cloned() {
                    if metadata_only {
                        continue;
                    }
                    if event.watch_retired {
                        rearm = true;
                    }
                    for target in targets {
                        let current = FileSnapshot::probe(target.probe_path());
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
                } else if !metadata_only
                    && let Some(parent) = path.parent()
                    && let Some(targets) = state.watched_parents.get(parent).cloned()
                {
                    for target in targets {
                        let is_target = target.target_path == *path
                            || target.link_path.as_deref() == Some(path.as_path());
                        if !is_target {
                            continue;
                        }
                        let current = FileSnapshot::probe(target.probe_path());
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
            (matched, rearm)
        }
    };
    if should_rearm {
        rearm_notify.notify_one();
    }
    if !ids.is_empty() {
        queue.mark(ids);
    }
}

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
