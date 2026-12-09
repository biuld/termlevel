//! Host-side streaming file transfer primitives: preflight planning, directory
//! tree manifests, atomic `.part` uploads with BLAKE3 verification & resume,
//! ranged downloads, and temp staging for terminal drops / pasted images.

pub(crate) mod io;
pub(crate) mod plan;
pub(crate) mod staging;
#[cfg(test)]
mod tests;

use crate::admission::Pool;
use std::{
    fs::{self, File},
    io::Read,
    path::{Component, Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub(crate) const CHUNK_BYTES: usize = 256 * 1024;
pub(crate) const MAX_TREE_ENTRIES: usize = 100_000;

static TRANSFER_POOL: Pool = Pool::new(4);

pub(crate) fn pool() -> &'static Pool {
    &TRANSFER_POOL
}

pub(crate) fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

pub(crate) fn is_executable(meta: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        (meta.permissions().mode() & 0o111) != 0
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        false
    }
}

pub(crate) fn apply_file_metadata(path: &Path, executable: bool, mtime_ms: u64) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = if executable { 0o755 } else { 0o644 };
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(mode));
    }
    #[cfg(not(unix))]
    {
        let _ = executable;
    }
    if mtime_ms > 0
        && let Ok(file) = fs::OpenOptions::new().write(true).open(path)
    {
        let mtime = UNIX_EPOCH + Duration::from_millis(mtime_ms);
        let _ = file.set_modified(mtime);
    }
}

pub(crate) fn sanitize_transfer_id(raw: &str) -> String {
    let clean: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(48)
        .collect();
    if clean.is_empty() {
        "xfer".to_owned()
    } else {
        clean
    }
}

pub(crate) fn part_path(parent: &Path, transfer_id: &str) -> PathBuf {
    let id = sanitize_transfer_id(transfer_id);
    parent.join(format!(".termlevel-xfer.{id}.part"))
}

pub(crate) fn hash_file_prefix(path: &Path, limit: u64) -> Result<([u8; 32], u64), String> {
    let mut file = File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut remaining = limit;
    let mut total = 0u64;
    while remaining > 0 {
        let to_read = (remaining as usize).min(buf.len());
        let n = file
            .read(&mut buf[..to_read])
            .map_err(|e| format!("read {}: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
        remaining -= n as u64;
    }
    Ok((*hasher.finalize().as_bytes(), total))
}

pub(crate) fn hash_file_full(path: &Path) -> Result<([u8; 32], u64), String> {
    hash_file_prefix(path, u64::MAX)
}

pub(crate) fn validate_rel_parts(relative: &str) -> Result<Vec<String>, String> {
    if relative.is_empty() || relative.contains('\0') {
        return Err("The path is not valid.".into());
    }
    let path = Path::new(relative);
    if path.is_absolute() {
        return Err("The path leaves this folder.".into());
    }
    let mut names = Vec::new();
    for component in path.components() {
        match component {
            Component::Normal(name) => {
                let s = name.to_string_lossy();
                if s.is_empty() || s.contains('\0') {
                    return Err("The path is not valid.".into());
                }
                names.push(s.into_owned());
            }
            Component::CurDir => {}
            _ => return Err("The path leaves this folder.".into()),
        }
    }
    if names.is_empty() {
        return Err("The path is not valid.".into());
    }
    Ok(names)
}

/// Resolves the upload target base directory. When `root` is non-empty, `target_dir`
/// is resolved inside canonical `root` (empty `target_dir` means `root` itself).
/// When `root` is empty, `target_dir` is an absolute path (supporting `~`).
pub(crate) fn resolve_target_dir(
    root: &str,
    target_dir: &str,
) -> Result<(Option<PathBuf>, PathBuf), String> {
    if !root.is_empty() {
        let canon_root = crate::files::path::canonical_root(root)?;
        let (target, meta) = crate::files::path::resolve_within_root(
            &canon_root,
            target_dir,
            "The target folder is unavailable.",
        )?;
        if !meta.is_dir() {
            return Err("The target path is not a folder.".into());
        }
        return Ok((Some(canon_root), target));
    }
    let target = crate::paths::canonical_dir(
        target_dir,
        |_, _| "The target folder is unavailable.".to_owned(),
        |_| "The target path is not a folder.".to_owned(),
    )?;
    Ok((None, target))
}

/// Resolves a destination path under `base_dir` for writing, ensuring no
/// existing intermediate symlink escapes `boundary` (`root` or `base_dir`).
pub(crate) fn resolve_upload_dest(
    boundary: &Path,
    base_dir: &Path,
    parts: &[String],
) -> Result<PathBuf, String> {
    let mut current = base_dir.to_path_buf();
    for (idx, name) in parts.iter().enumerate() {
        let next = current.join(name);
        let is_last = idx + 1 == parts.len();
        match fs::symlink_metadata(&next) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    if is_last {
                        return Err("Cannot overwrite a symbolic link.".into());
                    }
                    let target = next
                        .canonicalize()
                        .map_err(|_| "The link is unavailable.".to_owned())?;
                    if !crate::paths::within(boundary, &target) || !target.is_dir() {
                        return Err("The link leaves this folder.".into());
                    }
                    current = target;
                } else if meta.is_dir() || is_last {
                    current = next;
                } else {
                    return Err("A parent path component is not a folder.".into());
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                current = next;
                for rem in &parts[idx + 1..] {
                    current.push(rem);
                }
                break;
            }
            Err(_) => return Err("The destination path is unavailable.".into()),
        }
    }
    if !crate::paths::within(boundary, &current) {
        return Err("The destination leaves this folder.".into());
    }
    Ok(current)
}

/// Produces a non-colliding sibling path (`name (1).ext`, `name (2).ext`, ...)
/// for the `"keep_both"` conflict policy.
pub(crate) fn resolve_keep_both(dest: &Path) -> PathBuf {
    if !dest.exists() {
        return dest.to_path_buf();
    }
    let parent = dest.parent().unwrap_or_else(|| Path::new(""));
    let file_name = dest
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".to_owned());
    let (stem, ext) = split_stem_ext(&file_name);
    for idx in 1..10_000u32 {
        let candidate_name = if ext.is_empty() {
            format!("{stem} ({idx})")
        } else {
            format!("{stem} ({idx}).{ext}")
        };
        let candidate = parent.join(candidate_name);
        if !candidate.exists() {
            return candidate;
        }
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    if ext.is_empty() {
        parent.join(format!("{stem}-{now}"))
    } else {
        parent.join(format!("{stem}-{now}.{ext}"))
    }
}

pub(crate) fn split_stem_ext(name: &str) -> (&str, &str) {
    if let Some(dot) = name.rfind('.')
        && dot > 0
        && dot + 1 < name.len()
    {
        (&name[..dot], &name[dot + 1..])
    } else {
        (name, "")
    }
}

pub(crate) fn relative_display(base: &Path, path: &Path) -> String {
    path.strip_prefix(base)
        .unwrap_or(path)
        .components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}
