//! macOS FSEvents routing for `files::watch`: maps recursive workspace root
//! events onto expanded tree directories and Git-relevant refresh signals.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use crate::fs_watch::{EventQueue, WatchEvent, WatchEventKind, lock};

use super::super::{WatchNote, path};
use super::{GIT_REFRESH_MARKER, State, Subscription, UNAVAILABLE, all_directories, publish};

pub(super) fn arm(
    subscription: &Subscription,
    root: &str,
    directories: &[String],
) -> Vec<WatchNote> {
    let canonical_root = match path::canonical_root(root) {
        Ok(canonical) => canonical,
        Err(message) => {
            lock(&subscription.watcher).clear();
            lock(&subscription.state).canonical_root = None;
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
        match path::resolve_within_root(&canonical_root, directory, "The folder is unavailable.") {
            Ok((resolved, meta)) if meta.is_dir() => {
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
    if lock(&subscription.watcher)
        .watch_root(&canonical_root, move || {
            Box::new(move |batch| record(&state, &queue, batch))
        })
        .is_err()
    {
        lock(&subscription.state).canonical_root = None;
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

    lock(&subscription.state).canonical_root = Some(canonical_root);
    publish(subscription, wanted_ids);
    notes
}

fn record(state: &Mutex<State>, queue: &EventQueue, batch: &[WatchEvent]) {
    let ids = {
        let state = lock(state);
        let mut out = Vec::new();
        let mut git_dirty = false;
        let mut rescan = false;

        for event in batch {
            if event.need_rescan() {
                rescan = true;
                break;
            }
            if matches!(event.kind, WatchEventKind::Metadata) {
                continue;
            }
            let structural = matches!(
                event.kind,
                WatchEventKind::Create { .. }
                    | WatchEventKind::Remove { .. }
                    | WatchEventKind::Rename
            );
            for path in &event.paths {
                let mut matched_dir = false;
                if structural {
                    if let Some(parent) = path.parent()
                        && let Some(ids) = state.watched.get(parent)
                    {
                        out.extend(ids.iter().cloned());
                        matched_dir = true;
                    }
                    if let Some(ids) = state.watched.get(path) {
                        out.extend(ids.iter().cloned());
                        matched_dir = true;
                    }
                } else if let Some(ids) = state.watched.get(path) {
                    out.extend(ids.iter().cloned());
                    matched_dir = true;
                } else if path.file_name().is_some_and(|n| n == ".gitignore")
                    && let Some(parent) = path.parent()
                    && let Some(ids) = state.watched.get(parent)
                {
                    out.extend(ids.iter().cloned());
                    matched_dir = true;
                }

                if !matched_dir
                    && let Some(root) = &state.canonical_root
                    && let Ok(rel) = path.strip_prefix(root)
                    && is_git_relevant(rel)
                {
                    git_dirty = true;
                }
            }
        }

        if rescan {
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
        }
    };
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
