//! macOS FSEvents routing for `files::watch`: maps recursive workspace root
//! events onto expanded tree directories and Git-relevant refresh signals.
//!
//! Treats FSEvents flags as path-dirty hints rather than authoritative semantic
//! kinds: each watched expanded directory caches its known direct child names so
//! APFS clones, hardlinks, and coalesced `Modified`/`Metadata` events on unknown
//! or vanished entries still refresh their parent directory.

use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use tokio::sync::Notify;

use crate::fs_watch::{EventQueue, WatchEvent, WatchEventKind, lock};

use super::super::{WatchNote, path};
use super::{GIT_REFRESH_MARKER, State, Subscription, UNAVAILABLE, all_directories, publish};

const MAX_KNOWN_CHILDREN: usize = 10_000;

fn snapshot_children(dir: &Path) -> Option<HashSet<OsString>> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut names = HashSet::new();
    for entry in entries {
        let Ok(entry) = entry else {
            continue;
        };
        names.insert(entry.file_name());
        if names.len() > MAX_KNOWN_CHILDREN {
            return None;
        }
    }
    Some(names)
}

pub(super) fn rearm_if_needed(subscription: &Subscription) {
    let _guard = lock(&subscription.install_lock);
    if subscription.closed.load(Ordering::Acquire) {
        lock(&subscription.watcher).clear();
        return;
    }
    let (root, directories, start_epoch, prev_watched) = {
        let state = lock(&subscription.state);
        if state.armed_epoch == state.rearm_epoch || state.request.is_empty() {
            return;
        }
        let prev: HashSet<String> = state.watched.values().flatten().cloned().collect();
        (
            state.root.clone(),
            state.directories.clone(),
            state.rearm_epoch,
            prev,
        )
    };
    let notes = arm(subscription, &root, &directories);
    if subscription.closed.load(Ordering::Acquire) {
        lock(&subscription.watcher).clear();
        return;
    }
    let newly_attached = {
        let mut state = lock(&subscription.state);
        state.armed_epoch = start_epoch;
        state.has_unattached = !notes.is_empty();
        state.failures = notes;
        let mut attached: Vec<String> = state
            .watched
            .values()
            .flatten()
            .filter(|dir| !prev_watched.contains(*dir))
            .cloned()
            .collect();
        attached.sort();
        attached.dedup();
        attached
    };
    if !newly_attached.is_empty() {
        subscription.queue.mark(newly_attached);
    }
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
            {
                let mut state = lock(&subscription.state);
                state.canonical_root = None;
                state.known_children.clear();
                state.pending_dirs.clear();
            }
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
    let mut known_children: HashMap<PathBuf, Option<HashSet<OsString>>> = HashMap::new();
    let mut pending_dirs: Vec<PathBuf> = Vec::new();
    let mut notes = Vec::new();
    for directory in directories {
        if subscription.closed.load(Ordering::Acquire) {
            return Vec::new();
        }
        match path::resolve_within_root(&canonical_root, directory, "The folder is unavailable.") {
            Ok((resolved, meta)) if meta.is_dir() => {
                // Canonicalize so APFS case/Unicode normalization matches FSEvents paths.
                let canonical = resolved.canonicalize().unwrap_or(resolved);
                known_children
                    .entry(canonical.clone())
                    .or_insert_with(|| snapshot_children(&canonical));
                wanted_ids
                    .entry(canonical)
                    .or_default()
                    .push(directory.clone());
            }
            Ok(_) => notes.push(WatchNote {
                directory: directory.clone(),
                message: "The path is not a folder.".into(),
            }),
            Err(message) => {
                if !directory.is_empty() && !directory.contains('\0') {
                    let expected = canonical_root.join(directory);
                    if path::within(&canonical_root, &expected) {
                        pending_dirs.push(expected);
                    }
                }
                notes.push(WatchNote {
                    directory: directory.clone(),
                    message,
                });
            }
        }
    }

    let state = Arc::clone(&subscription.state);
    let queue = Arc::clone(&subscription.queue);
    let rearm_notify = Arc::clone(&subscription.rearm_notify);
    if lock(&subscription.watcher)
        .watch_root(&canonical_root, move || {
            Box::new(move |batch| record(&state, &queue, &rearm_notify, batch))
        })
        .is_err()
    {
        {
            let mut state = lock(&subscription.state);
            state.canonical_root = None;
            state.known_children.clear();
            state.pending_dirs.clear();
        }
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
        return notes;
    }

    {
        let mut state = lock(&subscription.state);
        state.canonical_root = Some(canonical_root);
        state.known_children = known_children;
        state.pending_dirs = pending_dirs;
    }
    publish(subscription, wanted_ids);
    notes
}

fn record(state: &Mutex<State>, queue: &EventQueue, rearm_notify: &Notify, batch: &[WatchEvent]) {
    let (ids, should_rearm) = {
        let mut state = lock(state);
        let mut out = Vec::new();
        let mut git_dirty = false;
        let mut rescan = false;
        let mut rearm = false;

        for event in batch {
            if event.need_rescan() {
                rescan = true;
                rearm = true;
                break;
            }
            let metadata_only = matches!(event.kind, WatchEventKind::Metadata);
            let structural = matches!(
                event.kind,
                WatchEventKind::Create { .. }
                    | WatchEventKind::Remove { .. }
                    | WatchEventKind::Rename
            );
            for path in &event.paths {
                if !state.pending_dirs.is_empty()
                    && state
                        .pending_dirs
                        .iter()
                        .any(|pending| path == pending || pending.starts_with(path))
                {
                    rearm = true;
                }
                let mut matched_dir = false;
                if let Some(ids) = state.watched.get(path) {
                    out.extend(ids.iter().cloned());
                    matched_dir = true;
                }
                if let Some(parent) = path.parent()
                    && let Some(ids) = state.watched.get(parent).cloned()
                {
                    let name = path.file_name();
                    if structural {
                        out.extend(ids);
                        matched_dir = true;
                        if let Some(name) = name
                            && let Some(Some(known)) = state.known_children.get_mut(parent)
                        {
                            if std::fs::symlink_metadata(path).is_ok() {
                                known.insert(name.to_os_string());
                            } else {
                                known.remove(name);
                            }
                        }
                    } else if !metadata_only && name.is_some_and(|n| n == ".gitignore") {
                        out.extend(ids);
                        matched_dir = true;
                    } else if let Some(name) = name {
                        match state.known_children.get_mut(parent) {
                            Some(Some(known)) => {
                                let exists = std::fs::symlink_metadata(path).is_ok();
                                let was_known = known.contains(name);
                                if exists != was_known {
                                    if exists {
                                        known.insert(name.to_os_string());
                                    } else {
                                        known.remove(name);
                                    }
                                    out.extend(ids);
                                    matched_dir = true;
                                }
                            }
                            Some(None) if !metadata_only => {
                                out.extend(ids);
                                matched_dir = true;
                            }
                            _ => {}
                        }
                    }
                }

                if !matched_dir
                    && !metadata_only
                    && let Some(root) = &state.canonical_root
                    && let Ok(rel) = path.strip_prefix(root)
                    && is_git_relevant(rel)
                {
                    git_dirty = true;
                }
            }
        }

        if rearm {
            state.rearm_epoch = state.rearm_epoch.wrapping_add(1);
        }

        let ids = if rescan {
            let mut all = all_directories(&state);
            all.push(GIT_REFRESH_MARKER.to_owned());
            all
        } else {
            if git_dirty && out.is_empty() {
                out.push(GIT_REFRESH_MARKER.to_owned());
            }
            out.sort();
            out.dedup();
            out
        };
        (ids, rearm)
    };
    if should_rearm {
        rearm_notify.notify_one();
    }
    queue.mark(ids);
}

fn is_git_relevant(relative: &Path) -> bool {
    let mut comps = relative.components();
    let Some(first) = comps.next() else {
        return false;
    };
    if first.as_os_str() == ".git" {
        let Some(second) = comps.next() else {
            return false;
        };
        if relative.extension().is_some_and(|ext| ext == "lock") {
            return false;
        }
        return matches!(
            second.as_os_str().to_str(),
            Some(
                "HEAD"
                    | "index"
                    | "packed-refs"
                    | "config"
                    | "MERGE_HEAD"
                    | "CHERRY_PICK_HEAD"
                    | "REVERT_HEAD"
                    | "FETCH_HEAD"
                    | "ORIG_HEAD"
                    | "BISECT_LOG"
                    | "refs"
                    | "rebase-merge"
                    | "rebase-apply"
                    | "worktrees"
            )
        );
    }

    if relative.file_name().is_some_and(|n| n == ".DS_Store") {
        return false;
    }

    for comp in relative.components() {
        if matches!(
            comp.as_os_str().to_str(),
            Some(
                "target"
                    | "node_modules"
                    | ".nsh"
                    | ".next"
                    | ".nuxt"
                    | ".turbo"
                    | ".cache"
                    | "__pycache__"
                    | ".pytest_cache"
                    | ".mypy_cache"
                    | ".venv"
                    | "venv"
                    | ".gradle"
                    | "DerivedData"
                    | "Pods"
                    | ".parcel-cache"
                    | ".svelte-kit"
                    | ".angular"
                    | ".dart_tool"
            )
        ) {
            return false;
        }
    }
    true
}
