use super::super::working_tree::{
    apply_patch_in, commit_changes_in, discard_paths_in, stage_paths_in, unstage_paths_in,
};
use super::temp_repo;
use crate::git;
use std::process::Command;

#[test]
fn stages_unstages_and_commits_with_amend() {
    let dir = temp_repo("stage-commit");
    let (git_bin, repo_root) = git::open_repository(dir.to_str().unwrap()).unwrap();

    std::fs::write(dir.join("tracked.txt"), "one\ntwo\n").unwrap();
    std::fs::write(dir.join("extra.txt"), "extra\n").unwrap();

    // Commit refuses when nothing is staged.
    assert!(commit_changes_in(&git_bin, &repo_root, "should fail", false).is_err());

    // Stage single path.
    stage_paths_in(&git_bin, &repo_root, &["tracked.txt".into()]).unwrap();
    let status = git::status_sync(dir.to_str().unwrap());
    let tracked = status
        .changes
        .iter()
        .find(|c| c.path == "tracked.txt")
        .unwrap();
    assert!(tracked.staged && !tracked.unstaged);
    let extra = status
        .changes
        .iter()
        .find(|c| c.path == "extra.txt")
        .unwrap();
    assert!(extra.untracked && !extra.staged);

    // Unstage single path.
    unstage_paths_in(&git_bin, &repo_root, &["tracked.txt".into()]).unwrap();
    let status = git::status_sync(dir.to_str().unwrap());
    let tracked = status
        .changes
        .iter()
        .find(|c| c.path == "tracked.txt")
        .unwrap();
    assert!(!tracked.staged && tracked.unstaged);

    // Stage all and commit.
    stage_paths_in(&git_bin, &repo_root, &[]).unwrap();
    let committed =
        commit_changes_in(&git_bin, &repo_root, "feat: add second line\n\nbody", false).unwrap();
    assert!(
        committed.contains("feat: add second line"),
        "got: {committed}"
    );
    assert!(git::status_sync(dir.to_str().unwrap()).changes.is_empty());

    // Amend commit message without staged changes.
    let amended = commit_changes_in(&git_bin, &repo_root, "feat: amended subject", true).unwrap();
    assert!(amended.contains("feat: amended subject"), "got: {amended}");
    let subject = Command::new(&git_bin)
        .arg("-C")
        .arg(&repo_root)
        .args(["log", "-1", "--format=%s"])
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8_lossy(&subject.stdout).trim(),
        "feat: amended subject"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn applies_zero_context_hunk_patches_to_index_and_working_tree() {
    let dir = temp_repo("apply-hunk");
    let (git_bin, repo_root) = git::open_repository(dir.to_str().unwrap()).unwrap();

    std::fs::write(dir.join("tracked.txt"), "a\nb\nc\nd\n").unwrap();
    stage_paths_in(&git_bin, &repo_root, &["tracked.txt".into()]).unwrap();
    commit_changes_in(&git_bin, &repo_root, "seed 4 lines", false).unwrap();

    // Two distinct hunks: edit line 1 (`a` -> `A`) and insert `X` after line 3 (`c`).
    std::fs::write(dir.join("tracked.txt"), "A\nb\nc\nX\nd\n").unwrap();

    let hunk1 = "\
diff --git a/tracked.txt b/tracked.txt
--- a/tracked.txt
+++ b/tracked.txt
@@ -1,1 +1,1 @@
-a
+A
";
    // Stage only hunk 1 into the index.
    apply_patch_in(&git_bin, &repo_root, hunk1, true, false).unwrap();
    let staged_diff = git::diff_sync(dir.to_str().unwrap(), "tracked.txt", "staged").unwrap();
    assert!(staged_diff.contains("+A") && !staged_diff.contains("+X"));

    // Unstage hunk 1 from the index.
    apply_patch_in(&git_bin, &repo_root, hunk1, true, true).unwrap();
    let staged_after = git::diff_sync(dir.to_str().unwrap(), "tracked.txt", "staged").unwrap();
    assert!(staged_after.trim().is_empty());

    // Roll back hunk 2 (`+X`) from the working tree while keeping hunk 1 (`A`).
    let hunk2 = "\
diff --git a/tracked.txt b/tracked.txt
--- a/tracked.txt
+++ b/tracked.txt
@@ -3,0 +4,1 @@
+X
";
    apply_patch_in(&git_bin, &repo_root, hunk2, false, true).unwrap();
    assert_eq!(
        std::fs::read_to_string(dir.join("tracked.txt")).unwrap(),
        "A\nb\nc\nd\n"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn discards_tracked_modifications_and_untracked_files_safely() {
    let dir = temp_repo("discard");
    let (git_bin, repo_root) = git::open_repository(dir.to_str().unwrap()).unwrap();

    std::fs::write(dir.join("tracked.txt"), "dirty\n").unwrap();
    stage_paths_in(&git_bin, &repo_root, &["tracked.txt".into()]).unwrap();
    std::fs::create_dir_all(dir.join("sub")).unwrap();
    std::fs::write(dir.join("sub/new.txt"), "brand new\n").unwrap();

    // Reject path traversal.
    assert!(discard_paths_in(&git_bin, &repo_root, &["../outside".into()], true).is_err());

    discard_paths_in(
        &git_bin,
        &repo_root,
        &["tracked.txt".into(), "sub/new.txt".into()],
        true,
    )
    .unwrap();

    assert_eq!(
        std::fs::read_to_string(dir.join("tracked.txt")).unwrap(),
        "one\n"
    );
    assert!(!dir.join("sub/new.txt").exists());
    assert!(git::status_sync(dir.to_str().unwrap()).changes.is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}
