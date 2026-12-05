//! Host-side metadata probes and root-confined filesystem mutations
//! (create file/dir, rename, delete) for local and remote SSH workspaces.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use super::{FileStat, FileText, LinkPathProbe, content, path};

pub(crate) fn home_dir() -> String {
    termlevel_protocol::home_directory()
        .to_string_lossy()
        .into_owned()
}

pub(crate) fn stat(root: &str, relative: &str) -> Result<FileStat, String> {
    let canonical = path::canonical_root(root)?;
    let located = match path::locate_with_root(&canonical, relative) {
        Ok(loc) => loc,
        Err(err) if err == "The path is unavailable." => return Ok(missing_stat()),
        Err(err) => return Err(err),
    };
    stat_path(&located.path)
}

pub(crate) fn stat_absolute(absolute: &str) -> Result<FileStat, String> {
    if absolute.is_empty() || absolute.contains('\0') {
        return Err("The path is not valid.".into());
    }
    let expanded = crate::paths::expand_home(absolute);
    if !expanded.is_absolute() {
        return Err("The path is not absolute.".into());
    }
    stat_path(&expanded)
}

const MAX_LINK_PROBE_CANDIDATES: usize = 8;
const MAX_LINK_PROBE_LEN: usize = 4096;

/// Resolves ordered terminal link candidates against `cwd` and the host's `~`
/// home directory, following symlinks via `std::fs::metadata` and returning the
/// first existing entry.
pub(crate) fn probe_link_paths(cwd: &str, candidates: &[String]) -> Option<LinkPathProbe> {
    if cwd.contains('\0') || cwd.len() > MAX_LINK_PROBE_LEN {
        return None;
    }
    let base_cwd = if cwd.is_empty() {
        None
    } else {
        let expanded = crate::paths::expand_home(cwd);
        expanded.is_absolute().then_some(expanded)
    };
    for (index, raw) in candidates
        .iter()
        .take(MAX_LINK_PROBE_CANDIDATES)
        .enumerate()
    {
        if raw.is_empty() || raw.len() > MAX_LINK_PROBE_LEN || raw.contains('\0') {
            continue;
        }
        // Reject `~user` forms just like local link resolution.
        if raw.starts_with('~') && raw != "~" && !raw.starts_with("~/") {
            continue;
        }
        let candidate = if raw == "~" || raw.starts_with("~/") {
            crate::paths::expand_home(raw)
        } else {
            let p = Path::new(raw);
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                let Some(ref dir) = base_cwd else {
                    continue;
                };
                dir.join(p)
            }
        };
        if !candidate.is_absolute() {
            continue;
        }
        if let Ok(meta) = std::fs::metadata(&candidate) {
            return Some(LinkPathProbe {
                matched_index: index as u32,
                resolved_path: candidate.to_string_lossy().into_owned(),
                is_dir: meta.is_dir(),
            });
        }
    }
    None
}

fn stat_path(target: &Path) -> Result<FileStat, String> {
    let meta = match std::fs::symlink_metadata(target) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(missing_stat()),
        Err(_) => return Err("The path is unavailable.".into()),
    };
    let kind = if meta.file_type().is_symlink() {
        "symlink"
    } else if meta.is_dir() {
        "directory"
    } else if meta.is_file() {
        "file"
    } else {
        "other"
    };
    Ok(FileStat {
        exists: true,
        kind: kind.to_owned(),
        bytes: meta.len(),
        modified_ms: content::modified_ms(&meta),
        readonly: meta.permissions().readonly(),
    })
}

fn missing_stat() -> FileStat {
    FileStat {
        exists: false,
        kind: String::new(),
        bytes: 0,
        modified_ms: 0,
        readonly: false,
    }
}

/// Validates a non-empty relative path and splits it into `(parent_rel, leaf_name)`.
fn split_new_relative(relative: &str) -> Result<(String, String), String> {
    if relative.is_empty() || relative.contains('\0') {
        return Err("Enter a valid name.".into());
    }
    let p = Path::new(relative);
    if p.is_absolute() {
        return Err("The path leaves this folder.".into());
    }
    let mut parts = Vec::new();
    for component in p.components() {
        match component {
            Component::Normal(name) => {
                let text = name.to_string_lossy().into_owned();
                if text.is_empty() || text.contains('/') || text.contains('\\') {
                    return Err("Enter a valid name.".into());
                }
                parts.push(text);
            }
            Component::CurDir => {}
            _ => return Err("The path leaves this folder.".into()),
        }
    }
    let leaf = parts
        .pop()
        .ok_or_else(|| "Enter a valid name.".to_owned())?;
    Ok((parts.join("/"), leaf))
}

/// Resolves the target parent directory strictly inside `canonical_root`.
fn resolve_target_parent(canonical_root: &Path, parent_rel: &str) -> Result<PathBuf, String> {
    let (parent_dir, meta) = path::resolve_within_root(
        canonical_root,
        parent_rel,
        "The parent folder is unavailable.",
    )?;
    if !meta.is_dir() {
        return Err("The parent path is not a folder.".into());
    }
    Ok(parent_dir)
}

pub(crate) fn create_file(root: &str, relative: &str, text: String) -> Result<FileText, String> {
    if text.len() as u64 > content::MAX_BYTES {
        return Err("The file is too large to save here.".into());
    }
    let canonical_root = path::canonical_root(root)?;
    let (parent_rel, leaf) = split_new_relative(relative)?;
    let parent_dir = resolve_target_parent(&canonical_root, &parent_rel)?;
    let dest = parent_dir.join(&leaf);
    if !path::within(&canonical_root, &dest) {
        return Err("The path leaves this folder.".into());
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&dest)
        .map_err(|err| {
            if err.kind() == std::io::ErrorKind::AlreadyExists {
                "An entry with that name already exists.".to_owned()
            } else {
                "The file could not be created.".to_owned()
            }
        })?;
    if file
        .write_all(text.as_bytes())
        .and_then(|()| file.sync_data())
        .is_err()
    {
        drop(file);
        let _ = std::fs::remove_file(&dest);
        return Err("The file could not be created.".into());
    }
    drop(file);
    let saved = std::fs::metadata(&dest).map_err(|_| "The file is unavailable.".to_owned())?;
    crate::search::paths::invalidate_cache(Some(&canonical_root));
    crate::symbols::invalidate_cache(Some(&canonical_root));
    Ok(FileText {
        text,
        binary: false,
        truncated: false,
        lossy: false,
        bytes: saved.len(),
        modified_ms: content::modified_ms(&saved),
    })
}

pub(crate) fn create_dir(root: &str, relative: &str) -> Result<(), String> {
    let canonical_root = path::canonical_root(root)?;
    let (parent_rel, leaf) = split_new_relative(relative)?;
    let parent_dir = resolve_target_parent(&canonical_root, &parent_rel)?;
    let dest = parent_dir.join(&leaf);
    if !path::within(&canonical_root, &dest) {
        return Err("The path leaves this folder.".into());
    }
    std::fs::create_dir(&dest).map_err(|err| {
        if err.kind() == std::io::ErrorKind::AlreadyExists {
            "An entry with that name already exists.".to_owned()
        } else {
            "The folder could not be created.".to_owned()
        }
    })?;
    crate::search::paths::invalidate_cache(Some(&canonical_root));
    crate::symbols::invalidate_cache(Some(&canonical_root));
    Ok(())
}

pub(crate) fn rename_entry(root: &str, from: &str, to: &str) -> Result<String, String> {
    if from.trim().is_empty() {
        return Err("The root folder cannot be renamed.".into());
    }
    let canonical_root = path::canonical_root(root)?;
    let located = path::locate_with_root(&canonical_root, from)?;
    if located.path == canonical_root {
        return Err("The root folder cannot be renamed.".into());
    }
    let (parent_rel, leaf) = split_new_relative(to)?;
    let parent_dir = resolve_target_parent(&canonical_root, &parent_rel)?;
    let dest = parent_dir.join(&leaf);
    if !path::within(&canonical_root, &dest) {
        return Err("The path leaves this folder.".into());
    }
    if dest == located.path {
        let normalized = if parent_rel.is_empty() {
            leaf
        } else {
            format!("{parent_rel}/{leaf}")
        };
        return Ok(normalized);
    }
    if path::within(&located.path, &dest) {
        return Err("A folder cannot be moved into itself.".into());
    }
    if std::fs::symlink_metadata(&dest).is_ok() {
        return Err("An entry with that name already exists.".into());
    }
    std::fs::rename(&located.path, &dest)
        .map_err(|_| "The entry could not be renamed.".to_owned())?;
    crate::search::paths::invalidate_cache(Some(&canonical_root));
    crate::symbols::invalidate_cache(Some(&canonical_root));
    Ok(if parent_rel.is_empty() {
        leaf
    } else {
        format!("{parent_rel}/{leaf}")
    })
}

pub(crate) fn delete_entry(root: &str, relative: &str, recursive: bool) -> Result<(), String> {
    if relative.trim().is_empty() {
        return Err("The root folder cannot be deleted.".into());
    }
    let canonical_root = path::canonical_root(root)?;
    let located = path::locate_with_root(&canonical_root, relative)?;
    if located.path == canonical_root {
        return Err("The root folder cannot be deleted.".into());
    }
    let meta = std::fs::symlink_metadata(&located.path)
        .map_err(|_| "The path is unavailable.".to_owned())?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        std::fs::remove_file(&located.path)
            .map_err(|_| "The file could not be deleted.".to_owned())?;
    } else if recursive {
        std::fs::remove_dir_all(&located.path)
            .map_err(|_| "The folder could not be deleted.".to_owned())?;
    } else {
        std::fs::remove_dir(&located.path)
            .map_err(|_| "The folder is not empty or could not be deleted.".to_owned())?;
    }
    crate::search::paths::invalidate_cache(Some(&canonical_root));
    crate::symbols::invalidate_cache(Some(&canonical_root));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_rename_stat_and_delete_stay_confined_to_root() {
        let dir = std::env::temp_dir().join(format!("termlevel-file-ops-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let root = dir.to_string_lossy().into_owned();

        create_dir(&root, "sub").unwrap();
        assert!(create_dir(&root, "sub").is_err());
        assert!(create_dir(&root, "../escape").is_err());

        let created = create_file(&root, "sub/hello.txt", "abc".into()).unwrap();
        assert_eq!(created.bytes, 3);
        assert!(create_file(&root, "sub/hello.txt", "dup".into()).is_err());

        let info = stat(&root, "sub/hello.txt").unwrap();
        assert!(info.exists);
        assert_eq!(info.kind, "file");
        assert_eq!(info.bytes, 3);
        assert!(!stat(&root, "sub/missing.txt").unwrap().exists);

        let moved = rename_entry(&root, "sub/hello.txt", "sub/world.txt").unwrap();
        assert_eq!(moved, "sub/world.txt");
        assert!(rename_entry(&root, "sub", "sub/nested").is_err());
        assert!(rename_entry(&root, "", "other").is_err());

        assert!(delete_entry(&root, "", true).is_err());
        assert!(delete_entry(&root, "sub", false).is_err());
        delete_entry(&root, "sub/world.txt", false).unwrap();
        delete_entry(&root, "sub", false).unwrap();
        assert!(!dir.join("sub").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn probe_link_paths_resolves_relative_priority_and_symlinks() {
        let dir = std::env::temp_dir().join(format!(
            "termlevel-probe-ops-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        let file = dir.join("src/lib.rs");
        std::fs::write(&file, "pub fn ok() {}\n").unwrap();
        let colon = dir.join("item:42");
        std::fs::write(&colon, "x").unwrap();

        let cwd = dir.to_string_lossy().into_owned();
        let hit = probe_link_paths(&cwd, &["src/lib.rs".into(), "src/lib.rs:9".into()]).unwrap();
        assert_eq!(hit.matched_index, 0);
        assert_eq!(PathBuf::from(&hit.resolved_path), file);
        assert!(!hit.is_dir);

        let second = probe_link_paths(&cwd, &["item".into(), "item:42".into()]).unwrap();
        assert_eq!(second.matched_index, 1);
        assert_eq!(PathBuf::from(&second.resolved_path), colon);

        let dir_hit = probe_link_paths(&cwd, &["src".into()]).unwrap();
        assert!(dir_hit.is_dir);

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&file, dir.join("sym-file")).unwrap();
            std::os::unix::fs::symlink(dir.join("src"), dir.join("sym-dir")).unwrap();
            std::os::unix::fs::symlink(dir.join("missing"), dir.join("sym-broken")).unwrap();
            assert!(!probe_link_paths(&cwd, &["sym-file".into()]).unwrap().is_dir);
            assert!(probe_link_paths(&cwd, &["sym-dir".into()]).unwrap().is_dir);
            assert!(probe_link_paths(&cwd, &["sym-broken".into()]).is_none());
        }

        assert!(probe_link_paths(&cwd, &["~otheruser/file".into()]).is_none());
        assert!(probe_link_paths(&cwd, &["missing.rs".into()]).is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
