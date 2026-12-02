#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use std::path::{Path, PathBuf};
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use std::time::UNIX_EPOCH;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use crate::fs_watch::{self, FileIdentity};

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
use super::super::path;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct FileSnapshot {
    pub(super) identity: Option<FileIdentity>,
    pub(super) len: u64,
    pub(super) modified_ns: u128,
}

impl FileSnapshot {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    pub(super) fn from_meta(meta: &std::fs::Metadata) -> Self {
        let modified_ns = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|dur| dur.as_nanos())
            .unwrap_or(0);
        Self {
            identity: Some(fs_watch::file_identity(meta)),
            len: meta.len(),
            modified_ns,
        }
    }

    pub(super) fn missing() -> Self {
        Self {
            identity: None,
            len: 0,
            modified_ns: 0,
        }
    }

    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    pub(super) fn probe(path: &Path) -> Self {
        match std::fs::metadata(path) {
            Ok(meta) if meta.is_file() => Self::from_meta(&meta),
            _ => Self::missing(),
        }
    }

    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    pub(super) fn probe_confined(path: &Path, confined_root: Option<&Path>) -> Self {
        let Some(root) = confined_root else {
            return Self::probe(path);
        };
        let Ok(canonical) = path.canonicalize() else {
            return Self::missing();
        };
        if !path::within(root, &canonical) {
            return Self::missing();
        }
        Self::probe(&canonical)
    }
}

#[derive(Clone, Debug)]
pub(super) struct ParentWatchTarget {
    pub(super) id: String,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    pub(super) target_path: PathBuf,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    pub(super) link_path: Option<PathBuf>,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    pub(super) confined_root: Option<PathBuf>,
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
impl ParentWatchTarget {
    /// Path to `stat` when verifying whether this target changed after a parent event.
    /// Probing `link_path` (when present) follows symlinks so retargeted links are caught too.
    pub(super) fn probe_path(&self) -> &Path {
        self.link_path.as_deref().unwrap_or(&self.target_path)
    }

    pub(super) fn probe(&self) -> FileSnapshot {
        FileSnapshot::probe_confined(self.probe_path(), self.confined_root.as_deref())
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
pub(super) struct ResolvedTarget {
    pub(super) file: Option<(PathBuf, FileIdentity, FileSnapshot)>,
    pub(super) target_path: PathBuf,
    pub(super) link_path: Option<PathBuf>,
    pub(super) parents: Vec<PathBuf>,
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
pub(super) fn resolve_group_target(
    canonical_root: &Path,
    relative: &str,
) -> Option<ResolvedTarget> {
    let mut parents = Vec::new();
    let mut link_path = None;
    match path::resolve_within_root(canonical_root, relative, "The file is unavailable.") {
        Ok((file, meta)) if meta.is_file() => {
            let canonical_file = file.canonicalize().unwrap_or(file);
            if let Some(parent) = canonical_file.parent()
                && path::within(canonical_root, parent)
            {
                parents.push(parent.to_path_buf());
            }
            if let Ok(located) = path::locate_with_root(canonical_root, relative) {
                if located.path != canonical_file {
                    link_path = Some(located.path.clone());
                }
                if let Some(link_parent) = located.path.parent()
                    && path::within(canonical_root, link_parent)
                    && !parents.iter().any(|existing| existing == link_parent)
                {
                    parents.push(link_parent.to_path_buf());
                }
            }
            let snapshot = FileSnapshot::from_meta(&meta);
            return Some(ResolvedTarget {
                target_path: canonical_file.clone(),
                file: Some((canonical_file, fs_watch::file_identity(&meta), snapshot)),
                link_path,
                parents,
            });
        }
        Ok(_) => return None,
        Err(message) if message.contains("leaves this folder") => return None,
        Err(_) => {}
    }
    let rel_path = Path::new(relative);
    let _file_name = rel_path.file_name()?;
    let mut ancestor_rel = rel_path.parent();
    let mut tail: Vec<&std::ffi::OsStr> = Vec::new();
    if let Some(name) = rel_path.file_name() {
        tail.push(name);
    }
    while let Some(dir_rel) = ancestor_rel {
        let rel_str = dir_rel.to_string_lossy();
        if let Ok((resolved_dir, meta)) =
            path::resolve_within_root(canonical_root, &rel_str, "The folder is unavailable.")
            && meta.is_dir()
        {
            let canonical_dir = resolved_dir.canonicalize().unwrap_or(resolved_dir);
            let mut target_path = canonical_dir.clone();
            for part in tail.iter().rev() {
                target_path.push(part);
            }
            if !path::within(canonical_root, &target_path) {
                return None;
            }
            parents.push(canonical_dir);
            return Some(ResolvedTarget {
                file: None,
                target_path,
                link_path: None,
                parents,
            });
        }
        if let Some(name) = dir_rel.file_name() {
            tail.push(name);
        }
        ancestor_rel = dir_rel.parent();
    }
    None
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
pub(super) fn resolve_standalone_target(absolute: &str) -> Option<ResolvedTarget> {
    if let Ok((file, meta)) = path::resolve_absolute_file(absolute) {
        let mut parents = Vec::new();
        let mut link_path = None;
        if let Some(parent) = file.parent() {
            parents.push(parent.to_path_buf());
        }
        let expanded = crate::paths::expand_home(absolute);
        if let Some(link_parent) = expanded.parent()
            && let Ok(canonical_parent) = link_parent.canonicalize()
        {
            if let Some(name) = expanded.file_name() {
                let candidate = canonical_parent.join(name);
                if candidate != file {
                    link_path = Some(candidate);
                }
            }
            if !parents.iter().any(|existing| existing == &canonical_parent) {
                parents.push(canonical_parent);
            }
        }
        let snapshot = FileSnapshot::from_meta(&meta);
        return Some(ResolvedTarget {
            target_path: file.clone(),
            file: Some((file, fs_watch::file_identity(&meta), snapshot)),
            link_path,
            parents,
        });
    }
    let expanded = crate::paths::expand_home(absolute);
    if !expanded.is_absolute() {
        return None;
    }
    let mut tail: Vec<std::ffi::OsString> = vec![expanded.file_name()?.to_os_string()];
    let mut ancestor = expanded.parent();
    while let Some(dir) = ancestor {
        if let Ok(canonical_dir) = dir.canonicalize()
            && canonical_dir.is_dir()
        {
            let mut target_path = canonical_dir.clone();
            for part in tail.iter().rev() {
                target_path.push(part);
            }
            return Some(ResolvedTarget {
                file: None,
                target_path,
                link_path: None,
                parents: vec![canonical_dir],
            });
        }
        if let Some(name) = dir.file_name() {
            tail.push(name.to_os_string());
        }
        ancestor = dir.parent();
    }
    None
}
