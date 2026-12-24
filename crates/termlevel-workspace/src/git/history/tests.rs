use super::commit::{commit_file_diff_sync, commit_sync};
use super::parse::parse_raw_and_numstat_z;
use crate::git::*;

#[test]
fn parses_combined_merge_raw_and_numstat_z_records() {
    let raw = concat!(
        "2\t1\tconflict.txt\0",
        "1\t0\tuntouched-side.txt\0",
        "3\t0\tevil-new.txt\0",
        "::100644 100644 100644 aaaa bbbb cccc MM\0conflict.txt\0",
        "::000000 000000 100644 0000 0000 dddd AA\0evil-new.txt\0",
    );
    let files = parse_raw_and_numstat_z(raw.as_bytes());
    assert_eq!(files.len(), 2);
    assert_eq!(files[0].path, "conflict.txt");
    assert_eq!(files[0].status, "M");
    assert_eq!(files[0].additions, Some(2));
    assert_eq!(files[0].deletions, Some(1));
    assert_eq!(files[1].path, "evil-new.txt");
    assert_eq!(files[1].status, "A");
    assert_eq!(files[1].additions, Some(3));
    assert_eq!(files[1].deletions, Some(0));
}

#[test]
fn reads_merge_commit_combined_and_per_parent_diffs() {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "termlevel-git-merge-test-{}-{stamp}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let git = git_path().expect("git is available");
    let run = |args: &[&str]| {
        let output = Command::new(&git)
            .arg("-C")
            .arg(&dir)
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    run(&["init", "-q"]);
    run(&["config", "user.email", "test@example.com"]);
    run(&["config", "user.name", "Test"]);
    std::fs::write(dir.join("a.txt"), "a\n").unwrap();
    run(&["add", "a.txt"]);
    run(&["commit", "-qm", "init"]);
    run(&["checkout", "-qb", "side"]);
    std::fs::write(dir.join("b.txt"), "b\n").unwrap();
    run(&["add", "b.txt"]);
    run(&["commit", "-qm", "side"]);
    run(&["checkout", "-q", "@{-1}"]);
    std::fs::write(dir.join("c.txt"), "c\n").unwrap();
    run(&["add", "c.txt"]);
    run(&["commit", "-qm", "main"]);
    run(&["merge", "--no-ff", "-qm", "merge side", "side"]);
    let head = Command::new(&git)
        .arg("-C")
        .arg(&dir)
        .args(["rev-parse", "HEAD"])
        .output()
        .unwrap();
    let oid = String::from_utf8_lossy(&head.stdout).trim().to_string();

    // Clean merge default (parent_index = 0): IDEA behavior shows no conflict edits.
    let combined = commit_sync(dir.to_str().unwrap(), &oid, 0);
    assert!(combined.error.is_none(), "{:?}", combined.error);
    assert!(combined.files.is_empty(), "{:?}", combined.files);
    assert_eq!(combined.additions, 0);
    assert_eq!(combined.deletions, 0);

    // Explicit Parent 1 shows files brought in from side branch; Parent 2 shows main's diff.
    let p1 = commit_sync(dir.to_str().unwrap(), &oid, 1);
    assert!(p1.error.is_none(), "{:?}", p1.error);
    assert!(p1.files.iter().any(|file| file.path == "b.txt"));
    assert!(p1.patch.contains("+b"));
    let p2 = commit_sync(dir.to_str().unwrap(), &oid, 2);
    assert!(p2.error.is_none(), "{:?}", p2.error);
    assert!(p2.files.iter().any(|file| file.path == "c.txt"));
    assert!(p2.patch.contains("+c"));
    let p2_single = commit_file_diff_sync(dir.to_str().unwrap(), &oid, "c.txt", 2).unwrap();
    assert!(p2_single.contains("+c"), "unexpected p2 diff: {p2_single}");
    assert!(commit_sync(dir.to_str().unwrap(), &oid, 3).error.is_some());

    // Conflicted / manual-edit merge default shows only the resolved file.
    run(&["checkout", "-qb", "side-conflict"]);
    std::fs::write(dir.join("a.txt"), "side a\n").unwrap();
    std::fs::write(dir.join("side-only.txt"), "side only\n").unwrap();
    run(&["add", "."]);
    run(&["commit", "-qm", "side conflict"]);
    run(&["checkout", "-q", "@{-1}"]);
    std::fs::write(dir.join("a.txt"), "main a\n").unwrap();
    run(&["add", "a.txt"]);
    run(&["commit", "-qm", "main conflict"]);
    let _ = Command::new(&git)
        .arg("-C")
        .arg(&dir)
        .args(["merge", "--no-ff", "side-conflict"])
        .output()
        .unwrap();
    std::fs::write(dir.join("a.txt"), "resolved a\n").unwrap();
    run(&["add", "a.txt"]);
    run(&["commit", "-qm", "resolve conflict"]);
    let conflict_head = Command::new(&git)
        .arg("-C")
        .arg(&dir)
        .args(["rev-parse", "HEAD"])
        .output()
        .unwrap();
    let conflict_oid = String::from_utf8_lossy(&conflict_head.stdout)
        .trim()
        .to_string();
    let conflict_combined = commit_sync(dir.to_str().unwrap(), &conflict_oid, 0);
    assert!(conflict_combined.error.is_none());
    assert_eq!(conflict_combined.files.len(), 1);
    assert_eq!(conflict_combined.files[0].path, "a.txt");
    assert!(conflict_combined.patch.contains("+resolved a"));
    assert!(!conflict_combined.patch.contains("side-only.txt"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn filters_log_by_renamed_file_line_range_pickaxe_and_sha_prefix() {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "termlevel-git-log-filter-{}-{stamp}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let git = git_path().expect("git is available");
    let run = |args: &[&str]| {
        let output = Command::new(&git)
            .arg("-C")
            .arg(&dir)
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    run(&["init", "-q"]);
    run(&["config", "user.email", "ada@example.com"]);
    run(&["config", "user.name", "Ada"]);
    std::fs::write(
        dir.join("legacy.rs"),
        "fn alpha() {\n    let magic_token = 1;\n}\nfn beta() {}\n",
    )
    .unwrap();
    std::fs::write(dir.join("other.txt"), "noise\n").unwrap();
    run(&["add", "."]);
    run(&["commit", "-qm", "create legacy"]);
    let init_oid = String::from_utf8_lossy(
        &Command::new(&git)
            .arg("-C")
            .arg(&dir)
            .args(["rev-parse", "HEAD"])
            .output()
            .unwrap()
            .stdout,
    )
    .trim()
    .to_string();

    run(&["mv", "legacy.rs", "modern.rs"]);
    run(&["commit", "-qm", "rename file"]);

    std::fs::write(
        dir.join("modern.rs"),
        "fn alpha() {\n    let magic_token = 1;\n}\nfn beta() {\n    let updated = true;\n}\n",
    )
    .unwrap();
    run(&["add", "modern.rs"]);
    run(&["commit", "-qm", "update beta"]);

    std::fs::write(dir.join("other.txt"), "more noise\n").unwrap();
    run(&["add", "other.txt"]);
    run(&["commit", "-qm", "touch other"]);

    let root = dir.to_str().unwrap();

    // 1. `--follow` file history tracks across `legacy.rs` -> `modern.rs` and skips `other.txt`.
    let file_log = super::log_sync_filtered(
        root,
        "",
        &LogFilter {
            path: "modern.rs".into(),
            ..Default::default()
        },
        20,
        0,
    );
    assert!(file_log.error.is_none(), "{:?}", file_log.error);
    let subjects: Vec<_> = file_log
        .commits
        .iter()
        .map(|c| c.subject.as_str())
        .collect();
    assert_eq!(
        subjects,
        vec!["update beta", "rename file", "create legacy"]
    );

    // 2. `-L` selection history on lines 1..3 only includes the commit touching `alpha()`.
    let line_log = super::log_sync_filtered(
        root,
        "",
        &LogFilter {
            path: "modern.rs".into(),
            line_start: 1,
            line_end: 3,
            ..Default::default()
        },
        20,
        0,
    );
    assert!(line_log.error.is_none(), "{:?}", line_log.error);
    let line_subjects: Vec<_> = line_log
        .commits
        .iter()
        .map(|c| c.subject.as_str())
        .collect();
    assert_eq!(line_subjects, vec!["create legacy"]);

    // 3. `-S` pickaxe code search locates `magic_token`.
    let pickaxe_log = super::log_sync_filtered(
        root,
        "",
        &LogFilter {
            pickaxe: "magic_token".into(),
            ..Default::default()
        },
        20,
        0,
    );
    assert_eq!(pickaxe_log.commits.len(), 1);
    assert_eq!(pickaxe_log.commits[0].subject, "create legacy");

    // 4. Direct SHA prefix lookup via `grep` resolves `init_oid[..7]`.
    let sha_log = super::log_sync_filtered(
        root,
        "",
        &LogFilter {
            grep: init_oid[..7].to_string(),
            ..Default::default()
        },
        20,
        0,
    );
    assert_eq!(sha_log.commits.len(), 1);
    assert_eq!(sha_log.commits[0].oid, init_oid);

    // 5. Historical revision blame works on `init_oid` + `legacy.rs`.
    let rev_blame = blame::blame_sync(root, "legacy.rs", false, Some(&init_oid));
    assert!(rev_blame.error.is_none(), "{:?}", rev_blame.error);
    assert_eq!(rev_blame.commits.len(), 1);
    assert_eq!(rev_blame.commits[0].oid, init_oid);

    let _ = std::fs::remove_dir_all(&dir);
}
