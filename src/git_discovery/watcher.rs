use super::*;
use notify::{
    EventKind, RecommendedWatcher, RecursiveMode, Watcher,
    event::{CreateKind, ModifyKind, RemoveKind},
};
use std::collections::HashSet;

pub(super) struct Watches {
    watcher: RecommendedWatcher,
    known: Arc<Mutex<HashSet<PathBuf>>>,
}

impl Watches {
    /// Incrementally synchronizes watched directories while keeping the
    /// underlying OS watcher alive across scans.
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
        if paths.len() > 1024 {
            return Err(
                "Too many directories to watch. Use Rescan to discover newly created repositories."
                    .into(),
            );
        }
        let wanted: HashSet<PathBuf> = paths.into_iter().collect();
        if let Some(existing) = slot.as_mut() {
            let current = lock_unpoison(&existing.known).clone();
            if current == wanted {
                return Ok(());
            }
            for removed in current.difference(&wanted) {
                let _ = existing.watcher.unwatch(removed);
            }
            for added in wanted.difference(&current) {
                if added.is_dir() {
                    existing
                        .watcher
                        .watch(added, RecursiveMode::NonRecursive)
                        .map_err(|error| {
                            format!("Cannot watch {}: {error}. Use Rescan.", added.display())
                        })?;
                }
            }
            *lock_unpoison(&existing.known) = wanted;
            return Ok(());
        }

        let known = Arc::new(Mutex::new(wanted.clone()));
        let callback_known = known.clone();
        let weak = Arc::downgrade(scope);
        let mut watcher =
            notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                let structural = event.as_ref().is_ok_and(|event| match event.kind {
                    EventKind::Create(CreateKind::Folder)
                    | EventKind::Remove(RemoveKind::Folder) => true,
                    EventKind::Modify(ModifyKind::Data(_)) => {
                        let known = lock_unpoison(&callback_known);
                        event.paths.iter().any(|path| {
                            known.contains(path) || path.file_name().is_some_and(|n| n == ".git")
                        })
                    }
                    EventKind::Modify(ModifyKind::Name(_)) => {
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
            .map_err(|error| format!("Repository watching is unavailable: {error}. Use Rescan."))?;
        for path in &wanted {
            if path.is_dir() {
                watcher
                    .watch(path, RecursiveMode::NonRecursive)
                    .map_err(|error| {
                        format!("Cannot watch {}: {error}. Use Rescan.", path.display())
                    })?;
            }
        }
        *slot = Some(Self { watcher, known });
        Ok(())
    }
}
