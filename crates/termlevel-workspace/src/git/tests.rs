use super::*;
#[test]
fn reads_the_version_line() {
    assert_eq!(
        parse_version("git version 2.39.3 (Apple Git-146)\n"),
        Some((2, 39, 3))
    );
    assert_eq!(
        parse_version("git version 2.40.0.windows.1\n"),
        Some((2, 40, 0))
    );
    assert_eq!(parse_version("git version 2.17.1\n"), Some((2, 17, 1)));
    assert_eq!(parse_version("not git"), None);
}

#[test]
fn parses_porcelain_v2_records() {
    let mut input = Vec::new();
    for record in [
        "# branch.oid abcdef1234567890",
        "# branch.head main",
        "# branch.upstream origin/main",
        "# branch.ab +2 -1",
        "1 .M N... 100644 100644 100644 aaaaaaa bbbbbbb docs/notes.md",
        "2 R. N... 100644 100644 100644 aaaaaaa bbbbbbb R100 ui/new.ts",
        "ui/old.ts",
        "u UU N... 100644 100644 100644 100644 aaaaaaa bbbbbbb ccccccc src/conflict.ts",
        "? ui/dashboard/Dashboard.tsx",
    ] {
        input.extend_from_slice(record.as_bytes());
        input.push(0);
    }
    let status = parse_status(&input);
    assert_eq!(status.branch.as_deref(), Some("main"));
    assert_eq!(status.upstream.as_deref(), Some("origin/main"));
    assert_eq!((status.ahead, status.behind), (2, 1));
    assert!(!status.detached);
    assert_eq!(status.changes.len(), 4);
    let ordinary = &status.changes[0];
    assert_eq!(ordinary.path, "docs/notes.md");
    assert_eq!(ordinary.status, "M");
    assert!(!ordinary.staged);
    assert!(ordinary.unstaged);
    let renamed = &status.changes[1];
    assert_eq!(renamed.path, "ui/new.ts");
    assert_eq!(renamed.old_path.as_deref(), Some("ui/old.ts"));
    assert_eq!(renamed.status, "R");
    assert!(renamed.staged);
    let conflict = &status.changes[2];
    assert!(conflict.conflicted);
    assert_eq!(conflict.status, "U");
    let untracked = &status.changes[3];
    assert!(untracked.untracked);
    assert_eq!(untracked.status, "?");
}

#[test]
fn detached_head_uses_a_short_oid() {
    let mut input = Vec::new();
    for record in ["# branch.oid abcdef1234567890", "# branch.head (detached)"] {
        input.extend_from_slice(record.as_bytes());
        input.push(0);
    }
    let status = parse_status(&input);
    assert!(status.detached);
    assert_eq!(status.branch.as_deref(), Some("abcdef1"));
}

#[test]
fn parses_branch_records() {
    let input = concat!(
        "refs/heads/main\0main\0aaa\0*\0origin/main\0\n",
        "refs/heads/topic\0topic\0bbb\0 \0\0\n",
        "refs/remotes/origin/main\0origin/main\0aaa\0 \0\0\n",
        "refs/remotes/origin/HEAD\0origin\0aaa\0 \0\0refs/remotes/origin/main\n",
        "refs/remotes/upstream/HEAD\0upstream/HEAD\0aaa\0 \0\0\n",
        "refs/tags/v1\0v1\0ccc\0\0\0\n",
    );
    let branches = parse_branches(input.as_bytes());
    assert_eq!(branches.len(), 4);
    assert_eq!(branches[0].name, "main");
    assert!(branches[0].current);
    assert_eq!(branches[0].upstream.as_deref(), Some("origin/main"));
    assert_eq!(branches[1].name, "topic");
    assert_eq!(branches[2].kind, "remote");
    assert_eq!(branches[2].name, "origin/main");
    assert_eq!(branches[3].kind, "tag");
}

#[test]
fn parses_worktree_records() {
    let input = concat!(
        "worktree /repo\nHEAD aaa\nbranch refs/heads/main\n\n",
        "worktree /repo-side\nHEAD bbb\nbranch refs/heads/side\nlocked in use\n\n",
        "worktree /repo-detached\nHEAD ccc\ndetached\nprunable gitdir file points to non-existent location\n",
    );
    let worktrees = parse_worktrees(input.as_bytes());
    assert_eq!(worktrees.len(), 3);
    assert!(worktrees[0].main);
    assert_eq!(worktrees[0].branch.as_deref(), Some("main"));
    assert_eq!(worktrees[1].locked.as_deref(), Some("in use"));
    assert!(worktrees[2].detached);
    assert_eq!(
        worktrees[2].prunable.as_deref(),
        Some("gitdir file points to non-existent location")
    );
}

#[test]
fn parses_log_records() {
    let input = concat!(
        "aaaaaaaa\0aaaaaaa\0bbbbbbbb cccccccc\0Ada\0ada@example.com\0",
        "1700000000\0HEAD -> main, tag: v1\0Add history\n",
        "bbbbbbbb\0bbbbbbb\0\0Grace\0grace@example.com\0",
        "1600000000\0\0First commit\n",
    );
    let commits = parse_log(input.as_bytes());
    assert_eq!(commits.len(), 2);
    assert_eq!(commits[0].short, "aaaaaaa");
    assert_eq!(commits[0].parents, vec!["bbbbbbbb", "cccccccc"]);
    assert_eq!(commits[0].refs, vec!["HEAD -> main", "tag: v1"]);
    assert_eq!(commits[0].subject, "Add history");
    assert_eq!(commits[0].timestamp, 1_700_000_000);
    assert!(commits[1].parents.is_empty());
}

#[test]
fn parses_name_status_records() {
    let input = "M\tsrc/a.rs\nR100\tsrc/old.rs\tsrc/new.rs\nA\tnew.txt\n";
    let files = parse_name_status(input.as_bytes());
    assert_eq!(files.len(), 3);
    assert_eq!(files[0].status, "M");
    assert_eq!(files[1].old_path.as_deref(), Some("src/old.rs"));
    assert_eq!(files[1].path, "src/new.rs");
}

#[test]
fn rejects_paths_outside_the_repository() {
    assert!(safe_relative("docs/notes.md").is_ok());
    assert!(safe_relative("../notes.md").is_err());
    assert!(safe_relative("/etc/passwd").is_err());
    assert!(safe_relative("a/../../b").is_err());
}

#[test]
fn reads_a_merge_commit_against_its_first_parent() {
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
    let detail = commit_sync(dir.to_str().unwrap(), &oid);
    assert!(detail.error.is_none(), "{:?}", detail.error);
    assert!(detail.files.iter().any(|file| file.path == "b.txt"));
    assert!(detail.patch.contains("+b"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn reports_a_real_repository() {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir =
        std::env::temp_dir().join(format!("termlevel-git-test-{}-{stamp}", std::process::id()));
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
    std::fs::write(dir.join("tracked.txt"), "one\n").unwrap();
    run(&["add", "tracked.txt"]);
    run(&["commit", "-qm", "init"]);
    std::fs::write(dir.join("tracked.txt"), "one\ntwo\n").unwrap();
    std::fs::write(dir.join("new.txt"), "new\n").unwrap();

    let status = status_sync(dir.to_str().unwrap());
    assert!(status.repo, "{:?}", status.error);
    assert!(status.root.is_some());
    assert!(
        status
            .changes
            .iter()
            .any(|entry| entry.path == "tracked.txt")
    );
    assert!(
        status
            .changes
            .iter()
            .any(|entry| entry.path == "new.txt" && entry.untracked)
    );

    let diff = diff_sync(dir.to_str().unwrap(), "tracked.txt", "unstaged").unwrap();
    assert!(diff.contains("+two"));
    let patch = diff_sync(dir.to_str().unwrap(), "new.txt", "untracked").unwrap();
    assert!(patch.contains("+new"));
    let head_untracked = diff_sync(dir.to_str().unwrap(), "new.txt", "head").unwrap();
    assert!(head_untracked.contains("--- /dev/null"));
    assert!(head_untracked.contains("+new"));
    let unstaged_untracked = diff_sync(dir.to_str().unwrap(), "new.txt", "unstaged").unwrap();
    assert!(unstaged_untracked.contains("+new"));
    let staged_untracked = diff_sync(dir.to_str().unwrap(), "new.txt", "staged").unwrap();
    assert!(staged_untracked.is_empty());

    run(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
    run(&[
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/main",
    ]);
    let branches = branches_sync(dir.to_str().unwrap());
    assert!(branches.error.is_none(), "{:?}", branches.error);
    assert!(
        branches
            .branches
            .iter()
            .any(|branch| branch.kind == "local" && branch.current)
    );
    let remotes: Vec<_> = branches
        .branches
        .iter()
        .filter(|branch| branch.kind == "remote")
        .map(|branch| branch.name.as_str())
        .collect();
    assert_eq!(remotes, vec!["origin/main"]);
    let worktrees = worktrees_sync(dir.to_str().unwrap());
    assert!(worktrees.error.is_none(), "{:?}", worktrees.error);
    assert_eq!(worktrees.worktrees.len(), 1);
    assert!(worktrees.worktrees[0].main);
    assert!(worktrees.worktrees[0].current);
    let log = log_sync(dir.to_str().unwrap(), "", 10, 0);
    assert!(log.error.is_none(), "{:?}", log.error);
    let commit = log
        .commits
        .iter()
        .find(|commit| commit.subject == "init")
        .expect("the init commit is in the log");
    let detail = commit_sync(dir.to_str().unwrap(), &commit.oid);
    assert!(detail.error.is_none(), "{:?}", detail.error);
    assert!(detail.files.iter().any(|file| file.path == "tracked.txt"));
    assert_eq!(detail.additions, 1);
    assert_eq!(detail.deletions, 0);
    assert_eq!(detail.files[0].additions, Some(1));
    assert_eq!(detail.files[0].deletions, Some(0));
    assert!(!detail.files[0].binary);
    assert!(detail.patch.contains("+one"));

    std::fs::write(dir.join("tracked.txt"), "one\ntwo\nthree\n").unwrap();
    run(&["add", "tracked.txt"]);
    run(&["commit", "-qm", "second"]);
    let log2 = log_sync(dir.to_str().unwrap(), "", 10, 0);
    assert_eq!(log2.commits.len(), 2);
    let newest = &log2.commits[0];
    let oldest = &log2.commits[1];
    let second_detail = commit_sync(dir.to_str().unwrap(), &newest.oid);
    assert_eq!(second_detail.additions, 2);
    assert_eq!(second_detail.deletions, 0);

    let combined = patch::format_patch_sync(
        dir.to_str().unwrap(),
        &[oldest.oid.clone(), newest.oid.clone()],
    )
    .unwrap();
    assert!(combined.contains("Subject: [PATCH] init"));
    assert!(combined.contains("Subject: [PATCH] second"));
    assert!(combined.find("init").unwrap() < combined.find("second").unwrap());

    let single = commit_file_diff_sync(dir.to_str().unwrap(), &newest.oid, "tracked.txt").unwrap();
    assert!(
        single.contains("+three"),
        "unexpected single diff: {single}"
    );
    assert!(commit_file_diff_sync(dir.to_str().unwrap(), &newest.oid, "../outside").is_err());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn parses_combined_raw_and_numstat_z_records() {
    let raw = concat!(
        ":100644 100644 aaaa bbbb M\0src/main.rs\0",
        ":100644 100644 cccc dddd R100\0old/a.rs\0new/a.rs\0",
        ":000000 100644 0000 eeee A\0assets/icon.png\0",
        "12\t4\tsrc/main.rs\0",
        "3\t1\t\0old/a.rs\0new/a.rs\0",
        "-\t-\tassets/icon.png\0",
    );
    let files = parse_raw_and_numstat_z(raw.as_bytes());
    assert_eq!(files.len(), 3);
    assert_eq!(files[0].status, "M");
    assert_eq!(files[0].path, "src/main.rs");
    assert_eq!(files[0].additions, Some(12));
    assert_eq!(files[0].deletions, Some(4));
    assert_eq!(files[1].status, "R");
    assert_eq!(files[1].old_path.as_deref(), Some("old/a.rs"));
    assert_eq!(files[1].path, "new/a.rs");
    assert_eq!(files[1].additions, Some(3));
    assert_eq!(files[1].deletions, Some(1));
    assert_eq!(files[2].status, "A");
    assert!(files[2].binary);
    assert_eq!(files[2].additions, None);
}

#[test]
fn parses_numstat_for_text_binary_and_renames() {
    let raw =
        b"12\t4\tsrc/main.rs\x00-\t-\tassets/logo.png\x003\t1\t\x00old/name.rs\x00new/name.rs\x00";
    let stats = patch::parse_numstat_z(raw);
    assert_eq!(stats["src/main.rs"].additions, Some(12));
    assert_eq!(stats["src/main.rs"].deletions, Some(4));
    assert!(!stats["src/main.rs"].binary);
    assert!(stats["assets/logo.png"].binary);
    assert_eq!(stats["assets/logo.png"].additions, None);
    assert_eq!(stats["new/name.rs"].additions, Some(3));
    assert_eq!(stats["new/name.rs"].deletions, Some(1));
}

#[test]
fn parses_check_ignore_z_records() {
    let raw = b"target/\x00artifacts/\x00debug.log\x00target\x00";
    assert_eq!(parse_ignored(raw), vec!["target", "artifacts", "debug.log"]);
    // An unterminated trailing fragment from a capped read is dropped.
    assert_eq!(parse_ignored(b"target/\x00partial"), vec!["target"]);
}

#[test]
fn checks_ignored_paths_in_repo_root_subdir_and_non_repo() {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let base = std::env::temp_dir().join(format!(
        "termlevel-git-ignore-test-{}-{stamp}",
        std::process::id()
    ));
    let repo = base.join("repo");
    let non_repo = base.join("plain");
    std::fs::create_dir_all(repo.join("build")).unwrap();
    std::fs::create_dir_all(repo.join("target")).unwrap();
    std::fs::create_dir_all(repo.join("packages/app/dist")).unwrap();
    std::fs::create_dir_all(&non_repo).unwrap();

    let git = git_path().expect("git is available");
    let run = |args: &[&str]| {
        let output = Command::new(&git)
            .arg("-C")
            .arg(&repo)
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
    std::fs::write(
        repo.join(".gitignore"),
        "target/\n*.log\nbuild/*\n!build/keep.txt\n/packages/app/dist/\n",
    )
    .unwrap();
    std::fs::write(repo.join("tracked.log"), "tracked\n").unwrap();
    std::fs::write(repo.join("build/keep.txt"), "keep\n").unwrap();
    run(&["add", "-f", ".gitignore", "tracked.log", "build/keep.txt"]);
    run(&["commit", "-qm", "init"]);

    let root_ignored = ignored_sync(
        repo.to_str().unwrap(),
        &[
            "target/".into(),
            "app.log".into(),
            "tracked.log".into(),
            "build/".into(),
            "build/out.o".into(),
            "build/keep.txt".into(),
            "../outside".into(),
        ],
    )
    .unwrap();
    assert_eq!(root_ignored, vec!["target", "app.log", "build/out.o"]);

    let subdir_ignored = ignored_sync(
        repo.join("packages/app").to_str().unwrap(),
        &["dist/".into(), "src/".into(), "local.log".into()],
    )
    .unwrap();
    assert_eq!(subdir_ignored, vec!["dist", "local.log"]);

    let plain_ignored = ignored_sync(non_repo.to_str().unwrap(), &["target/".into()]).unwrap();
    assert!(plain_ignored.is_empty());

    let _ = std::fs::remove_dir_all(&base);
}
