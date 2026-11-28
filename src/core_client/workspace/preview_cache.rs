//! Bounded local temp cache for remote media previews fetched via `FilesService.ReadBytes`.
//!
//! NSH's native `Image` and `Video` views load local `file://` URLs directly.
//! For remote hosts, fetched bytes are cached under a per-process temp directory
//! keyed by `(host_id, path, modified_ms, bytes)` with a 64-entry LRU cap.

use std::{
    collections::{HashMap, VecDeque, hash_map::DefaultHasher},
    fs,
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};

const MAX_CACHED_FILES: usize = 64;

#[derive(Default)]
struct CacheState {
    entries: HashMap<String, PathBuf>,
    order: VecDeque<String>,
}

static CACHE: OnceLock<Mutex<CacheState>> = OnceLock::new();

fn cache_dir() -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join(format!("termlevel-remote-preview-{}", std::process::id()));
    fs::create_dir_all(&dir).map_err(|e| format!("create preview cache dir: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    }
    Ok(dir)
}

fn extension_for(path: &str, mime: &str) -> String {
    if let Some(ext) = Path::new(path).extension().and_then(|e| e.to_str()) {
        let clean: String = ext
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(10)
            .collect();
        if !clean.is_empty() {
            return clean.to_ascii_lowercase();
        }
    }
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/svg+xml" => "svg",
        "video/mp4" => "mp4",
        "video/quicktime" => "mov",
        "audio/mpeg" => "mp3",
        "audio/wav" => "wav",
        _ => "bin",
    }
    .to_owned()
}

/// Store fetched remote media bytes in the bounded local temp cache and return
/// a `file://` URL suitable for NSH `Image` / `Video`.
pub(crate) fn store_and_url(
    host_id: &str,
    path: &str,
    mime: &str,
    modified_ms: u64,
    bytes: u64,
    data: &[u8],
) -> Result<String, String> {
    let key = format!("{host_id}\0{path}\0{modified_ms}\0{bytes}");
    let cache = CACHE.get_or_init(Default::default);
    {
        let state = cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = state.entries.get(&key)
            && existing.is_file()
        {
            return url::Url::from_file_path(existing)
                .map(|u| u.to_string())
                .map_err(|_| "The cached preview path cannot be opened.".to_owned());
        }
    }

    let mut hasher = DefaultHasher::new();
    key.hash(&mut hasher);
    let hash = hasher.finish();
    let ext = extension_for(path, mime);
    let file_path = cache_dir()?.join(format!("{hash:016x}.{ext}"));
    fs::write(&file_path, data).map_err(|e| format!("write remote preview cache: {e}"))?;

    let mut state = cache.lock().unwrap_or_else(|e| e.into_inner());
    if !state.entries.contains_key(&key) {
        state.order.push_back(key.clone());
    }
    state.entries.insert(key, file_path.clone());
    while state.order.len() > MAX_CACHED_FILES {
        if let Some(oldest) = state.order.pop_front()
            && let Some(removed) = state.entries.remove(&oldest)
        {
            let _ = fs::remove_file(removed);
        }
    }
    drop(state);

    url::Url::from_file_path(&file_path)
        .map(|u| u.to_string())
        .map_err(|_| "The cached preview path cannot be opened.".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_preview_cache_writes_file_url_and_reuses_same_version() {
        let url1 = store_and_url(
            "lan-mac",
            "docs/logo.svg",
            "image/svg+xml",
            1234,
            6,
            b"<svg/>",
        )
        .expect("cache write");
        assert!(url1.starts_with("file://"));
        assert!(url1.ends_with(".svg"));
        let url2 = store_and_url(
            "lan-mac",
            "docs/logo.svg",
            "image/svg+xml",
            1234,
            6,
            b"<svg/>",
        )
        .expect("cache hit");
        assert_eq!(url1, url2);
        let url3 = store_and_url(
            "lan-mac",
            "docs/logo.svg",
            "image/svg+xml",
            5678,
            8,
            b"<svg />",
        )
        .expect("cache new version");
        assert_ne!(url1, url3);
    }
}
