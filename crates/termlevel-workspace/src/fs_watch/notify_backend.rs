//! Non-recursive Linux (`inotify`) and Windows (`ReadDirectoryChangesW`) backend
//! built on `notify::RecommendedWatcher`.

use std::path::Path;

use notify::{
    Watcher,
    event::{CreateKind, ModifyKind, RemoveKind},
};

use super::{WatchEvent, WatchEventKind};

pub(super) struct OsBackend {
    watcher: notify::RecommendedWatcher,
}

impl OsBackend {
    pub(super) fn new<F>(on_event: F) -> Result<Self, String>
    where
        F: Fn(WatchEvent) + Send + Sync + 'static,
    {
        let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Some(event) = translate_event(res) {
                on_event(event);
            }
        })
        .map_err(|err| format_watch_error(&err))?;
        Ok(Self { watcher })
    }

    pub(super) fn watch(&mut self, path: &Path) -> Result<(), String> {
        self.watcher
            .watch(path, notify::RecursiveMode::NonRecursive)
            .map_err(|err| format_watch_error(&err))
    }

    pub(super) fn unwatch(&mut self, path: &Path) {
        let _ = self.watcher.unwatch(path);
    }
}

fn translate_event(res: notify::Result<notify::Event>) -> Option<WatchEvent> {
    match res {
        Err(err) => Some(WatchEvent {
            kind: WatchEventKind::Error(format_watch_error(&err)),
            paths: Vec::new(),
            watch_retired: false,
        }),
        Ok(ev) if ev.need_rescan() => Some(WatchEvent {
            kind: WatchEventKind::Rescan,
            paths: ev.paths,
            watch_retired: false,
        }),
        Ok(ev) => {
            let kind = match ev.kind {
                notify::EventKind::Access(_) => return None,
                notify::EventKind::Modify(ModifyKind::Metadata(_)) => WatchEventKind::Metadata,
                notify::EventKind::Create(CreateKind::Folder) => {
                    WatchEventKind::Create { is_dir: true }
                }
                notify::EventKind::Create(_) => WatchEventKind::Create { is_dir: false },
                notify::EventKind::Remove(RemoveKind::Folder) => {
                    WatchEventKind::Remove { is_dir: true }
                }
                notify::EventKind::Remove(_) => WatchEventKind::Remove { is_dir: false },
                notify::EventKind::Modify(ModifyKind::Name(_)) => WatchEventKind::Rename,
                notify::EventKind::Modify(_) | notify::EventKind::Any => WatchEventKind::Modified,
                notify::EventKind::Other => return None,
            };
            Some(WatchEvent {
                kind,
                paths: ev.paths,
                watch_retired: false,
            })
        }
    }
}

fn format_watch_error(error: &notify::Error) -> String {
    match &error.kind {
        notify::ErrorKind::MaxFilesWatch => {
            "System watch limit reached (inotify). Increase fs.inotify.max_user_watches or use Refresh.".into()
        }
        notify::ErrorKind::Io(io_err) => {
            let msg = io_err.to_string();
            let lower = msg.to_ascii_lowercase();
            if lower.contains("no space left") || io_err.raw_os_error() == Some(28) {
                "System watch limit reached (inotify). Increase fs.inotify.max_user_watches or use Refresh.".into()
            } else if lower.contains("too many open files") {
                "Too many open file descriptors for watching. Use Refresh.".into()
            } else {
                msg
            }
        }
        _ => error.to_string(),
    }
}
