//! Bounded local temp cache for remote media previews fetched via `FilesService.ReadBytesStream`.
//!
//! NSH's native `Image` and `Video` views load local `file://` URLs directly.
//! For remote hosts, callers first check [`lookup_url`] against `Stat` metadata
//! so unchanged media files avoid re-streaming over SSH. Cache misses stream
//! chunks straight into a temp file via [`PendingPreviewFile`] and atomically
//! commit into the 64-entry LRU cache keyed by `(host_id, path, modified_ms, bytes)`.

use std::{
    collections::{HashMap, VecDeque, hash_map::DefaultHasher},
    fs::{self, File, OpenOptions},
    hash::{Hash, Hasher},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
};

const MAX_CACHED_FILES: usize = 64;
static NEXT_PENDING_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
struct CacheState {
    entries: HashMap<String, PathBuf>,
    order: VecDeque<String>,
}

impl CacheState {
    fn touch(&mut self, key: &str) {
        if let Some(pos) = self.order.iter().position(|item| item == key)
            && let Some(moved) = self.order.remove(pos)
        {
            self.order.push_back(moved);
        }
    }

    fn record(&mut self, key: String, file_path: PathBuf) {
        if self.entries.contains_key(&key) {
            self.touch(&key);
        } else {
            self.order.push_back(key.clone());
        }
        self.entries.insert(key, file_path);
        while self.order.len() > MAX_CACHED_FILES {
            if let Some(oldest) = self.order.pop_front()
                && let Some(removed) = self.entries.remove(&oldest)
            {
                let _ = fs::remove_file(removed);
            }
        }
    }
}

static CACHE: OnceLock<Mutex<CacheState>> = OnceLock::new();

fn cache_key(host_id: &str, path: &str, modified_ms: u64, bytes: u64) -> String {
    format!("{host_id}\0{path}\0{modified_ms}\0{bytes}")
}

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

fn final_cache_path(key: &str, path: &str, mime: &str) -> Result<PathBuf, String> {
    let mut hasher = DefaultHasher::new();
    key.hash(&mut hasher);
    let hash = hasher.finish();
    let ext = extension_for(path, mime);
    Ok(cache_dir()?.join(format!("{hash:016x}.{ext}")))
}

fn file_url(path: &Path) -> Result<String, String> {
    url::Url::from_file_path(path)
        .map(|u| u.to_string())
        .map_err(|_| "The cached preview path cannot be opened.".to_owned())
}

/// Look up an already-cached remote preview file using `Stat` metadata before streaming bytes.
/// Promotes hits in LRU order and prunes stale entries whose temp file was externally deleted.
pub(crate) fn lookup_url(
    host_id: &str,
    path: &str,
    modified_ms: u64,
    bytes: u64,
) -> Option<String> {
    let key = cache_key(host_id, path, modified_ms, bytes);
    let cache = CACHE.get_or_init(Default::default);
    let mut state = cache.lock().unwrap_or_else(|e| e.into_inner());
    let existing = state.entries.get(&key)?.clone();
    if existing.is_file() {
        state.touch(&key);
        return file_url(&existing).ok();
    }
    state.entries.remove(&key);
    if let Some(pos) = state.order.iter().position(|item| item == &key) {
        state.order.remove(pos);
    }
    None
}

/// Streaming temp file that writes incoming remote preview chunks directly to disk
/// and cleans up automatically if dropped before [`commit`].
pub(crate) struct PendingPreviewFile {
    temp_path: PathBuf,
    file: Option<File>,
    committed: bool,
}

impl PendingPreviewFile {
    pub(crate) fn create() -> Result<Self, String> {
        let dir = cache_dir()?;
        let seq = NEXT_PENDING_ID.fetch_add(1, Ordering::Relaxed);
        let temp_path = dir.join(format!("pending-{seq}.tmp"));
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
            .map_err(|e| format!("create pending preview file: {e}"))?;
        Ok(Self {
            temp_path,
            file: Some(file),
            committed: false,
        })
    }

    pub(crate) fn write_chunk(&mut self, bytes: &[u8]) -> Result<(), String> {
        let Some(file) = self.file.as_mut() else {
            return Err("pending preview file already closed".to_owned());
        };
        file.write_all(bytes)
            .map_err(|e| format!("write remote preview cache: {e}"))
    }

    pub(crate) fn commit(
        mut self,
        host_id: &str,
        path: &str,
        mime: &str,
        modified_ms: u64,
        bytes: u64,
    ) -> Result<String, String> {
        if let Some(mut file) = self.file.take() {
            file.flush()
                .map_err(|e| format!("flush remote preview cache: {e}"))?;
        }
        let key = cache_key(host_id, path, modified_ms, bytes);
        if let Some(url) = lookup_url(host_id, path, modified_ms, bytes) {
            return Ok(url);
        }
        let target = final_cache_path(&key, path, mime)?;
        fs::rename(&self.temp_path, &target)
            .map_err(|e| format!("commit remote preview cache: {e}"))?;
        self.committed = true;

        let cache = CACHE.get_or_init(Default::default);
        let mut state = cache.lock().unwrap_or_else(|e| e.into_inner());
        state.record(key, target.clone());
        drop(state);

        file_url(&target)
    }
}

impl Drop for PendingPreviewFile {
    fn drop(&mut self) {
        self.file.take();
        if !self.committed {
            let _ = fs::remove_file(&self.temp_path);
        }
    }
}

/// Store fetched remote media bytes in the bounded local temp cache and return
/// a `file://` URL suitable for NSH `Image` / `Video`.
#[cfg(test)]
pub(crate) fn store_and_url(
    host_id: &str,
    path: &str,
    mime: &str,
    modified_ms: u64,
    bytes: u64,
    data: &[u8],
) -> Result<String, String> {
    if let Some(url) = lookup_url(host_id, path, modified_ms, bytes) {
        return Ok(url);
    }
    let mut pending = PendingPreviewFile::create()?;
    pending.write_chunk(data)?;
    pending.commit(host_id, path, mime, modified_ms, bytes)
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
        assert_eq!(
            lookup_url("lan-mac", "docs/logo.svg", 1234, 6).as_deref(),
            Some(url1.as_str())
        );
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

    #[test]
    fn pending_preview_file_cleans_up_on_drop_and_commits_chunks() {
        let pending = PendingPreviewFile::create().expect("create pending");
        let temp_path = pending.temp_path.clone();
        assert!(temp_path.is_file());
        drop(pending);
        assert!(!temp_path.exists());

        let mut pending = PendingPreviewFile::create().expect("create pending 2");
        pending.write_chunk(b"hello ").expect("chunk 1");
        pending.write_chunk(b"world").expect("chunk 2");
        let url = pending
            .commit("lan-mac", "docs/streamed.png", "image/png", 9999, 11)
            .expect("commit");
        let path = url::Url::parse(&url).unwrap().to_file_path().unwrap();
        assert_eq!(fs::read(path).unwrap(), b"hello world");
    }
}
