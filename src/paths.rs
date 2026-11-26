//! Filesystem path utilities shared across the native backend.

use std::path::{Component, Path, PathBuf};

/// `~` and `~/...` as the user's home; every other path as written.
pub(crate) fn expand_home(path: &str) -> PathBuf {
    if path == "~" {
        return crate::sessions::home_directory();
    }
    if let Some(rest) = path.strip_prefix("~/") {
        return crate::sessions::home_directory().join(rest);
    }
    PathBuf::from(path)
}

/// Trims surrounding whitespace before expanding `~` / `~/...`.
pub(crate) fn expand_trimmed(path: &str) -> PathBuf {
    expand_home(path.trim())
}

/// Returns the canonical path if it exists, or the input path unchanged.
pub(crate) fn canonical_or_self(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

/// True when `path` equals `root` or is a descendant of `root`.
pub(crate) fn within(root: &Path, path: &Path) -> bool {
    path == root || path.starts_with(root)
}

/// Expands `~`, canonicalizes, and verifies the path is an existing directory.
pub(crate) fn canonical_dir(
    raw: &str,
    missing_error: impl FnOnce(&Path, std::io::Error) -> String,
    not_dir_error: impl FnOnce(&Path) -> String,
) -> Result<PathBuf, String> {
    let expanded = expand_trimmed(raw);
    let path = expanded
        .canonicalize()
        .map_err(|error| missing_error(&expanded, error))?;
    if !path.is_dir() {
        return Err(not_dir_error(&path));
    }
    Ok(path)
}

/// Lexically normalizes a path (strips `.` and trailing separators) without
/// hitting the filesystem, suitable for map keys on the engine thread.
pub(crate) fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push(component);
                }
            }
            other => out.push(other),
        }
    }
    if out.as_os_str().is_empty() {
        PathBuf::from(".")
    } else {
        out
    }
}
