//! Git repository discovery watch strategy built on `crate::fs_watch`.

use super::*;
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use crate::fs_watch::{FileIdentity, PathWatcher};
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use notify::{
    EventKind,
    event::{CreateKind, ModifyKind, RemoveKind},
};
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use std::collections::{HashMap, HashSet};

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
const MAX_WATCHED_DIRS: usize = 512;

pub(super) struct Watches {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    watcher: PathWatcher,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    known: Arc<Mutex<HashSet<PathBuf>>>,
}

impl Watches {
    /// Incrementally synchronizes watched directories while keeping the
    /// underlying OS watcher alive across scans.
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    pub fn sync(
        _slot: &mut Option<Self>,
        _scope: &Arc<Scope>,
        _candidates: &[PathBuf],
    ) -> Result<(), String> {
        Err("Repository watching is unavailable on this platform. Use Rescan.".into())
    }

    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    pub fn sync(
        slot: &mut Option<Self>,
        scope: &Arc<Scope>,
        candidates: &[PathBuf],
    ) -> Result<(), String> {
        let root = crate::git::expand_path(&scope.root);
        let mut paths = candidates.to_vec();
        if let Some(parent) = root.parent() {
            paths.push(parent.to_path_buf());
        }
        for sub in scope.subscribers() {
            for context in lock_unpoison(&sub.contexts).iter() {
                let path = crate::git::expand_path(context);
                paths.push(if path.is_absolute() {
                    path
                } else {
                    root.join(path)
                });
            }
        }
        paths = paths
            .into_iter()
            .map(|path| crate::git::canonical_path(&path))
            .collect();
        paths.sort();
        paths.dedup();
        paths.retain(|path| path.is_dir());
        if paths.len() > MAX_WATCHED_DIRS {
            return Err(
                "Too many directories to watch. Use Rescan to discover newly created repositories."
                    .into(),
            );
        }
        let wanted_set: HashSet<PathBuf> = paths.iter().cloned().collect();
        let wanted: HashMap<PathBuf, Option<FileIdentity>> =
            paths.into_iter().map(|path| (path, None)).collect();

        let watches = slot.get_or_insert_with(|| Self {
            watcher: PathWatcher::default(),
            known: Arc::new(Mutex::new(HashSet::new())),
        });
        if *lock_unpoison(&watches.known) == wanted_set && !wanted_set.is_empty() {
            return Ok(());
        }

        let callback_known = Arc::clone(&watches.known);
        let weak = Arc::downgrade(scope);
        let failed = watches
            .watcher
            .sync(&wanted, move || {
                Box::new(move |event: notify::Result<notify::Event>| {
                    let structural = event.as_ref().is_ok_and(|event| match event.kind {
                        EventKind::Create(CreateKind::Folder)
                        | EventKind::Remove(RemoveKind::Folder) => true,
                        EventKind::Modify(ModifyKind::Data(_))
                        | EventKind::Modify(ModifyKind::Name(_)) => {
                            let known = lock_unpoison(&callback_known);
                            event.paths.iter().any(|path| {
                                known.contains(path)
                                    || path.file_name().is_some_and(|name| name == ".git")
                            })
                        }
                        EventKind::Create(_) | EventKind::Remove(_) => event
                            .paths
                            .iter()
                            .any(|path| path.file_name().is_some_and(|name| name == ".git")),
                        _ => event.need_rescan(),
                    });
                    if (structural || event.is_err())
                        && let Some(scope) = weak.upgrade()
                    {
                        worker::schedule_from_watch(&scope);
                    }
                })
            })
            .map_err(|error| format!("Repository watching is unavailable: {error}. Use Rescan."))?;

        if let Some((path, error)) = failed.into_iter().next() {
            return Err(format!(
                "Cannot watch {}: {error}. Use Rescan.",
                path.display()
            ));
        }
        *lock_unpoison(&watches.known) = wanted_set;
        Ok(())
    }
}
