use super::super::{
    create_branch_in, delete_branch_in,
    stash_history::{
        abort_operation_in, cherry_pick_in, create_tag_in, delete_tag_in, rename_branch_in,
        revert_commit_in, smart_checkout_in, stash_apply_in, stash_drop_in, stash_pop_in,
        stash_push_in,
    },
    working_tree::{commit_changes_in, stage_paths_in},
};
use super::temp_repo;
use crate::git;
use std::process::Command;

#[test]
fn stash_lifecycle_and_smart_checkout_carry_dirty_changes_across_branches() {
    let dir = temp_repo("stash-smart-checkout");
    let (git_bin, repo_root) = git::open_repository(dir.to_str().unwrap()).unwrap();

    create_branch_in(&git_bin, &repo_root, "feature", "HEAD", false).unwrap();

    // Clean working tree refuses empty stash.
    assert!(stash_push_in(&git_bin, &repo_root, "empty", true).is_err());

    std::fs::write(dir.join("tracked.txt"), "one\nstashed\n").unwrap();
    std::fs::write(dir.join("draft.txt"), "untracked draft\n").unwrap();

    stash_push_in(&git_bin, &repo_root, "wip draft", true).unwrap();
    assert!(!dir.join("draft.txt").exists());
    let list = git::stashes_sync(dir.to_str().unwrap());
    assert_eq!(list.stashes.len(), 1);
    assert!(list.stashes[0].message.contains("wip draft"));

    stash_apply_in(&git_bin, &repo_root, 0).unwrap();
    assert!(dir.join("draft.txt").exists());
    assert_eq!(git::stashes_sync(dir.to_str().unwrap()).stashes.len(), 1);

    // Drop the applied stash, then test Smart Checkout from `main` -> `feature` with dirty files.
    stash_drop_in(&git_bin, &repo_root, 0).unwrap();
    assert!(git::stashes_sync(dir.to_str().unwrap()).stashes.is_empty());

    let msg = smart_checkout_in(&git_bin, &repo_root, "feature").unwrap();
    assert!(msg.contains("feature"), "got: {msg}");
    let status = git::status_sync(dir.to_str().unwrap());
    assert_eq!(status.branch.as_deref(), Some("feature"));
    assert!(dir.join("draft.txt").exists());
    assert_eq!(
        std::fs::read_to_string(dir.join("tracked.txt")).unwrap(),
        "one\nstashed\n"
    );

    // Stash and pop round-trip.
    stash_push_in(&git_bin, &repo_root, "", true).unwrap();
    stash_pop_in(&git_bin, &repo_root, 0).unwrap();
    assert!(git::stashes_sync(dir.to_str().unwrap()).stashes.is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn renames_and_force_deletes_unmerged_branches_and_manages_tags() {
    let dir = temp_repo("branch-tag-ops");
    let (git_bin, repo_root) = git::open_repository(dir.to_str().unwrap()).unwrap();

    create_branch_in(&git_bin, &repo_root, "wip", "HEAD", true).unwrap();
    std::fs::write(dir.join("wip.txt"), "unmerged\n").unwrap();
    stage_paths_in(&git_bin, &repo_root, &["wip.txt".into()]).unwrap();
    commit_changes_in(&git_bin, &repo_root, "wip commit", false).unwrap();

    rename_branch_in(&git_bin, &repo_root, "wip", "wip-renamed").unwrap();
    assert_eq!(
        git::status_sync(dir.to_str().unwrap()).branch.as_deref(),
        Some("wip-renamed")
    );

    // Switch back to main: normal delete `-d` refuses unmerged branch, explicit `force: true` (`-D`) succeeds.
    super::super::checkout_in(&git_bin, &repo_root, "main").unwrap();
    assert!(delete_branch_in(&git_bin, &repo_root, "wip-renamed", false).is_err());
    delete_branch_in(&git_bin, &repo_root, "wip-renamed", true).unwrap();

    // Lightweight and annotated tags.
    create_tag_in(&git_bin, &repo_root, "v0.1.0", "HEAD", "").unwrap();
    create_tag_in(&git_bin, &repo_root, "v0.2.0", "HEAD", "Release v0.2.0").unwrap();
    assert!(create_tag_in(&git_bin, &repo_root, "v0.1.0", "HEAD", "").is_err());
    delete_tag_in(&git_bin, &repo_root, "v0.1.0").unwrap();
    let tag_out = Command::new(&git_bin)
        .arg("-C")
        .arg(&repo_root)
        .args(["tag", "--list"])
        .output()
        .unwrap();
    assert_eq!(String::from_utf8_lossy(&tag_out.stdout).trim(), "v0.2.0");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn cherry_picks_reverts_and_aborts_conflicting_operations() {
    let dir = temp_repo("cherry-revert-abort");
    let (git_bin, repo_root) = git::open_repository(dir.to_str().unwrap()).unwrap();

    create_branch_in(&git_bin, &repo_root, "side", "HEAD", true).unwrap();
    std::fs::write(dir.join("side.txt"), "from side\n").unwrap();
    stage_paths_in(&git_bin, &repo_root, &["side.txt".into()]).unwrap();
    commit_changes_in(&git_bin, &repo_root, "add side.txt", false).unwrap();
    let side_oid = String::from_utf8_lossy(
        &Command::new(&git_bin)
            .arg("-C")
            .arg(&repo_root)
            .args(["rev-parse", "HEAD"])
            .output()
            .unwrap()
            .stdout,
    )
    .trim()
    .to_owned();

    // Conflicting commit on side modifying tracked.txt.
    std::fs::write(dir.join("tracked.txt"), "side conflict\n").unwrap();
    stage_paths_in(&git_bin, &repo_root, &["tracked.txt".into()]).unwrap();
    commit_changes_in(&git_bin, &repo_root, "side tracked edit", false).unwrap();
    let conflict_oid = String::from_utf8_lossy(
        &Command::new(&git_bin)
            .arg("-C")
            .arg(&repo_root)
            .args(["rev-parse", "HEAD"])
            .output()
            .unwrap()
            .stdout,
    )
    .trim()
    .to_owned();

    super::super::checkout_in(&git_bin, &repo_root, "main").unwrap();
    cherry_pick_in(&git_bin, &repo_root, &side_oid).unwrap();
    assert!(dir.join("side.txt").exists());

    // Revert the cherry-picked commit cleanly.
    revert_commit_in(&git_bin, &repo_root, "HEAD").unwrap();
    assert!(!dir.join("side.txt").exists());

    // Diverge tracked.txt on main, trigger a cherry-pick conflict, and abort cleanly.
    std::fs::write(dir.join("tracked.txt"), "main conflict\n").unwrap();
    stage_paths_in(&git_bin, &repo_root, &["tracked.txt".into()]).unwrap();
    commit_changes_in(&git_bin, &repo_root, "main tracked edit", false).unwrap();

    assert!(cherry_pick_in(&git_bin, &repo_root, &conflict_oid).is_err());
    assert_eq!(
        git::status_sync(dir.to_str().unwrap()).operation.as_deref(),
        Some("cherry-pick")
    );
    let aborted = abort_operation_in(&git_bin, &repo_root).unwrap();
    assert_eq!(aborted, "Aborted cherry-pick.");
    let after = git::status_sync(dir.to_str().unwrap());
    assert!(after.operation.is_none());
    assert!(after.changes.is_empty());

    let _ = std::fs::remove_dir_all(&dir);
}
