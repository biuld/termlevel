//! Filesystem path utilities shared across the workspace engine.

use std::path::{Component, Path, PathBuf};

/// `~` and `~/...` as the user's home; every other path as written.
pub fn expand_home(path: &str) -> PathBuf {
    if path == "~" {
        return termlevel_protocol::home_directory();
    }
    if let Some(rest) = path.strip_prefix("~/") {
        return termlevel_protocol::home_directory().join(rest);
    }
    PathBuf::from(path)
}

/// Trims surrounding whitespace before expanding `~` / `~/...`.
pub fn expand_trimmed(path: &str) -> PathBuf {
    expand_home(path.trim())
}

/// Returns the canonical path if it exists, or the input path unchanged.
pub fn canonical_or_self(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

/// True when `path` equals `root` or is a descendant of `root`.
pub fn within(root: &Path, path: &Path) -> bool {
    path == root || path.starts_with(root)
}

/// Expands `~`, canonicalizes, and verifies the path is an existing directory.
pub fn canonical_dir(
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
/// hitting the filesystem.
pub fn normalize_lexical(path: &Path) -> PathBuf {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn within_checks_component_boundaries() {
        assert!(within(Path::new("/proj"), Path::new("/proj")));
        assert!(within(Path::new("/proj"), Path::new("/proj/sub/file.rs")));
        assert!(!within(
            Path::new("/proj"),
            Path::new("/proj-other/file.rs")
        ));
    }

    #[test]
    fn normalize_lexical_strips_curdir_and_collapses_parents() {
        assert_eq!(
            normalize_lexical(Path::new("/a/./b/../c/")),
            PathBuf::from("/a/c")
        );
        assert_eq!(normalize_lexical(Path::new("./a/b/..")), PathBuf::from("a"));
        assert_eq!(normalize_lexical(Path::new(".")), PathBuf::from("."));
    }

    #[test]
    fn expand_home_resolves_tilde_prefix_only() {
        let home = termlevel_protocol::home_directory();
        assert_eq!(expand_home("~"), home);
        assert_eq!(expand_home("~/docs"), home.join("docs"));
        assert_eq!(expand_home("~other/docs"), PathBuf::from("~other/docs"));
    }
}
