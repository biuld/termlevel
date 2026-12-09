//! Temporary upload staging directory for terminal Finder drops and pasted
//! clipboard images (`/tmp/termlevel-uploads-<uid>/`, mode `0700`, 24 h TTL).

use super::split_stem_ext;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const STAGING_TTL: Duration = Duration::from_secs(24 * 60 * 60);
const CLEANUP_INTERVAL_SECS: u64 = 10 * 60;
const MAX_FILENAME_CHARS: usize = 120;

static LAST_CLEANUP_SECS: AtomicU64 = AtomicU64::new(0);
static NEXT_UNIQUE_ID: AtomicU64 = AtomicU64::new(1);

fn current_uid() -> u32 {
    #[cfg(unix)]
    {
        unsafe { libc::geteuid() }
    }
    #[cfg(not(unix))]
    {
        0
    }
}

/// Returns (and creates with `0700` permissions) the per-user temporary upload
/// staging directory, opportunistically purging files older than 24 hours.
pub(crate) fn ensure_staging_dir() -> Result<PathBuf, String> {
    let dir = staging_dir_path();
    ensure_staging_dir_at(&dir, STAGING_TTL)?;
    Ok(dir)
}

pub(crate) fn staging_dir_path() -> PathBuf {
    if let Some(override_dir) = std::env::var_os("TERMLEVEL_UPLOAD_STAGING_DIR")
        && !override_dir.is_empty()
    {
        return PathBuf::from(override_dir);
    }
    std::env::temp_dir().join(format!("termlevel-uploads-{}", current_uid()))
}

pub(crate) fn ensure_staging_dir_at(dir: &Path, ttl: Duration) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(dir) {
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return Err("Upload staging path is not a valid directory.".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if meta.uid() != current_uid() {
                return Err("Upload staging directory is owned by another user.".into());
            }
        }
    } else {
        fs::create_dir_all(dir)
            .map_err(|e| format!("create upload staging dir {}: {e}", dir.display()))?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    maybe_cleanup_expired(dir, ttl);
    Ok(())
}

fn maybe_cleanup_expired(dir: &Path, ttl: Duration) {
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let prev = LAST_CLEANUP_SECS.load(Ordering::Relaxed);
    if now_secs.saturating_sub(prev) < CLEANUP_INTERVAL_SECS {
        return;
    }
    if LAST_CLEANUP_SECS
        .compare_exchange(prev, now_secs, Ordering::AcqRel, Ordering::Relaxed)
        .is_err()
    {
        return;
    }
    cleanup_expired_at(dir, ttl, SystemTime::now());
}

pub(crate) fn cleanup_expired_at(dir: &Path, ttl: Duration, now: SystemTime) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let Ok(modified) = meta.modified() else {
            continue;
        };
        let Ok(age) = now.duration_since(modified) else {
            continue;
        };
        if age >= ttl {
            let path = entry.path();
            if meta.is_dir() {
                let _ = fs::remove_dir_all(&path);
            } else {
                let _ = fs::remove_file(&path);
            }
        }
    }
}

/// Sanitizes an arbitrary client-suggested filename into a single safe basename
/// suitable for writing inside the staging directory.
pub(crate) fn sanitize_filename(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let mut clean: String = base
        .chars()
        .filter(|c| !c.is_control() && *c != '/' && *c != '\\' && *c != '\0')
        .take(MAX_FILENAME_CHARS)
        .collect();
    while clean.starts_with('.') {
        clean.remove(0);
    }
    let clean = clean.trim();
    if clean.is_empty() {
        "upload.bin".to_owned()
    } else {
        clean.to_owned()
    }
}

/// Picks a non-colliding target file path inside `dir` for a staged upload.
pub(crate) fn unique_staging_target(dir: &Path, suggested_name: &str) -> PathBuf {
    let safe = sanitize_filename(suggested_name);
    let direct = dir.join(&safe);
    if !direct.exists() {
        return direct;
    }
    let (stem, ext) = split_stem_ext(&safe);
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() % 100_000)
        .unwrap_or(0);
    for _ in 0..1024 {
        let seq = NEXT_UNIQUE_ID.fetch_add(1, Ordering::Relaxed);
        let name = if ext.is_empty() {
            format!("{stem}-{now_ms}-{seq}")
        } else {
            format!("{stem}-{now_ms}-{seq}.{ext}")
        };
        let candidate = dir.join(name);
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("upload-{now_ms}"))
}

/// Creates a unique staging subdirectory inside the per-user staging root for
/// folder drops onto a terminal.
pub(crate) fn create_staging_subdir(suggested_name: &str) -> Result<String, String> {
    let dir = ensure_staging_dir()?;
    let target = unique_staging_target(&dir, suggested_name);
    fs::create_dir_all(&target)
        .map_err(|e| format!("create staging folder {}: {e}", target.display()))?;
    let canon = target.canonicalize().unwrap_or(target);
    Ok(canon.to_string_lossy().into_owned())
}
