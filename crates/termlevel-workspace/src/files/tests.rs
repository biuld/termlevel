use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use std::time::{Duration, Instant};

use super::content::{read_file, save_file};
use super::list::list_dir;
use super::path::{locate, relative, terminal_directory};
use super::watch;

static TEMP: AtomicU64 = AtomicU64::new(0);

struct TempDir(PathBuf);
impl TempDir {
    fn new() -> Self {
        let n = TEMP.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("termlevel-files-{nanos}-{n}"));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
    fn path(&self) -> &str {
        self.0.to_str().unwrap()
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn sorts_directories_before_files_and_marks_hidden() {
    let dir = TempDir::new();
    fs::create_dir(dir.0.join("zeta")).unwrap();
    fs::write(dir.0.join("b.txt"), "b").unwrap();
    fs::write(dir.0.join("a.txt"), "a").unwrap();
    fs::write(dir.0.join(".secret"), "s").unwrap();
    let listing = list_dir(dir.path(), "").unwrap();
    let names: Vec<_> = listing
        .entries
        .iter()
        .map(|entry| entry.name.as_str())
        .collect();
    assert_eq!(names, ["zeta", ".secret", "a.txt", "b.txt"]);
    assert!(listing.entries[1].hidden);
    assert!(!listing.entries[2].hidden);
    assert_eq!(listing.entries[0].kind, "directory");
    assert_eq!(listing.entries[2].kind, "file");
}

#[test]
fn rejects_a_path_that_leaves_the_root() {
    let dir = TempDir::new();
    assert!(locate(dir.path(), "../").is_err());
    assert!(list_dir(dir.path(), "..").is_err());
}

#[test]
fn refuses_to_list_a_symlink_that_leaves_the_root() {
    let dir = TempDir::new();
    let outside = TempDir::new();
    fs::write(outside.0.join("outside.txt"), "no").unwrap();
    symlink(&outside.0, dir.0.join("escape")).unwrap();
    let listing = list_dir(dir.path(), "escape").unwrap();
    assert_eq!(
        listing.unreadable.as_deref(),
        Some("The link leaves this folder.")
    );
}

#[test]
fn lists_a_symlink_whose_target_stays_inside() {
    let dir = TempDir::new();
    fs::create_dir(dir.0.join("real")).unwrap();
    fs::write(dir.0.join("real/note.txt"), "hi").unwrap();
    symlink(dir.0.join("real"), dir.0.join("alias")).unwrap();
    let listing = list_dir(dir.path(), "alias").unwrap();
    assert_eq!(listing.entries.len(), 1);
    assert_eq!(listing.entries[0].name, "note.txt");
}

#[test]
fn reports_an_unreadable_directory() {
    let dir = TempDir::new();
    let locked = dir.0.join("locked");
    fs::create_dir(&locked).unwrap();
    let mut perms = fs::metadata(&locked).unwrap().permissions();
    perms.set_mode(0o0);
    fs::set_permissions(&locked, perms).unwrap();
    let listing = list_dir(dir.path(), "locked").unwrap();
    assert!(listing.unreadable.is_some());
    let mut perms = fs::metadata(&locked).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&locked, perms).unwrap();
}

#[test]
fn truncates_a_directory_past_the_entry_cap() {
    let dir = TempDir::new();
    for index in 0..=super::list::MAX_ENTRIES {
        fs::write(dir.0.join(format!("f{index:05}")), "x").unwrap();
    }
    let listing = list_dir(dir.path(), "").unwrap();
    assert!(listing.truncated);
    assert_eq!(listing.entries.len(), super::list::MAX_ENTRIES);
    assert_eq!(listing.entries[0].name, "f00000");
    assert_eq!(
        listing.entries[super::list::MAX_ENTRIES - 1].name,
        format!("f{:05}", super::list::MAX_ENTRIES - 1)
    );
}

#[test]
fn reads_text_and_rejects_a_stale_save() {
    let dir = TempDir::new();
    fs::write(dir.0.join("note.txt"), "hello").unwrap();
    let read = read_file(dir.path(), "note.txt").unwrap();
    assert_eq!(read.text, "hello");
    assert!(!read.binary);
    let saved = save_file(
        dir.path(),
        "note.txt",
        "edited".into(),
        read.modified_ms,
        read.bytes,
    )
    .unwrap();
    assert_eq!(saved.text, "edited");
    assert!(
        save_file(
            dir.path(),
            "note.txt",
            "again".into(),
            read.modified_ms,
            read.bytes
        )
        .is_err()
    );
}

#[test]
fn rejects_saving_text_past_the_size_limit() {
    let dir = TempDir::new();
    fs::write(dir.0.join("small.txt"), "hi").unwrap();
    let read = read_file(dir.path(), "small.txt").unwrap();
    let oversized = "a".repeat(super::content::MAX_BYTES as usize + 1);
    let err = save_file(
        dir.path(),
        "small.txt",
        oversized,
        read.modified_ms,
        read.bytes,
    )
    .unwrap_err();
    assert_eq!(err, "The file is too large to save here.");
    assert_eq!(fs::read_to_string(dir.0.join("small.txt")).unwrap(), "hi");
}

#[test]
fn treats_a_nul_as_binary() {
    let dir = TempDir::new();
    fs::write(dir.0.join("blob"), [b'a', 0, b'b']).unwrap();
    let read = read_file(dir.path(), "blob").unwrap();
    assert!(read.binary);
    assert!(read.text.is_empty());
}

#[test]
fn marks_invalid_utf8_lossy_without_shipping_text() {
    let dir = TempDir::new();
    fs::write(dir.0.join("latin1.txt"), [0x61, 0xff, 0x62]).unwrap();
    let read = read_file(dir.path(), "latin1.txt").unwrap();
    assert!(read.lossy);
    assert!(!read.binary);
    assert!(read.text.is_empty());
    assert_eq!(read.bytes, 3);
}

struct WatchGuard(u32);
impl Drop for WatchGuard {
    fn drop(&mut self) {
        watch::close(self.0);
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn wait_for(id: u32, directory: &str) -> bool {
    let until = Instant::now() + Duration::from_secs(5);
    while Instant::now() < until {
        if watch::poll(id).iter().any(|ready| ready == directory) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    false
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
#[test]
fn watch_reports_a_new_file_in_an_expanded_directory() {
    let dir = TempDir::new();
    let nested = dir.0.join("src");
    fs::create_dir(&nested).unwrap();
    let guard = WatchGuard(watch::open());
    let notes = watch::install(guard.0, dir.path(), &[String::new(), "src".into()]);
    assert!(notes.is_empty());
    fs::write(nested.join("new.txt"), "x").unwrap();
    assert!(wait_for(guard.0, "src"), "expanded directory refresh");
    assert!(
        watch::poll(guard.0).is_empty(),
        "a ready directory is reported once"
    );
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
#[test]
fn collapsing_a_directory_stops_its_watch() {
    let dir = TempDir::new();
    fs::create_dir(dir.0.join("src")).unwrap();
    let guard = WatchGuard(watch::open());
    assert!(watch::install(guard.0, dir.path(), &[String::new(), "src".into()]).is_empty());
    assert!(watch::install(guard.0, dir.path(), &[String::new()]).is_empty());
    fs::write(dir.0.join("src/new.txt"), "x").unwrap();
    fs::write(dir.0.join("root.txt"), "y").unwrap();
    let until = Instant::now() + Duration::from_secs(5);
    let mut seen_root = false;
    while Instant::now() < until {
        let ready = watch::poll(guard.0);
        assert!(
            !ready.iter().any(|directory| directory == "src"),
            "collapsed directory stays unwatched"
        );
        seen_root |= ready.iter().any(|directory| directory.is_empty());
        if seen_root && Instant::now() + Duration::from_millis(300) > until {
            break;
        }
        if seen_root {
            std::thread::sleep(Duration::from_millis(300));
            let ready = watch::poll(guard.0);
            assert!(!ready.iter().any(|directory| directory == "src"));
            break;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    assert!(seen_root, "root refresh");
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
#[test]
fn a_symlink_directory_is_watched_without_leaving_the_root() {
    let dir = TempDir::new();
    let outside = TempDir::new();
    fs::create_dir(dir.0.join("real")).unwrap();
    symlink(dir.0.join("real"), dir.0.join("alias")).unwrap();
    symlink(&outside.0, dir.0.join("escape")).unwrap();
    let guard = WatchGuard(watch::open());
    let notes = watch::install(
        guard.0,
        dir.path(),
        &[String::new(), "alias".into(), "escape".into()],
    );
    assert!(notes.iter().all(|note| note.directory != "alias"));
    fs::write(dir.0.join("real/note.txt"), "hi").unwrap();
    assert!(wait_for(guard.0, "alias"), "symlink directory refresh");
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
#[test]
fn directories_past_the_watch_cap_are_explained() {
    let dir = TempDir::new();
    let mut directories = vec![String::new()];
    for index in 0..135 {
        let name = format!("d{index:03}");
        fs::create_dir(dir.0.join(&name)).unwrap();
        directories.push(name);
    }
    let guard = WatchGuard(watch::open());
    let notes = watch::install(guard.0, dir.path(), &directories);
    assert_eq!(notes.len(), directories.len() - 129);
    assert!(
        notes
            .iter()
            .all(|note| note.message == "This folder is not watched.")
    );
    fs::write(dir.0.join("d000/file.txt"), "x").unwrap();
    assert!(
        wait_for(guard.0, "d000"),
        "a directory inside the cap still refreshes"
    );
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
#[test]
fn watching_reports_that_it_is_unavailable() {
    let dir = TempDir::new();
    let guard = WatchGuard(watch::open());
    let notes = watch::install(guard.0, dir.path(), &[String::new()]);
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].message, "Directory watching is unavailable.");
    assert!(watch::poll(guard.0).is_empty());
}

#[test]
fn terminal_directory_of_a_file_is_its_parent() {
    let dir = TempDir::new();
    fs::create_dir(dir.0.join("src")).unwrap();
    fs::write(dir.0.join("src/main.rs"), "fn main() {}\n").unwrap();
    let cwd = terminal_directory(dir.path(), "src/main.rs").unwrap();
    assert!(cwd.ends_with("/src"));
}

#[test]
fn preview_resolves_regular_files_and_rejects_escaping_links() {
    let root = TempDir::new();
    let outside = TempDir::new();
    fs::write(root.0.join("safe image.png"), b"image").unwrap();
    fs::write(outside.0.join("outside.png"), b"image").unwrap();
    symlink(outside.0.join("outside.png"), root.0.join("escape.png")).unwrap();
    let file = super::content::regular_file(root.path(), "safe image.png").unwrap();
    let url = url::Url::from_file_path(file).unwrap();
    assert!(url.as_str().ends_with("safe%20image.png"));
    assert!(super::content::regular_file(root.path(), "escape.png").is_err());
    assert!(super::content::regular_file(root.path(), "../outside.png").is_err());
}

#[test]
fn maps_an_absolute_path_into_the_group() {
    let dir = TempDir::new();
    fs::create_dir(dir.0.join("src")).unwrap();
    let file = dir.0.join("src/main.rs");
    fs::write(&file, "fn main() {}\n").unwrap();
    assert_eq!(
        relative(dir.path(), file.to_str().unwrap()).unwrap(),
        "src/main.rs"
    );
    assert!(relative(dir.path(), dir.path()).is_err());
    assert!(relative(dir.path(), "src/main.rs").is_err());
}

#[test]
fn relative_paths_reject_symlinks_that_leave_the_group() {
    let root = TempDir::new();
    let outside = TempDir::new();
    let file = outside.0.join("outside.rs");
    fs::write(&file, "x").unwrap();
    symlink(&file, root.0.join("escape.rs")).unwrap();
    assert!(relative(root.path(), root.0.join("escape.rs").to_str().unwrap()).is_err());
    assert!(relative(root.path(), file.to_str().unwrap()).is_err());
}

#[test]
fn standalone_read_and_save_handle_any_regular_file() {
    let dir = TempDir::new();
    let file = dir.0.join("standalone.txt");
    fs::write(&file, "initial").unwrap();
    let path = file.to_str().unwrap();
    let read = super::content::read_absolute(path).unwrap();
    assert_eq!(read.text, "initial");
    let saved =
        super::content::save_absolute(path, "updated content".into(), read.modified_ms, read.bytes)
            .unwrap();
    assert_eq!(saved.text, "updated content");
    assert!(
        super::content::save_absolute(path, "stale".into(), read.modified_ms, read.bytes).is_err()
    );
    assert!(super::content::read_absolute("relative/path.txt").is_err());
    assert!(super::content::read_absolute(dir.path()).is_err());
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
struct FileWatchGuard(u32);
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
impl Drop for FileWatchGuard {
    fn drop(&mut self) {
        super::file_watch::close(self.0);
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn wait_for_file(id: u32, path: &str) -> bool {
    let until = Instant::now() + Duration::from_secs(5);
    while Instant::now() < until {
        if super::file_watch::poll(id)
            .iter()
            .any(|ready| ready == path)
        {
            return true;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    false
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
#[test]
fn file_watch_reports_in_place_write_and_atomic_rename_then_rearms() {
    use std::io::Write;
    let dir = TempDir::new();
    let docs = dir.0.join("docs");
    fs::create_dir(&docs).unwrap();
    let target = docs.join("readme.md");
    fs::write(&target, "# v1\n").unwrap();

    let guard = FileWatchGuard(super::file_watch::open());
    let paths = vec!["docs/readme.md".to_owned()];
    super::file_watch::install(guard.0, dir.path(), &paths);

    // In-place overwrite (no directory entry change) fires via the file vnode watch.
    let mut handle = fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(&target)
        .unwrap();
    handle.write_all(b"# v2 in-place\n").unwrap();
    handle.sync_all().unwrap();
    drop(handle);
    assert!(wait_for_file(guard.0, "docs/readme.md"), "in-place write");

    // Atomic save (write temp + rename over target) fires and marks rearm needed.
    let temp = docs.join(".readme.tmp");
    fs::write(&temp, "# v3 atomic\n").unwrap();
    fs::rename(&temp, &target).unwrap();
    assert!(wait_for_file(guard.0, "docs/readme.md"), "atomic rename");

    // Re-installing re-attaches kqueue to the new inode so subsequent in-place writes fire.
    super::file_watch::install(guard.0, dir.path(), &paths);
    let mut handle = fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(&target)
        .unwrap();
    handle.write_all(b"# v4 after rearm\n").unwrap();
    handle.sync_all().unwrap();
    drop(handle);
    assert!(
        wait_for_file(guard.0, "docs/readme.md"),
        "in-place write after atomic rename"
    );
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
#[test]
fn file_watch_supports_standalone_paths_and_ignores_escaping_symlinks() {
    use std::io::Write;
    let root = TempDir::new();
    let outside = TempDir::new();
    let outside_file = outside.0.join("secret.md");
    fs::write(&outside_file, "v1").unwrap();
    symlink(&outside_file, root.0.join("escape.md")).unwrap();

    // Group-scoped watch refuses symlinks leaving root; standalone watch (root = "") watches them.
    let group_guard = FileWatchGuard(super::file_watch::open());
    super::file_watch::install(group_guard.0, root.path(), &["escape.md".into()]);

    let standalone_guard = FileWatchGuard(super::file_watch::open());
    let abs = outside_file.to_str().unwrap().to_owned();
    super::file_watch::install(standalone_guard.0, "", std::slice::from_ref(&abs));

    let mut handle = fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(&outside_file)
        .unwrap();
    handle.write_all(b"v2").unwrap();
    handle.sync_all().unwrap();
    drop(handle);

    assert!(
        wait_for_file(standalone_guard.0, &abs),
        "standalone absolute file write"
    );
    std::thread::sleep(Duration::from_millis(250));
    assert!(
        super::file_watch::poll(group_guard.0).is_empty(),
        "escaping symlink must not be watched"
    );
}
