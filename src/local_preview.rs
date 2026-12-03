//! Bounded per-process versioned `file://` symlink cache for local media previews.
//!
//! NSH's image loader keys its decoded and encoded caches strictly by the filesystem
//! path decoded from `file://` URLs (ignoring query strings and fragments). Returning
//! a raw `file:///path/to/image.png` therefore serves stale pixels whenever an image
//! is overwritten in place while the app is running.
//!
//! Each local `preview_url` call fingerprints `(path, size, mtime, [dev, ino, ctime])`
//! and maps that version to a lightweight symlink in a process-scoped temporary
//! directory. Unchanged files hit the same versioned path (preserving NSH's cache);
//! modified or atomically replaced files get a fresh path so NSH decodes the new
//! bytes immediately without copying media data on disk.

use std::{
    collections::{HashMap, VecDeque, hash_map::DefaultHasher},
    fs,
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::UNIX_EPOCH,
};

const MAX_CACHED_LINKS: usize = 256;
const MAX_STEM_LEN: usize = 80;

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

    fn record(&mut self, key: String, link_path: PathBuf, max_entries: usize) {
        if self.entries.contains_key(&key) {
            self.touch(&key);
        } else {
            self.order.push_back(key.clone());
        }
        self.entries.insert(key, link_path);
        while self.order.len() > max_entries {
            if let Some(oldest) = self.order.pop_front()
                && let Some(removed) = self.entries.remove(&oldest)
            {
                let _ = fs::remove_file(removed);
            }
        }
    }
}

static CACHE: OnceLock<Mutex<CacheState>> = OnceLock::new();

fn cache_dir() -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join(format!("termlevel-local-preview-{}", std::process::id()));
    fs::create_dir_all(&dir).map_err(|e| format!("create local preview dir: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    }
    Ok(dir)
}

fn file_url(path: &Path) -> Result<String, String> {
    url::Url::from_file_path(path)
        .map(|url| url.to_string())
        .map_err(|_| "The file path cannot be opened.".to_owned())
}

fn modified_stamp(meta: &fs::Metadata) -> (bool, u64, u32) {
    match meta.modified() {
        Ok(time) => match time.duration_since(UNIX_EPOCH) {
            Ok(delta) => (true, delta.as_secs(), delta.subsec_nanos()),
            Err(err) => {
                let delta = err.duration();
                (false, delta.as_secs(), delta.subsec_nanos())
            }
        },
        Err(_) => (false, 0, 0),
    }
}

fn version_hash(path: &Path, meta: &fs::Metadata) -> u64 {
    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    meta.len().hash(&mut hasher);
    modified_stamp(meta).hash(&mut hasher);
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        meta.dev().hash(&mut hasher);
        meta.ino().hash(&mut hasher);
        meta.ctime().hash(&mut hasher);
        meta.ctime_nsec().hash(&mut hasher);
    }
    hasher.finish()
}

fn sanitize_component(input: &str) -> String {
    input
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '@' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn density_suffix(stem: &str) -> Option<&str> {
    let at = stem.rfind('@')?;
    let suffix = &stem[at..];
    let digits = suffix.strip_prefix('@')?.strip_suffix('x')?;
    (!digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())).then_some(suffix)
}

fn link_name(hash: u64, path: &Path) -> String {
    let raw_stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(sanitize_component)
        .unwrap_or_default();
    let stem = if raw_stem.len() > MAX_STEM_LEN {
        if let Some(suffix) = density_suffix(&raw_stem) {
            let keep = MAX_STEM_LEN.saturating_sub(suffix.len());
            format!("{}{}", &raw_stem[..keep], suffix)
        } else {
            raw_stem[..MAX_STEM_LEN].to_owned()
        }
    } else if raw_stem.is_empty() {
        "preview".to_owned()
    } else {
        raw_stem
    };
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            e.chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .take(12)
                .collect::<String>()
        })
        .unwrap_or_default();
    if ext.is_empty() {
        format!("{hash:016x}-{stem}")
    } else {
        format!("{hash:016x}-{stem}.{ext}")
    }
}

fn materialize_link(target: &Path, link_path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    match std::os::unix::fs::symlink(target, link_path) {
        Ok(()) => return Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
            if fs::read_link(link_path).ok().as_deref() == Some(target) {
                return Ok(());
            }
            let _ = fs::remove_file(link_path);
            return std::os::unix::fs::symlink(target, link_path);
        }
        Err(_) => {}
    }
    match fs::hard_link(target, link_path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(_) => fs::copy(target, link_path).map(|_| ()),
    }
}

fn versioned_file_url_in(
    path: &Path,
    dir: &Path,
    cache: &Mutex<CacheState>,
    max_entries: usize,
) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|_| "The file path cannot be opened.".to_owned())?;
    let hash = version_hash(path, &meta);
    let key = format!("{hash:016x}\0{}", path.display());

    {
        let mut state = cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = state.entries.get(&key).cloned() {
            if existing.is_file() {
                state.touch(&key);
                return file_url(&existing);
            }
            state.entries.remove(&key);
            if let Some(pos) = state.order.iter().position(|item| item == &key) {
                state.order.remove(pos);
            }
        }
    }

    let link_path = dir.join(link_name(hash, path));
    if materialize_link(path, &link_path).is_err() {
        return file_url(path);
    }

    let mut state = cache.lock().unwrap_or_else(|e| e.into_inner());
    state.record(key, link_path.clone(), max_entries);
    drop(state);

    file_url(&link_path)
}

/// Return a versioned `file://` URL for an existing local regular file so NSH's
/// path-keyed image cache reloads immediately whenever the file changes on disk.
pub(crate) fn versioned_file_url(path: &Path) -> Result<String, String> {
    let dir = match cache_dir() {
        Ok(dir) => dir,
        Err(_) => return file_url(path),
    };
    let cache = CACHE.get_or_init(Default::default);
    versioned_file_url_in(path, &dir, cache, MAX_CACHED_LINKS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    fn temp_test_dir(label: &str) -> PathBuf {
        let id = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "termlevel-local-preview-test-{}-{label}-{id}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create test dir");
        dir
    }

    #[test]
    fn unchanged_file_reuses_url_and_overwrite_invalidates_url() {
        let root = temp_test_dir("overwrite");
        let cache_dir = root.join("cache");
        fs::create_dir_all(&cache_dir).expect("cache dir");
        let file = root.join("hero@2x.png");
        fs::write(&file, b"v1-bytes").expect("write v1");

        let cache = Mutex::new(CacheState::default());
        let url1 = versioned_file_url_in(&file, &cache_dir, &cache, 16).expect("url1");
        let url2 = versioned_file_url_in(&file, &cache_dir, &cache, 16).expect("url2");
        assert_eq!(url1, url2);
        assert!(url1.ends_with("hero@2x.png"));

        // Overwrite with different content/length.
        fs::write(&file, b"v2-updated-bytes").expect("write v2");
        let url3 = versioned_file_url_in(&file, &cache_dir, &cache, 16).expect("url3");
        assert_ne!(url1, url3);
        let resolved = url::Url::parse(&url3).unwrap().to_file_path().unwrap();
        assert_eq!(fs::read(resolved).unwrap(), b"v2-updated-bytes");

        // Atomic rename replacement with identical length still produces a fresh URL on Unix.
        let staged = root.join("hero.tmp");
        fs::write(&staged, b"v3-updated-bytes").expect("write staged");
        fs::rename(&staged, &file).expect("rename over target");
        let url4 = versioned_file_url_in(&file, &cache_dir, &cache, 16).expect("url4");
        assert_ne!(url3, url4);
        let resolved4 = url::Url::parse(&url4).unwrap().to_file_path().unwrap();
        assert_eq!(fs::read(resolved4).unwrap(), b"v3-updated-bytes");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn lru_eviction_removes_oldest_temp_link() {
        let root = temp_test_dir("evict");
        let cache_dir = root.join("cache");
        fs::create_dir_all(&cache_dir).expect("cache dir");
        let a = root.join("a.png");
        let b = root.join("b.png");
        let c = root.join("c.png");
        fs::write(&a, b"aaa").expect("write a");
        fs::write(&b, b"bbb").expect("write b");
        fs::write(&c, b"ccc").expect("write c");

        let cache = Mutex::new(CacheState::default());
        let url_a = versioned_file_url_in(&a, &cache_dir, &cache, 2).expect("url a");
        let url_b = versioned_file_url_in(&b, &cache_dir, &cache, 2).expect("url b");
        let path_a = url::Url::parse(&url_a).unwrap().to_file_path().unwrap();
        let path_b = url::Url::parse(&url_b).unwrap().to_file_path().unwrap();
        assert!(path_a.exists());
        assert!(path_b.exists());

        let url_c = versioned_file_url_in(&c, &cache_dir, &cache, 2).expect("url c");
        let path_c = url::Url::parse(&url_c).unwrap().to_file_path().unwrap();
        assert!(!path_a.exists());
        assert!(path_b.exists());
        assert!(path_c.exists());

        let _ = fs::remove_dir_all(&root);
    }
}
