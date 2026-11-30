use std::fs;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::*;

#[test]
fn sibling_file_churn_in_parent_dir_does_not_wake_unrelated_open_files() {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("termlevel-file-watch-sibling-{nanos}"));
    fs::create_dir_all(&dir).unwrap();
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

    std::thread::sleep(Duration::from_millis(300));
    assert!(
        poll(id).is_empty(),
        "unrelated sibling churn must not wake unchanged open files"
    );

    // Now atomically replace the actual watched file and verify it still wakes cleanly.
    let replacement = dir.join(".open.tmp");
    fs::write(&replacement, "updated\n").unwrap();
    fs::rename(&replacement, &open_file).unwrap();

    let until = Instant::now() + Duration::from_secs(5);
    let mut fired = false;
    while Instant::now() < until {
        if poll(id).iter().any(|p| p == "open.txt") {
            fired = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    close(id);
    let _ = fs::remove_dir_all(&dir);
    assert!(fired, "atomic rename of watched file should still trigger");
}
