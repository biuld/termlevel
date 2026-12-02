use std::fs;
use std::io::Write;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::super::watch::{self, GIT_REFRESH_MARKER};
use super::*;

fn make_temp_dir(prefix: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("termlevel-{prefix}-{nanos}"));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn wait_for_file(id: u32, path: &str, timeout: Duration) -> bool {
    let until = Instant::now() + timeout;
    while Instant::now() < until {
        if poll(id).iter().any(|p| p == path) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    false
}

fn wait_for_dir(id: u32, directory: &str, timeout: Duration) -> bool {
    let until = Instant::now() + timeout;
    while Instant::now() < until {
        if watch::poll(id).iter().any(|ready| ready == directory) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    false
}

#[test]
fn repeated_writes_on_an_open_handle_wake_markdown_preview() {
    let dir = make_temp_dir("file-watch-stream");
    let file = dir.join("notes.md");
    fs::write(&file, "# Initial\n").unwrap();
    let id = open();
    install(id, dir.to_str().unwrap(), &["notes.md".into()]);
    let mut handle = fs::OpenOptions::new().append(true).open(&file).unwrap();
    for revision in 0..5 {
        writeln!(handle, "Update {revision}").unwrap();
        handle.sync_all().unwrap();
        assert!(
            wait_for_file(id, "notes.md", Duration::from_secs(2)),
            "open handle write {revision} must trigger a reload"
        );
    }
    close(id);
    drop(handle);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn sibling_file_churn_in_parent_dir_does_not_wake_unrelated_open_files() {
    let dir = make_temp_dir("file-watch-sibling");
    let open_file = dir.join("open.txt");
    fs::write(&open_file, "stable\n").unwrap();

    let id = open();
    let root = dir.to_str().unwrap();
    install(id, root, &["open.txt".to_owned()]);

    // Create, write, rename, and delete unrelated sibling files in the same directory.
    let sibling_tmp = dir.join(".build.tmp");
    let sibling_out = dir.join("artifact.o");
    fs::write(&sibling_tmp, "noise").unwrap();
    fs::rename(&sibling_tmp, &sibling_out).unwrap();
    fs::remove_file(&sibling_out).unwrap();

    std::thread::sleep(Duration::from_millis(200));
    assert!(
        poll(id).is_empty(),
        "unrelated sibling churn must not wake unchanged open files"
    );

    // Now atomically replace the actual watched file and verify it still wakes cleanly.
    let replacement = dir.join(".open.tmp");
    fs::write(&replacement, "updated\n").unwrap();
    fs::rename(&replacement, &open_file).unwrap();

    let fired = wait_for_file(id, "open.txt", Duration::from_secs(3));
    close(id);
    let _ = fs::remove_dir_all(&dir);
    assert!(fired, "atomic rename of watched file should still trigger");
}

#[test]
fn atomic_save_truncate_and_recreate_in_populated_dir_survive_without_reinstall() {
    let dir = make_temp_dir("file-watch-populated");
    fs::write(dir.join("aaa_sibling.txt"), "sibling\n").unwrap();
    fs::write(dir.join("bbb_sibling.txt"), "sibling\n").unwrap();
    fs::create_dir_all(dir.join("nested/deep")).unwrap();
    fs::write(dir.join("nested/deep/file.txt"), "deep\n").unwrap();
    let open_file = dir.join("open.txt");
    fs::write(&open_file, "v1\n").unwrap();

    let id = open();
    let root = dir.to_str().unwrap();
    install(id, root, &["open.txt".to_owned()]);

    // 1. Atomic save (temp file + rename over open.txt).
    let tmp = dir.join(".open.tmp");
    fs::write(&tmp, "v2 atomic\n").unwrap();
    fs::rename(&tmp, &open_file).unwrap();
    assert!(
        wait_for_file(id, "open.txt", Duration::from_secs(2)),
        "atomic save in populated dir must wake open.txt"
    );

    // 2. Follow-up in-place write WITHOUT calling install() again.
    std::thread::sleep(Duration::from_millis(100));
    let _ = poll(id);
    let mut handle = fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(&open_file)
        .unwrap();
    handle.write_all(b"v3 in-place\n").unwrap();
    handle.sync_all().unwrap();
    drop(handle);
    assert!(
        wait_for_file(id, "open.txt", Duration::from_secs(2)),
        "in-place write after atomic save must trigger without re-install"
    );

    // 3. Zero-byte truncate (O_TRUNC without write).
    std::thread::sleep(Duration::from_millis(80));
    let _ = poll(id);
    fs::write(&open_file, "").unwrap();
    assert!(
        wait_for_file(id, "open.txt", Duration::from_secs(2)),
        "zero-byte truncate must wake open.txt"
    );

    // 4. Delete and recreate, followed by another in-place write.
    std::thread::sleep(Duration::from_millis(80));
    let _ = poll(id);
    fs::remove_file(&open_file).unwrap();
    assert!(
        wait_for_file(id, "open.txt", Duration::from_secs(2)),
        "delete must wake open.txt"
    );

    std::thread::sleep(Duration::from_millis(100));
    let _ = poll(id);
    fs::write(&open_file, "v4 recreated\n").unwrap();
    assert!(
        wait_for_file(id, "open.txt", Duration::from_secs(2)),
        "recreating open.txt must wake open.txt"
    );

    std::thread::sleep(Duration::from_millis(100));
    let _ = poll(id);
    let mut handle = fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(&open_file)
        .unwrap();
    handle.write_all(b"v5 after recreate\n").unwrap();
    handle.sync_all().unwrap();
    drop(handle);
    assert!(
        wait_for_file(id, "open.txt", Duration::from_secs(2)),
        "in-place write after recreate must trigger without re-install"
    );

    close(id);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn fsevents_covers_collapsed_subdirs_git_metadata_and_filters_build_noise() {
    let dir = make_temp_dir("dir-watch-fsevents");
    let collapsed = dir.join("collapsed/sub");
    let target_dir = dir.join("target/debug");
    let git_dir = dir.join(".git");
    let git_objects = git_dir.join("objects/ab");
    let src = dir.join("src");
    fs::create_dir_all(&collapsed).unwrap();
    fs::create_dir_all(&target_dir).unwrap();
    fs::create_dir_all(&git_objects).unwrap();
    fs::create_dir_all(&src).unwrap();

    let watch_id = watch::open();
    let root = dir.to_str().unwrap();
    let notes = watch::install(watch_id, root, &[String::new(), "src".to_owned()]);
    assert!(notes.is_empty());

    // 1. Creating a subdirectory and follow-up file in root wakes root ("").
    fs::create_dir(dir.join("new_folder")).unwrap();
    assert!(
        wait_for_dir(watch_id, "", Duration::from_secs(2)),
        "creating a subdir must trigger root watch"
    );
    std::thread::sleep(Duration::from_millis(80));
    let _ = watch::poll(watch_id);
    fs::write(dir.join("after_mkdir.txt"), "ok").unwrap();
    assert!(
        wait_for_dir(watch_id, "", Duration::from_secs(2)),
        "root watch must remain active after subdir creation"
    );

    // 2. Writing inside a collapsed subdirectory emits GIT_REFRESH_MARKER only
    //    (waking Changes / Git badges without re-listing root or the collapsed folder).
    std::thread::sleep(Duration::from_millis(80));
    let _ = watch::poll(watch_id);
    fs::write(collapsed.join("deep_new.txt"), "hello").unwrap();
    let until = Instant::now() + Duration::from_secs(2);
    let mut saw_git = false;
    while Instant::now() < until {
        let ready = watch::poll(watch_id);
        assert!(
            !ready
                .iter()
                .any(|d| d.is_empty() || d == "collapsed" || d == "collapsed/sub"),
            "collapsed subdir write must not re-list root or collapsed folders: {ready:?}"
        );
        if ready.iter().any(|d| d == GIT_REFRESH_MARKER) {
            saw_git = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(
        saw_git,
        "collapsed subdir change should emit GIT_REFRESH_MARKER"
    );

    // 3. Updating `.git/HEAD` emits GIT_REFRESH_MARKER immediately.
    std::thread::sleep(Duration::from_millis(80));
    let _ = watch::poll(watch_id);
    fs::write(git_dir.join("HEAD"), "ref: refs/heads/feature\n").unwrap();
    assert!(
        wait_for_dir(watch_id, GIT_REFRESH_MARKER, Duration::from_secs(2)),
        ".git/HEAD update must emit GIT_REFRESH_MARKER"
    );

    // 4. Heavy build/VCS noise (`target/`, `.git/objects/`, `.git/index.lock`) is ignored.
    std::thread::sleep(Duration::from_millis(80));
    let _ = watch::poll(watch_id);
    fs::write(target_dir.join("artifact.o"), "noise").unwrap();
    fs::write(git_objects.join("cdef01"), "blob").unwrap();
    fs::write(git_dir.join("index.lock"), "lock").unwrap();
    std::thread::sleep(Duration::from_millis(200));
    assert!(
        watch::poll(watch_id).is_empty(),
        "build and git-object noise must be filtered out"
    );

    // 5. Deleting and recreating an expanded folder continues watching it without re-install.
    fs::remove_dir_all(&src).unwrap();
    assert!(
        wait_for_dir(watch_id, "", Duration::from_secs(2)),
        "removing expanded subdir triggers root"
    );
    std::thread::sleep(Duration::from_millis(80));
    let _ = watch::poll(watch_id);
    fs::create_dir(&src).unwrap();
    assert!(
        wait_for_dir(watch_id, "", Duration::from_secs(2)),
        "recreating expanded subdir triggers root"
    );
    std::thread::sleep(Duration::from_millis(80));
    let _ = watch::poll(watch_id);
    fs::write(src.join("reborn.rs"), "fn main() {}\n").unwrap();
    assert!(
        wait_for_dir(watch_id, "src", Duration::from_secs(2)),
        "new file in recreated expanded dir must fire without client re-install"
    );

    watch::close(watch_id);
    let _ = fs::remove_dir_all(&dir);
}
