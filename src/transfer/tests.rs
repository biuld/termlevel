use super::{
    context::inject_staged_paths,
    scan::{is_compressible_path, normalize_local_inputs, scan_local_paths, shell_escape_paths},
};
use crate::core_client::shared_runtime;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

static NEXT_DIR: AtomicU64 = AtomicU64::new(1);

struct TempDir(PathBuf);
impl TempDir {
    fn new(tag: &str) -> Self {
        let id = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "termlevel-client-transfer-{tag}-{}-{id}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Self(dir.canonicalize().unwrap())
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn scan_filters_ds_store_and_preserves_empty_dirs() {
    let tmp = TempDir::new("scan");
    let proj = tmp.0.join("bundle");
    fs::create_dir_all(proj.join("empty")).unwrap();
    fs::create_dir_all(proj.join("sub")).unwrap();
    fs::write(proj.join(".DS_Store"), b"mac-junk").unwrap();
    fs::write(proj.join("sub/.DS_Store"), b"mac-junk").unwrap();
    fs::write(proj.join("sub/shot.png"), b"pngdata").unwrap();

    let scan = scan_local_paths(&[proj]).expect("scan");
    assert!(scan.dirs.contains(&"bundle".to_owned()));
    assert!(scan.dirs.contains(&"bundle/empty".to_owned()));
    assert!(scan.dirs.contains(&"bundle/sub".to_owned()));
    assert_eq!(scan.files.len(), 1);
    assert_eq!(scan.files[0].rel_path, "bundle/sub/shot.png");
    assert_eq!(scan.total_bytes, 7);
}

#[test]
fn adaptive_compression_skips_images_and_archives() {
    assert!(!is_compressible_path(Path::new("screenshot.PNG")));
    assert!(!is_compressible_path(Path::new("archive.tar.gz")));
    assert!(!is_compressible_path(Path::new("clip.mp4")));
    assert!(is_compressible_path(Path::new("main.rs")));
    assert!(is_compressible_path(Path::new("server.log")));
    assert!(is_compressible_path(Path::new("README.md")));
}

#[test]
fn uri_normalization_and_shell_escaping() {
    let paths = normalize_local_inputs(&["file:///tmp/hello%20world.png".into()]).unwrap();
    assert_eq!(paths, vec![PathBuf::from("/tmp/hello world.png")]);

    let escaped = shell_escape_paths(&["/tmp/a'b.png".into(), "/tmp/shot 2.png".into()]);
    assert_eq!(escaped, "'/tmp/a'\\''b.png' '/tmp/shot 2.png' ");
}

#[test]
fn inject_staged_paths_runs_safely_inside_shared_tokio_runtime() {
    // Regression guard: `inject_staged_paths` is awaited inside `shared_runtime().spawn(...)`
    // after clipboard image staging and terminal file drops. Calling `block_on` from a Tokio
    // worker panicked and left transfers stuck running at ~99%.
    let handle = shared_runtime().spawn(async {
        inject_staged_paths("unknown-host::session-1", &["/tmp/clipboard-1.png".into()]).await;
    });
    shared_runtime()
        .block_on(handle)
        .expect("inject_staged_paths must not panic inside Tokio runtime");
}
