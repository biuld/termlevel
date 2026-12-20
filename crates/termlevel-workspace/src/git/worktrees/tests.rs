//! Unit and real-Git integration tests for worktree overview and watching.

use super::overview::{count_porcelain_v2, parse_left_right_count, resolve_worktree_git_dir};
use super::{watch, worktree_compare_sync, worktree_overview_sync};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("termlevel-{prefix}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn run_git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_AUTHOR_NAME", "Termlevel Test")
        .env("GIT_AUTHOR_EMAIL", "test@termlevel.local")
        .env("GIT_COMMITTER_NAME", "Termlevel Test")
        .env("GIT_COMMITTER_EMAIL", "test@termlevel.local")
        .output()
        .expect("git must run");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

#[test]
fn parses_porcelain_v2_counts_and_skips_rename_old_path() {
    let sample = concat!(
        "1 .M N... 100644 100644 100644 a b src/a.rs\0",
        "1 M. N... 100644 100644 100644 a b src/b.rs\0",
        "1 MM N... 100644 100644 100644 a b src/c.rs\0",
        "2 R. N... 100644 100644 100644 a b R100 new.rs\0old.rs\0",
        "u UU N... 100644 100644 100644 100644 a b c conflict.rs\0",
        "? untracked.txt\0",
    );
    let counts = count_porcelain_v2(sample.as_bytes());
    assert_eq!(counts.staged, 3);
    assert_eq!(counts.unstaged, 2);
    assert_eq!(counts.conflicted, 1);
    assert_eq!(counts.untracked, 1);
}

#[test]
fn parses_left_right_rev_list_counts() {
    assert_eq!(parse_left_right_count(b"2\t5\n"), Some((2, 5)));
    assert_eq!(parse_left_right_count(b"0\t0\n"), Some((0, 0)));
    assert_eq!(parse_left_right_count(b"bad"), None);
}

#[test]
fn overview_reports_non_repo_as_empty() {
    let dir = TempDir::new("wt-nonrepo");
    let overview = worktree_overview_sync(dir.0.to_str().unwrap());
    assert!(overview.error.is_none());
    assert!(overview.repo_root.is_none());
    assert!(overview.worktrees.is_empty());
}

#[test]
fn overview_reports_dirty_counts_ahead_main_and_head_subject() {
    let base = TempDir::new("wt-overview");
    let main_dir = base.0.join("repo");
    let wt_dir = base.0.join("wt-agent");
    std::fs::create_dir_all(&main_dir).unwrap();

    run_git(&main_dir, &["init", "-b", "main"]);
    std::fs::write(main_dir.join("README.md"), "hello\n").unwrap();
    run_git(&main_dir, &["add", "README.md"]);
    run_git(&main_dir, &["commit", "-m", "Initial commit"]);

    run_git(
        &main_dir,
        &[
            "worktree",
            "add",
            "-b",
            "agent-task",
            wt_dir.to_str().unwrap(),
        ],
    );

    // Make 2 commits ahead of main in the linked worktree + 1 unstaged + 1 untracked.
    std::fs::write(wt_dir.join("a.txt"), "one\n").unwrap();
    run_git(&wt_dir, &["add", "a.txt"]);
    run_git(&wt_dir, &["commit", "-m", "Agent step 1"]);

    std::fs::write(wt_dir.join("a.txt"), "two\n").unwrap();
    run_git(&wt_dir, &["add", "a.txt"]);
    run_git(&wt_dir, &["commit", "-m", "Agent step 2"]);

    std::fs::write(wt_dir.join("a.txt"), "dirty\n").unwrap();
    std::fs::write(wt_dir.join("scratch.txt"), "note\n").unwrap();

    // Also modify main so it has 1 staged change.
    std::fs::write(main_dir.join("README.md"), "updated\n").unwrap();
    run_git(&main_dir, &["add", "README.md"]);

    assert!(resolve_worktree_git_dir(&wt_dir).is_some());

    let overview = worktree_overview_sync(main_dir.to_str().unwrap());
    assert!(overview.error.is_none(), "error: {:?}", overview.error);
    assert_eq!(overview.worktrees.len(), 2);

    let main_wt = overview.worktrees.iter().find(|w| w.main).unwrap();
    assert!(main_wt.current);
    assert_eq!(main_wt.branch.as_deref(), Some("main"));
    assert_eq!(main_wt.staged, 1);
    assert_eq!(main_wt.unstaged, 0);
    assert_eq!(main_wt.ahead_main, 0);
    assert_eq!(main_wt.behind_main, 0);
    assert_eq!(main_wt.head_subject.as_deref(), Some("Initial commit"));
    assert!(main_wt.head_timestamp > 0);

    let agent_wt = overview.worktrees.iter().find(|w| !w.main).unwrap();
    assert!(!agent_wt.current);
    assert_eq!(agent_wt.branch.as_deref(), Some("agent-task"));
    assert_eq!(agent_wt.staged, 0);
    assert_eq!(agent_wt.unstaged, 1);
    assert_eq!(agent_wt.untracked, 1);
    assert_eq!(agent_wt.ahead_main, 2);
    assert_eq!(agent_wt.behind_main, 0);
    assert_eq!(agent_wt.head_subject.as_deref(), Some("Agent step 2"));
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn watch_detects_dynamic_worktree_creation() {
    let base = TempDir::new("wt-watch");
    let main_dir = base.0.join("repo");
    let wt_dir = base.0.join("wt-live");
    std::fs::create_dir_all(&main_dir).unwrap();

    run_git(&main_dir, &["init", "-b", "main"]);
    std::fs::write(main_dir.join("README.md"), "hello\n").unwrap();
    run_git(&main_dir, &["add", "README.md"]);
    run_git(&main_dir, &["commit", "-m", "Initial commit"]);

    let rt = crate::runtime::runtime();
    rt.block_on(async {
        let id = watch::open();
        watch::set(id, main_dir.to_string_lossy().into_owned())
            .await
            .unwrap();

        let main_clone = main_dir.clone();
        let wt_clone = wt_dir.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(80));
            run_git(
                &main_clone,
                &[
                    "worktree",
                    "add",
                    "-b",
                    "subagent-live",
                    wt_clone.to_str().unwrap(),
                ],
            );
        });

        let events = tokio::time::timeout(Duration::from_secs(4), watch::next(id))
            .await
            .expect("worktree watch should emit when a worktree is created");
        assert!(!events.is_empty());
        watch::close(id);
    });
}

#[test]
fn compare_aggregates_commits_working_tree_and_untracked_files_against_main() {
    let base = TempDir::new("wt-compare");
    let main_dir = base.0.join("repo");
    let wt_dir = base.0.join("wt-agent");
    std::fs::create_dir_all(&main_dir).unwrap();

    run_git(&main_dir, &["init", "-b", "main"]);
    std::fs::write(main_dir.join("README.md"), "line1\n").unwrap();
    run_git(&main_dir, &["add", "README.md"]);
    run_git(&main_dir, &["commit", "-m", "Initial commit"]);

    run_git(
        &main_dir,
        &[
            "worktree",
            "add",
            "-b",
            "agent-compare",
            wt_dir.to_str().unwrap(),
        ],
    );

    // 1 commit in the linked worktree modifying README.md and adding committed.txt.
    std::fs::write(wt_dir.join("README.md"), "line1\nline2\n").unwrap();
    std::fs::write(wt_dir.join("committed.txt"), "hello\nworld\n").unwrap();
    run_git(&wt_dir, &["add", "README.md", "committed.txt"]);
    run_git(&wt_dir, &["commit", "-m", "Agent committed change"]);

    // Plus 1 unstaged edit and 1 untracked file.
    std::fs::write(wt_dir.join("README.md"), "line1\nline2\nline3\n").unwrap();
    std::fs::write(wt_dir.join("untracked.md"), "draft\n").unwrap();

    let cmp = worktree_compare_sync(wt_dir.to_str().unwrap(), "main");
    assert!(cmp.error.is_none(), "error: {:?}", cmp.error);
    assert!(!cmp.base_oid.is_empty());
    assert_eq!(cmp.commits.len(), 1);
    assert_eq!(cmp.commits[0].subject, "Agent committed change");
    let paths: Vec<&str> = cmp.files.iter().map(|f| f.path.as_str()).collect();
    assert!(paths.contains(&"README.md"));
    assert!(paths.contains(&"committed.txt"));
    assert!(paths.contains(&"untracked.md"));
    assert!(cmp.additions >= 4);

    // Verify `base:<oid>` diff mode returns cumulative diff (both committed + unstaged lines).
    let patch = crate::git::diff::diff_sync(
        wt_dir.to_str().unwrap(),
        "README.md",
        &format!("base:{}", cmp.base_oid),
    )
    .expect("base diff should succeed");
    assert!(patch.contains("+line2"));
    assert!(patch.contains("+line3"));
}
