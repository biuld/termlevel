//! Versioned `file://` URL helper for local media previews.
//!
//! NSH 0.11.1 (`#8002` / `#8074`) stamps unbundled local image files by `(size, mtime)`
//! inside its image loader and parses `file://` URLs via `url::Url::to_file_path`
//! (ignoring query strings). Appending a lightweight `?v=<fingerprint>` query to local
//! image URLs notifies mounted `<Image>` views and `image-loader.ts` immediately when
//! a file changes on disk, without creating temporary symlink directories on disk.

use std::{
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    path::Path,
    time::UNIX_EPOCH,
};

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

fn is_image_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "png"
                    | "jpg"
                    | "jpeg"
                    | "gif"
                    | "webp"
                    | "svg"
                    | "bmp"
                    | "ico"
                    | "avif"
                    | "heic"
                    | "heif"
                    | "tif"
                    | "tiff"
            )
        })
}

/// Return a `file://` URL for an existing local regular file. Local images include
/// a `?v=<fingerprint>` query so mounted `<Image>` views reload immediately when
/// the file changes on disk while NSH 0.11.1's loader re-validates the real file.
/// Non-image media (video/audio) return a plain `file://` URL for `AVFoundation`.
pub(crate) fn versioned_file_url(path: &Path) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|_| "The file path cannot be opened.".to_owned())?;
    let mut url =
        url::Url::from_file_path(path).map_err(|_| "The file path cannot be opened.".to_owned())?;
    if is_image_path(path) {
        let hash = version_hash(path, &meta);
        url.set_query(Some(&format!("v={hash:016x}")));
    }
    Ok(url.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
    };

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
    fn unchanged_image_reuses_url_and_overwrite_invalidates_query_while_resolving_real_path() {
        let root = temp_test_dir("overwrite");
        let file = root.join("hero@2x.png");
        fs::write(&file, b"v1-bytes").expect("write v1");

        let url1 = versioned_file_url(&file).expect("url1");
        let url2 = versioned_file_url(&file).expect("url2");
        assert_eq!(url1, url2);
        let parsed1 = url::Url::parse(&url1).unwrap();
        assert!(parsed1.query().is_some_and(|q| q.starts_with("v=")));
        assert_eq!(parsed1.to_file_path().unwrap(), file);

        // Overwrite with different content/length.
        fs::write(&file, b"v2-updated-bytes").expect("write v2");
        let url3 = versioned_file_url(&file).expect("url3");
        assert_ne!(url1, url3);
        assert_eq!(
            url::Url::parse(&url3).unwrap().to_file_path().unwrap(),
            file
        );

        // Atomic rename replacement with identical length still changes fingerprint on Unix.
        let staged = root.join("hero.tmp");
        fs::write(&staged, b"v3-updated-bytes").expect("write staged");
        fs::rename(&staged, &file).expect("rename over target");
        let url4 = versioned_file_url(&file).expect("url4");
        assert_ne!(url3, url4);
        assert_eq!(
            url::Url::parse(&url4).unwrap().to_file_path().unwrap(),
            file
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn non_image_media_uses_plain_file_url_without_query() {
        let root = temp_test_dir("media");
        let video = root.join("clip.mp4");
        fs::write(&video, b"fake-mp4").expect("write video");

        let video_url = versioned_file_url(&video).expect("video url");
        let parsed = url::Url::parse(&video_url).unwrap();
        assert_eq!(parsed.query(), None);
        assert_eq!(parsed.to_file_path().unwrap(), video);

        let _ = fs::remove_dir_all(&root);
    }
}
