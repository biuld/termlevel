//! Non-recursive directory watching for Linux (`inotify`) and Windows
//! (`ReadDirectoryChangesW`) backed by `crate::fs_watch::PathWatcher`.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use tokio::sync::Notify;

use crate::fs_watch::{self, EventQueue, FileIdentity, WatchEvent, WatchEventKind, lock};

use super::super::{WatchNote, path};
use super::{State, Subscription, UNAVAILABLE, all_directories, publish};

const CANNOT_WATCH: &str = "This folder cannot be watched.";

pub(super) fn rearm_if_needed(subscription: &Subscription) {
    let _guard = lock(&subscription.install_lock);
    if subscription.closed.load(Ordering::Acquire) {
        lock(&subscription.watcher).clear();
        return;
    }
    let (root, directories, start_epoch) = {
        let state = lock(&subscription.state);
        if state.armed_epoch == state.rearm_epoch || state.request.is_empty() {
            return;
        }
        (
            state.root.clone(),
            state.directories.clone(),
            state.rearm_epoch,
        )
    };
    let notes = arm(subscription, &root, &directories);
    if subscription.closed.load(Ordering::Acquire) {
        lock(&subscription.watcher).clear();
        return;
    }
    let mut state = lock(&subscription.state);
    state.armed_epoch = start_epoch;
    state.has_unattached = !notes.is_empty();
    state.failures = notes;
}

pub(super) fn arm(
    subscription: &Subscription,
    root: &str,
    directories: &[String],
) -> Vec<WatchNote> {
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
    let mut wanted_paths: HashMap<PathBuf, Option<FileIdentity>> = HashMap::new();
    let mut notes = Vec::new();
    for directory in directories {
        if subscription.closed.load(Ordering::Acquire) {
            return Vec::new();
        }
        match path::resolve_within_root(&canonical_root, directory, "The folder is unavailable.") {
            Ok((resolved, meta)) if meta.is_dir() => {
                wanted_paths.insert(resolved.clone(), Some(fs_watch::file_identity(&meta)));
                wanted_ids
                    .entry(resolved)
                    .or_default()
                    .push(directory.clone());
            }
            Ok(_) => notes.push(WatchNote {
                directory: directory.clone(),
                message: "The path is not a folder.".into(),
            }),
            Err(message) => notes.push(WatchNote {
                directory: directory.clone(),
                message,
            }),
        }
    }
    let state = Arc::clone(&subscription.state);
    let queue = Arc::clone(&subscription.queue);
    let rearm_notify = Arc::clone(&subscription.rearm_notify);
    let sync_result = lock(&subscription.watcher).sync(&wanted_paths, move || {
        Box::new(move |event| record(&state, &queue, &rearm_notify, event))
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

fn record(state: &Mutex<State>, queue: &EventQueue, rearm_notify: &Notify, event: WatchEvent) {
    let (ids, should_rearm) = {
        let mut state = lock(state);
        if event.need_rescan() {
            state.rearm_epoch = state.rearm_epoch.wrapping_add(1);
            (all_directories(&state), true)
        } else if matches!(event.kind, WatchEventKind::Metadata) {
            return;
        } else {
            let mut directories = Vec::new();
            let mut rearm = false;
            for path in &event.paths {
                if event.watch_retired && state.watched.contains_key(path) {
                    rearm = true;
                }
                let mut current = Some(path.as_path());
                while let Some(candidate) = current {
                    if let Some(ids) = state.watched.get(candidate) {
                        directories.extend(ids.iter().cloned());
                        break;
                    }
                    current = candidate.parent();
                }
            }
            if !directories.is_empty() && state.has_unattached {
                rearm = true;
            }
            if rearm {
                state.rearm_epoch = state.rearm_epoch.wrapping_add(1);
            }
            directories.sort();
            directories.dedup();
            (directories, rearm)
        }
    };
    if should_rearm {
        rearm_notify.notify_one();
    }
    queue.mark(ids);
}
