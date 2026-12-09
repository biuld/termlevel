//! Upload preflight planning, batch directory creation, and download tree listing.

use super::{
    MAX_TREE_ENTRIES, is_executable, modified_ms, resolve_target_dir, resolve_upload_dest,
    validate_rel_parts,
};
use std::{fs, path::PathBuf};
use termlevel_protocol::pb::{TreeEntry, UploadPlanItem, UploadPlanStatus};

/// Evaluates each planned upload item against the destination directory to
/// surface conflicts, unchanged files (`size + modified_ms`), and path errors
/// before streaming any file bytes.
pub(crate) fn plan_upload(
    root: &str,
    target_dir: &str,
    items: &[UploadPlanItem],
) -> Result<Vec<UploadPlanStatus>, String> {
    let (canon_root, base_dir) = resolve_target_dir(root, target_dir)?;
    let boundary = canon_root.as_deref().unwrap_or(&base_dir);
    let mut statuses = Vec::with_capacity(items.len());
    for item in items {
        let parts = match validate_rel_parts(&item.rel_path) {
            Ok(p) => p,
            Err(err) => {
                statuses.push(UploadPlanStatus {
                    rel_path: item.rel_path.clone(),
                    exists: false,
                    existing_kind: String::new(),
                    existing_size: 0,
                    existing_modified_ms: 0,
                    unchanged: false,
                    error: Some(err),
                });
                continue;
            }
        };
        let dest = match resolve_upload_dest(boundary, &base_dir, &parts) {
            Ok(p) => p,
            Err(err) => {
                statuses.push(UploadPlanStatus {
                    rel_path: item.rel_path.clone(),
                    exists: false,
                    existing_kind: String::new(),
                    existing_size: 0,
                    existing_modified_ms: 0,
                    unchanged: false,
                    error: Some(err),
                });
                continue;
            }
        };
        match fs::symlink_metadata(&dest) {
            Ok(meta) => {
                let kind = if meta.is_dir() {
                    "directory"
                } else if meta.is_file() {
                    "file"
                } else if meta.file_type().is_symlink() {
                    "symlink"
                } else {
                    "other"
                };
                let existing_size = if meta.is_file() { meta.len() } else { 0 };
                let existing_mtime = modified_ms(&meta);
                let unchanged = item.kind == "file"
                    && kind == "file"
                    && existing_size == item.size
                    && item.modified_ms > 0
                    && existing_mtime.abs_diff(item.modified_ms) <= 1_000;
                statuses.push(UploadPlanStatus {
                    rel_path: item.rel_path.clone(),
                    exists: true,
                    existing_kind: kind.to_owned(),
                    existing_size,
                    existing_modified_ms: existing_mtime,
                    unchanged,
                    error: None,
                });
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                statuses.push(UploadPlanStatus {
                    rel_path: item.rel_path.clone(),
                    exists: false,
                    existing_kind: String::new(),
                    existing_size: 0,
                    existing_modified_ms: 0,
                    unchanged: false,
                    error: None,
                });
            }
            Err(_) => {
                statuses.push(UploadPlanStatus {
                    rel_path: item.rel_path.clone(),
                    exists: false,
                    existing_kind: String::new(),
                    existing_size: 0,
                    existing_modified_ms: 0,
                    unchanged: false,
                    error: Some("The destination path is unreadable.".to_owned()),
                });
            }
        }
    }
    Ok(statuses)
}

/// Creates a batch of relative directories (including empty folders) inside the
/// upload target directory while enforcing root confinement.
pub(crate) fn create_dir_batch(
    root: &str,
    target_dir: &str,
    rel_dirs: &[String],
) -> Result<(), String> {
    let (canon_root, base_dir) = resolve_target_dir(root, target_dir)?;
    let boundary = canon_root.as_deref().unwrap_or(&base_dir);
    for rel in rel_dirs {
        let parts = validate_rel_parts(rel)?;
        let dest = resolve_upload_dest(boundary, &base_dir, &parts)?;
        if dest.is_dir() {
            continue;
        }
        fs::create_dir_all(&dest).map_err(|e| format!("Failed to create folder '{}': {e}", rel))?;
    }
    Ok(())
}

/// Lists a single regular file or recursively traverses a directory for download,
/// enforcing root confinement when `root` is non-empty and skipping symlinks to
/// avoid directory-escape or infinite recursion.
pub(crate) fn list_tree(
    root: &str,
    path: &str,
    max_entries: usize,
) -> Result<Vec<TreeEntry>, String> {
    let cap = if max_entries == 0 {
        MAX_TREE_ENTRIES
    } else {
        max_entries.min(MAX_TREE_ENTRIES)
    };
    let (source, meta) = resolve_source_path(root, path)?;
    if meta.is_file() {
        return Ok(vec![TreeEntry {
            rel_path: String::new(),
            kind: "file".to_owned(),
            size: meta.len(),
            modified_ms: modified_ms(&meta),
            executable: is_executable(&meta),
            skipped_symlink: false,
        }]);
    }
    if !meta.is_dir() {
        return Err("The selected path cannot be downloaded.".into());
    }

    let mut out = Vec::new();
    let mut stack: Vec<(PathBuf, String)> = vec![(source, String::new())];
    while let Some((dir, prefix)) = stack.pop() {
        let read_dir = fs::read_dir(&dir)
            .map_err(|e| format!("Failed to read folder '{}': {e}", dir.display()))?;
        let mut children: Vec<(String, PathBuf, fs::FileType)> = Vec::new();
        for entry in read_dir {
            let entry = match entry {
                Ok(e) => e,
                Err(_) => continue,
            };
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.is_empty() || name.contains('\0') || name.contains('/') || name.contains('\\') {
                continue;
            }
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            children.push((name, entry.path(), ft));
        }
        children.sort_by(|a, b| a.0.cmp(&b.0));

        for (name, child_path, ft) in children {
            let rel = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            if ft.is_symlink() {
                out.push(TreeEntry {
                    rel_path: rel,
                    kind: "symlink".to_owned(),
                    size: 0,
                    modified_ms: 0,
                    executable: false,
                    skipped_symlink: true,
                });
            } else if ft.is_dir() {
                out.push(TreeEntry {
                    rel_path: rel.clone(),
                    kind: "directory".to_owned(),
                    size: 0,
                    modified_ms: 0,
                    executable: false,
                    skipped_symlink: false,
                });
                stack.push((child_path, rel));
            } else if ft.is_file() {
                let Ok(m) = fs::metadata(&child_path) else {
                    continue;
                };
                out.push(TreeEntry {
                    rel_path: rel,
                    kind: "file".to_owned(),
                    size: m.len(),
                    modified_ms: modified_ms(&m),
                    executable: is_executable(&m),
                    skipped_symlink: false,
                });
            }
            if out.len() >= cap {
                return Err(format!(
                    "Folder exceeds the transfer limit of {cap} entries."
                ));
            }
        }
    }
    Ok(out)
}

pub(crate) fn resolve_source_path(
    root: &str,
    path: &str,
) -> Result<(PathBuf, fs::Metadata), String> {
    if !root.is_empty() {
        return crate::files::path::resolve_within(root, path, "The path is unavailable.");
    }
    if path.is_empty() || path.contains('\0') {
        return Err("The path is not valid.".into());
    }
    let expanded = crate::paths::expand_home(path);
    if !expanded.is_absolute() {
        return Err("The path is not absolute.".into());
    }
    let canon = expanded
        .canonicalize()
        .map_err(|_| "The path is unavailable.".to_owned())?;
    let meta = fs::metadata(&canon).map_err(|_| "The path is unavailable.".to_owned())?;
    Ok((canon, meta))
}
