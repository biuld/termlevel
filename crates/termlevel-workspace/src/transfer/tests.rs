use super::{
    hash_file_full,
    io::{DownloadReader, UploadWriter, abort_upload, prepare_upload},
    plan::{create_dir_batch, list_tree, plan_upload},
    staging::{
        cleanup_expired_at, ensure_staging_dir_at, sanitize_filename, unique_staging_target,
    },
};
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use termlevel_protocol::pb::UploadPlanItem;

static NEXT_TEST_DIR: AtomicU64 = AtomicU64::new(1);

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let id = NEXT_TEST_DIR.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "termlevel-transfer-test-{label}-{}-{id}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir.canonicalize().expect("canonical temp dir"))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn upload_commit_resume_and_conflict_policies() {
    let tmp = TempDir::new("upload");
    let root = tmp.0.to_string_lossy().into_owned();
    let payload: Vec<u8> = (0..700_000u32).map(|i| (i % 251) as u8).collect();
    let digest = blake3::hash(&payload);

    // 1. Interrupted upload writes first 300 KiB into .part, then resumes cleanly.
    let split = 300 * 1024;
    {
        let mut w = UploadWriter::open_workspace(
            &root,
            "",
            "assets/photo.png",
            "xfer-resume-1",
            0,
            payload.len() as u64,
            false,
            1_700_000_000_000,
            "overwrite",
        )
        .expect("open workspace writer");
        w.write_chunk(0, &payload[..split]).expect("write part 1");
        // Drop without commit — .part stays for resume.
    }

    let prep = prepare_upload(
        &root,
        "",
        "assets/photo.png",
        payload.len() as u64,
        "xfer-resume-1",
        "overwrite",
    )
    .expect("prepare resume");
    assert!(!prep.skipped);
    assert_eq!(prep.resume_offset, split as u64);
    assert_eq!(
        prep.resume_blake3,
        blake3::hash(&payload[..split]).as_bytes()
    );

    let mut w2 = UploadWriter::open_workspace(
        &root,
        "",
        &prep.resolved_rel_path,
        "xfer-resume-1",
        prep.resume_offset,
        payload.len() as u64,
        false,
        1_700_000_000_000,
        "overwrite",
    )
    .expect("open resumed writer");
    w2.write_chunk(split as u64, &payload[split..])
        .expect("write remaining");
    let res = w2.commit(digest.as_bytes()).expect("commit resumed file");
    assert_eq!(res.final_path, "assets/photo.png");
    assert_eq!(res.bytes, payload.len() as u64);
    assert_eq!(res.blake3, digest.as_bytes());
    assert_eq!(fs::read(tmp.0.join("assets/photo.png")).unwrap(), payload);

    // 2. Plan upload detects unchanged existing file.
    let plan = plan_upload(
        &root,
        "",
        &[
            UploadPlanItem {
                rel_path: "assets/photo.png".into(),
                kind: "file".into(),
                size: payload.len() as u64,
                modified_ms: res.modified_ms,
            },
            UploadPlanItem {
                rel_path: "../escape.txt".into(),
                kind: "file".into(),
                size: 10,
                modified_ms: 0,
            },
        ],
    )
    .expect("plan upload");
    assert_eq!(plan.len(), 2);
    assert!(plan[0].exists);
    assert!(plan[0].unchanged);
    assert!(plan[1].error.is_some());

    // 3. Conflict policies: skip and keep_both.
    let skipped = prepare_upload(&root, "", "assets/photo.png", 5, "xfer-skip", "skip").unwrap();
    assert!(skipped.skipped);

    let keep = prepare_upload(&root, "", "assets/photo.png", 5, "xfer-keep", "keep_both").unwrap();
    assert!(!keep.skipped);
    assert_eq!(keep.resolved_rel_path, "assets/photo (1).png");

    // 4. Abort cleans up .part file.
    {
        let mut w = UploadWriter::open_workspace(
            &root,
            "",
            "assets/abort.bin",
            "xfer-abort",
            0,
            100,
            false,
            0,
            "overwrite",
        )
        .unwrap();
        w.write_chunk(0, b"partial").unwrap();
    }
    abort_upload(&root, "", "assets/abort.bin", "xfer-abort").expect("abort upload");
    assert!(
        !tmp.0
            .join("assets/.termlevel-xfer.xfer-abort.part")
            .exists()
    );
}

#[test]
fn download_stream_and_verified_resume_or_restart() {
    let tmp = TempDir::new("download");
    let root = tmp.0.to_string_lossy().into_owned();
    let payload: Vec<u8> = (0..600_000u32).map(|i| ((i * 7) % 256) as u8).collect();
    fs::write(tmp.0.join("bundle.bin"), &payload).unwrap();
    let expected = blake3::hash(&payload);

    // Valid resume from 200 KiB.
    let resume_at = 200 * 1024usize;
    let prefix_hash = blake3::hash(&payload[..resume_at]);
    let mut reader = DownloadReader::open(
        &root,
        "bundle.bin",
        resume_at as u64,
        prefix_hash.as_bytes(),
    )
    .expect("open resumed download");
    let mut rebuilt = payload[..resume_at].to_vec();
    let mut final_hash = Vec::new();
    while let Some(chunk) = reader.next_chunk().expect("read chunk") {
        assert_eq!(chunk.offset, rebuilt.len() as u64);
        rebuilt.extend_from_slice(&chunk.data);
        if chunk.eof {
            final_hash = chunk.final_blake3;
        }
    }
    assert_eq!(rebuilt, payload);
    assert_eq!(final_hash, expected.as_bytes());

    // Mismatched resume hash rewinds cleanly to offset 0.
    let bad_hash = [0xAAu8; 32];
    let mut reader = DownloadReader::open(&root, "bundle.bin", resume_at as u64, &bad_hash)
        .expect("open restarted download");
    let first = reader.next_chunk().unwrap().unwrap();
    assert_eq!(first.offset, 0);
}

#[test]
fn list_tree_and_create_dir_batch_handle_empty_dirs_and_symlinks() {
    let tmp = TempDir::new("tree");
    let outside = TempDir::new("outside");
    let root = tmp.0.to_string_lossy().into_owned();

    create_dir_batch(&root, "", &["a/empty".into(), "a/sub".into()]).expect("create dirs");
    fs::write(tmp.0.join("a/sub/hello.txt"), b"hello").unwrap();
    fs::write(outside.0.join("secret.txt"), b"secret").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(outside.0.join("secret.txt"), tmp.0.join("a/escape_link")).unwrap();

    let entries = list_tree(&root, "a", 1000).expect("list tree");
    assert!(
        entries
            .iter()
            .any(|e| e.rel_path == "empty" && e.kind == "directory")
    );
    assert!(
        entries
            .iter()
            .any(|e| e.rel_path == "sub/hello.txt" && e.kind == "file" && e.size == 5)
    );
    #[cfg(unix)]
    assert!(
        entries
            .iter()
            .any(|e| e.rel_path == "escape_link" && e.skipped_symlink)
    );
}

#[test]
fn staging_sanitizes_filenames_deduplicates_and_expires_old_entries() {
    let tmp = TempDir::new("staging");
    ensure_staging_dir_at(&tmp.0, Duration::from_secs(3600)).expect("ensure staging");

    assert_eq!(sanitize_filename("../../evil\nname.png"), "evilname.png");
    assert_eq!(sanitize_filename("..."), "upload.bin");

    let first = unique_staging_target(&tmp.0, "shot.png");
    fs::write(&first, b"1").unwrap();
    let second = unique_staging_target(&tmp.0, "shot.png");
    assert_ne!(first, second);
    assert!(second.to_string_lossy().ends_with(".png"));

    let old_file = tmp.0.join("expired.png");
    fs::write(&old_file, b"old").unwrap();
    let old_time = UNIX_EPOCH + Duration::from_secs(1_000_000);
    let _ = fs::OpenOptions::new()
        .write(true)
        .open(&old_file)
        .unwrap()
        .set_modified(old_time);

    cleanup_expired_at(&tmp.0, Duration::from_secs(60), SystemTime::now());
    assert!(!old_file.exists());
    assert!(first.exists());

    // Sanity check hash_file_full.
    let (h, len) = hash_file_full(&first).unwrap();
    assert_eq!(len, 1);
    assert_eq!(h, *blake3::hash(b"1").as_bytes());
}
