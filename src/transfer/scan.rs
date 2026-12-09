//! Local filesystem scanning, `.DS_Store` filtering, adaptive compression checks,
//! hashing, and shell path escaping for file transfers.

use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    time::{Duration, UNIX_EPOCH},
};
use url::Url;

pub(crate) const LARGE_TRANSFER_FILE_THRESHOLD: u32 = 500;
pub(crate) const LARGE_TRANSFER_BYTES_THRESHOLD: u64 = 200 * 1024 * 1024;
pub(crate) const MAX_LOCAL_SCAN_ENTRIES: usize = 100_000;
pub(crate) const CHUNK_BYTES: usize = 256 * 1024;

#[derive(Clone, Debug)]
pub(crate) struct LocalFileItem {
    pub(crate) local_path: PathBuf,
    pub(crate) rel_path: String,
    pub(crate) size: u64,
    pub(crate) modified_ms: u64,
    pub(crate) executable: bool,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct LocalScanResult {
    pub(crate) dirs: Vec<String>,
    pub(crate) files: Vec<LocalFileItem>,
    pub(crate) total_bytes: u64,
    pub(crate) skipped_symlinks: u32,
}

/// Decodes `file://` URIs or accepts plain absolute paths, filtering invalid
/// control characters.
pub(crate) fn normalize_local_inputs(inputs: &[String]) -> Result<Vec<PathBuf>, String> {
    let mut out = Vec::new();
    for raw in inputs {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let path = if trimmed.starts_with("file://") {
            let url =
                Url::parse(trimmed).map_err(|_| format!("Invalid dropped file URL: {trimmed}"))?;
            url.to_file_path()
                .map_err(|_| format!("Invalid local file URL: {trimmed}"))?
        } else {
            crate::paths::expand_home(trimmed)
        };
        if !path.is_absolute() {
            return Err(format!("Local path must be absolute: {}", path.display()));
        }
        out.push(path);
    }
    if out.is_empty() {
        return Err("No valid local files were selected.".into());
    }
    Ok(out)
}

/// Scans one or more local files/folders for workspace upload, skipping
/// `.DS_Store` entries and symlinks.
pub(crate) fn scan_local_paths(paths: &[PathBuf]) -> Result<LocalScanResult, String> {
    let mut result = LocalScanResult::default();
    for root_path in paths {
        let meta = fs::symlink_metadata(root_path)
            .map_err(|_| format!("Local path is unavailable: {}", root_path.display()))?;
        let name = root_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("Invalid local path: {}", root_path.display()))?;
        if is_ignored_name(&name) {
            continue;
        }
        if meta.file_type().is_symlink() {
            result.skipped_symlinks += 1;
            continue;
        }
        if meta.is_file() {
            let size = meta.len();
            result.total_bytes = result.total_bytes.saturating_add(size);
            result.files.push(LocalFileItem {
                local_path: root_path.clone(),
                rel_path: name,
                size,
                modified_ms: modified_ms(&meta),
                executable: is_executable(&meta),
            });
        } else if meta.is_dir() {
            result.dirs.push(name.clone());
            scan_dir_recursive(root_path, &name, &mut result)?;
        }
    }
    Ok(result)
}

/// Scans a single local directory's contents (relative paths omit the top folder name).
pub(crate) fn scan_directory_contents(dir: &Path) -> Result<LocalScanResult, String> {
    let mut result = LocalScanResult::default();
    scan_dir_recursive(dir, "", &mut result)?;
    Ok(result)
}

fn scan_dir_recursive(
    root: &Path,
    prefix: &str,
    result: &mut LocalScanResult,
) -> Result<(), String> {
    let mut stack = vec![(root.to_path_buf(), prefix.to_owned())];
    while let Some((dir, rel_prefix)) = stack.pop() {
        let entries = fs::read_dir(&dir)
            .map_err(|e| format!("Failed to read folder '{}': {e}", dir.display()))?;
        let mut children: Vec<(String, PathBuf, fs::FileType)> = Vec::new();
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.is_empty()
                || is_ignored_name(&name)
                || name.contains('\0')
                || name.contains('/')
                || name.contains('\\')
            {
                continue;
            }
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            children.push((name, entry.path(), ft));
        }
        children.sort_by(|a, b| a.0.cmp(&b.0));

        for (name, child_path, ft) in children {
            let rel = if rel_prefix.is_empty() {
                name
            } else {
                format!("{rel_prefix}/{name}")
            };
            if ft.is_symlink() {
                result.skipped_symlinks += 1;
            } else if ft.is_dir() {
                result.dirs.push(rel.clone());
                stack.push((child_path, rel));
            } else if ft.is_file() {
                let Ok(meta) = fs::metadata(&child_path) else {
                    continue;
                };
                let size = meta.len();
                result.total_bytes = result.total_bytes.saturating_add(size);
                result.files.push(LocalFileItem {
                    local_path: child_path,
                    rel_path: rel,
                    size,
                    modified_ms: modified_ms(&meta),
                    executable: is_executable(&meta),
                });
            }
            if result.files.len() + result.dirs.len() >= MAX_LOCAL_SCAN_ENTRIES {
                return Err(format!(
                    "Selection exceeds the transfer limit of {MAX_LOCAL_SCAN_ENTRIES} entries."
                ));
            }
        }
    }
    Ok(())
}

pub(crate) fn is_ignored_name(name: &str) -> bool {
    name == ".DS_Store"
}

pub(crate) fn is_compressible_path(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return true;
    };
    !matches!(
        ext.to_ascii_lowercase().as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "heic"
            | "heif"
            | "avif"
            | "mp4"
            | "m4v"
            | "mov"
            | "webm"
            | "mkv"
            | "mp3"
            | "m4a"
            | "aac"
            | "ogg"
            | "opus"
            | "flac"
            | "zip"
            | "gz"
            | "tgz"
            | "bz2"
            | "xz"
            | "zst"
            | "7z"
            | "rar"
            | "dmg"
            | "pdf"
            | "whl"
            | "jar"
            | "woff"
            | "woff2"
    )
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

pub(crate) fn apply_local_metadata(path: &Path, executable: bool, mtime_ms: u64) {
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

pub(crate) fn hash_file_full(path: &Path) -> Result<[u8; 32], String> {
    Ok(hash_file_prefix(path, u64::MAX)?.0)
}

pub(crate) fn stable_file_transfer_id(task_id: &str, rel_path: &str) -> String {
    let mut h = blake3::Hasher::new();
    h.update(task_id.as_bytes());
    h.update(b"\0");
    h.update(rel_path.as_bytes());
    let hex = termlevel_protocol::iroh::hex_encode(&h.finalize().as_bytes()[..12]);
    format!("u-{hex}")
}

/// Formats remote paths as single-quoted shell arguments matching local Finder drop behavior.
pub(crate) fn shell_escape_paths(paths: &[String]) -> String {
    let mut out = String::new();
    for path in paths {
        out.push('\'');
        out.push_str(&path.replace('\'', "'\\''"));
        out.push_str("' ");
    }
    out
}

pub(crate) fn resolve_local_keep_both(dest: &Path) -> PathBuf {
    if !dest.exists() {
        return dest.to_path_buf();
    }
    let parent = dest.parent().unwrap_or_else(|| Path::new(""));
    let name = dest
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "download".to_owned());
    let (stem, ext) = if let Some(dot) = name.rfind('.')
        && dot > 0
        && dot + 1 < name.len()
    {
        (&name[..dot], &name[dot + 1..])
    } else {
        (name.as_str(), "")
    };
    for idx in 1..10_000u32 {
        let candidate = if ext.is_empty() {
            parent.join(format!("{stem} ({idx})"))
        } else {
            parent.join(format!("{stem} ({idx}).{ext}"))
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    dest.to_path_buf()
}
