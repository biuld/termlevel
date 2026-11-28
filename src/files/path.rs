//! Paths the file view is allowed to touch. A relative path stays under the
//! group directory, including through a symlink.

use std::path::{Component, Path, PathBuf};

pub(crate) use crate::paths::within;

/// A path the view already named, resolved against its group directory.
pub(crate) struct Located {
    pub root: PathBuf,
    /// The path to operate on. A final symlink is the link itself.
    pub path: PathBuf,
}

pub(crate) fn canonical_root(root: &str) -> Result<PathBuf, String> {
    crate::paths::canonical_dir(
        root,
        |_, _| "The folder is unavailable.".to_owned(),
        |_| "The folder is unavailable.".to_owned(),
    )
}

fn parts(relative: &str) -> Result<Vec<String>, String> {
    if relative.is_empty() {
        return Ok(Vec::new());
    }
    if relative.contains('\0') {
        return Err("The path is not valid.".into());
    }
    let path = Path::new(relative);
    if path.is_absolute() {
        return Err("The path leaves this folder.".into());
    }
    let mut names = Vec::new();
    for component in path.components() {
        match component {
            Component::Normal(name) => names.push(name.to_string_lossy().into_owned()),
            Component::CurDir => {}
            _ => return Err("The path leaves this folder.".into()),
        }
    }
    Ok(names)
}

/// Canonical group directory, then the relative path beneath it.
pub(crate) fn locate(root: &str, relative: &str) -> Result<Located, String> {
    let root = canonical_root(root)?;
    locate_with_root(&root, relative)
}

/// Resolves a relative path under an already-canonicalized group root.
pub(crate) fn locate_with_root(root: &Path, relative: &str) -> Result<Located, String> {
    let mut current = root.to_path_buf();
    let names = parts(relative)?;
    if names.is_empty() {
        return Ok(Located {
            root: root.to_path_buf(),
            path: current,
        });
    }
    for (index, name) in names.iter().enumerate() {
        let next = current.join(name);
        let meta =
            std::fs::symlink_metadata(&next).map_err(|_| "The path is unavailable.".to_owned())?;
        let last = index + 1 == names.len();
        if meta.file_type().is_symlink() {
            if last {
                return Ok(Located {
                    root: root.to_path_buf(),
                    path: next,
                });
            }
            let target = next
                .canonicalize()
                .map_err(|_| "The link is unavailable.".to_owned())?;
            if !within(root, &target) {
                return Err("The link leaves this folder.".into());
            }
            current = target;
        } else if meta.is_dir() {
            // `current` is already canonical and within `root`, `name` is a single normal
            // component, and `symlink_metadata` confirmed `next` is a real directory.
            current = next;
        } else if last {
            return Ok(Located {
                path: next,
                root: root.to_path_buf(),
            });
        } else {
            return Err("The path is not a folder.".into());
        }
    }
    Ok(Located {
        root: root.to_path_buf(),
        path: current,
    })
}

/// Resolves a located path through any final symlink while enforcing containment
/// within `located.root`, returning the canonical target path and its metadata.
pub(crate) fn resolve_within(
    root: &str,
    relative: &str,
    unavailable: &str,
) -> Result<(PathBuf, std::fs::Metadata), String> {
    let root = canonical_root(root)?;
    resolve_within_root(&root, relative, unavailable)
}

/// Same as `resolve_within`, reusing an already-canonicalized `root` so bulk
/// operations (such as arming up to 129 directory watches) canonicalize `root` once.
pub(crate) fn resolve_within_root(
    root: &Path,
    relative: &str,
    unavailable: &str,
) -> Result<(PathBuf, std::fs::Metadata), String> {
    let located = locate_with_root(root, relative)?;
    let meta = std::fs::symlink_metadata(&located.path).map_err(|_| unavailable.to_owned())?;
    if meta.file_type().is_symlink() {
        let target = located
            .path
            .canonicalize()
            .map_err(|_| "The link is unavailable.".to_owned())?;
        if !within(&located.root, &target) {
            return Err("The link leaves this folder.".into());
        }
        let target_meta = std::fs::metadata(&target).map_err(|_| unavailable.to_owned())?;
        Ok((target, target_meta))
    } else {
        Ok((located.path, meta))
    }
}

/// Directory a new terminal should start in for this entry.
pub(crate) fn terminal_directory(root: &str, relative: &str) -> Result<String, String> {
    let located = locate(root, relative)?;
    let meta = std::fs::symlink_metadata(&located.path)
        .map_err(|_| "The path is unavailable.".to_owned())?;
    let directory = if meta.is_dir() {
        located.path.clone()
    } else if meta.file_type().is_symlink() {
        match located.path.canonicalize() {
            Ok(target) if within(&located.root, &target) && target.is_dir() => located.path,
            _ => parent_dir(&located),
        }
    } else {
        parent_dir(&located)
    };
    Ok(directory.to_string_lossy().into_owned())
}

fn parent_dir(located: &Located) -> PathBuf {
    located
        .path
        .parent()
        .filter(|parent| within(&located.root, parent))
        .unwrap_or(&located.root)
        .to_path_buf()
}

pub(crate) fn display_path(root: &str, relative: &str) -> Result<String, String> {
    let located = locate(root, relative)?;
    Ok(located.path.to_string_lossy().into_owned())
}

/// Map an existing absolute path into `root` as a `/`-joined relative path.
/// Both sides are canonicalized so `/tmp` aliases and symlinks are resolved
/// before containment is checked.
pub(crate) fn relative(root: &str, absolute: &str) -> Result<String, String> {
    if absolute.is_empty() || absolute.contains('\0') {
        return Err("The path is not valid.".into());
    }
    let target = Path::new(absolute);
    if !target.is_absolute() {
        return Err("The path is not absolute.".into());
    }
    let root = canonical_root(root)?;
    let target = target
        .canonicalize()
        .map_err(|_| "The path is unavailable.".to_owned())?;
    if !within(&root, &target) {
        return Err("The path leaves this folder.".into());
    }
    let relative = target
        .strip_prefix(&root)
        .map_err(|_| "The path leaves this folder.".to_owned())?;
    let names: Vec<_> = relative
        .components()
        .map(|component| component.as_os_str().to_string_lossy())
        .collect();
    if names.is_empty() {
        return Err("The folder itself is not a file.".into());
    }
    Ok(names.join("/"))
}

/// Resolve an absolute path (expanding `~`) to an existing regular file without
/// restricting it to a group folder, for the standalone editor mode.
pub(crate) fn resolve_absolute_file(
    absolute: &str,
) -> Result<(PathBuf, std::fs::Metadata), String> {
    if absolute.is_empty() || absolute.contains('\0') {
        return Err("The path is not valid.".into());
    }
    let expanded = crate::paths::expand_home(absolute);
    if !expanded.is_absolute() {
        return Err("The path is not absolute.".into());
    }
    let target = expanded
        .canonicalize()
        .map_err(|_| "The file is unavailable.".to_owned())?;
    let meta = std::fs::metadata(&target).map_err(|_| "The file is unavailable.".to_owned())?;
    if !meta.is_file() {
        return Err("The path is not a file.".into());
    }
    Ok((target, meta))
}
