use super::*;
use std::{
    path::{Path, PathBuf},
    process::Command,
};

mod stash_history;
mod working_tree;

pub(super) fn temp_repo(name: &str) -> PathBuf {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "termlevel-git-ops-{name}-{}-{stamp}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let git = git::git_path().expect("git is available");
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
    run(&["init", "-q", "-b", "main"]);
    run(&["config", "user.email", "test@example.com"]);
    run(&["config", "user.name", "Test"]);
    std::fs::write(dir.join("tracked.txt"), "one\n").unwrap();
    run(&["add", "tracked.txt"]);
    run(&["commit", "-qm", "init"]);
    dir
}

fn fetch_sync(root: &str) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    fetch_in(&git, &repo_root)
}

fn pull_sync(root: &str) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    pull_in(&git, &repo_root)
}

fn push_sync(root: &str) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    push_in(&git, &repo_root)
}

fn checkout_sync(root: &str, branch: &str) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    checkout_in(&git, &repo_root, branch)
}

fn create_branch_sync(
    root: &str,
    name: &str,
    start: &str,
    checkout: bool,
) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    create_branch_in(&git, &repo_root, name, start, checkout)
}

fn delete_branch_sync(root: &str, name: &str) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    delete_branch_in(&git, &repo_root, name, false)
}

fn add_worktree_sync(root: &str, path: &str, branch: &str) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    worktree_ops::add_worktree_in(&git, &repo_root, path, branch)
}

fn remove_worktree_sync(root: &str, path: &str) -> Result<String, String> {
    let (git, repo_root) = git::open_repository(root)?;
    worktree_ops::remove_worktree_in(&git, &repo_root, path)
}

#[test]
fn creates_and_switches_branches() {
    let dir = temp_repo("branch");
    let root = dir.to_str().unwrap();
    create_branch_sync(root, "feature", "", true).unwrap();
    let branches = git::list_worktrees(root).unwrap();
    assert!(
        branches
            .iter()
            .any(|worktree| worktree.branch.as_deref() == Some("feature"))
    );
    checkout_sync(root, "main").unwrap();
    let branches = git::list_worktrees(root).unwrap();
    assert!(
        branches
            .iter()
            .any(|worktree| worktree.branch.as_deref() == Some("main"))
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn deletes_a_merged_branch_and_refuses_the_current_one() {
    let dir = temp_repo("delete");
    let root = dir.to_str().unwrap();
    create_branch_sync(root, "merged", "", false).unwrap();
    delete_branch_sync(root, "merged").unwrap();
    let git = git::git_path().unwrap();
    let output = Command::new(&git)
        .arg("-C")
        .arg(&dir)
        .args(["branch", "--list", "merged"])
        .output()
        .unwrap();
    assert!(output.stdout.is_empty());
    assert!(delete_branch_sync(root, "main").is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn adds_and_removes_a_worktree() {
    let dir = temp_repo("worktree");
    let root = dir.to_str().unwrap();
    create_branch_sync(root, "side", "", false).unwrap();
    let path = dir.join("side-worktree");
    let added = add_worktree_sync(root, path.to_str().unwrap(), "side").unwrap();
    assert!(Path::new(&added).is_dir());
    let worktrees = git::list_worktrees(root).unwrap();
    let added_path = git::canonical_path(Path::new(&added));
    assert!(
        worktrees
            .iter()
            .any(|worktree| git::canonical_path(Path::new(&worktree.path)) == added_path)
    );
    remove_worktree_sync(root, &added).unwrap();
    assert!(!Path::new(&added).exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn fetch_and_fast_forward_pull_use_the_current_worktree_upstream() {
    let dir = temp_repo("remote");
    let remote = dir.with_extension("bare");
    let peer = dir.with_extension("peer");
    let git = git::git_path().unwrap();
    let invoke = |cwd: &Path, args: &[&str]| -> String {
        let output = Command::new(&git)
            .arg("-C")
            .arg(cwd)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    let parent = dir.parent().unwrap();
    invoke(
        parent,
        &[
            "clone",
            "--bare",
            dir.to_str().unwrap(),
            remote.to_str().unwrap(),
        ],
    );
    invoke(
        parent,
        &["clone", remote.to_str().unwrap(), peer.to_str().unwrap()],
    );
    invoke(&peer, &["config", "user.email", "test@example.com"]);
    invoke(&peer, &["config", "user.name", "Test"]);
    invoke(&dir, &["remote", "add", "origin", remote.to_str().unwrap()]);
    fetch_sync(dir.to_str().unwrap()).unwrap();
    let branch = invoke(&dir, &["branch", "--show-current"]);
    invoke(
        &dir,
        &["branch", "--set-upstream-to", &format!("origin/{branch}")],
    );
    let old_head = invoke(&dir, &["rev-parse", "HEAD"]);
    std::fs::write(peer.join("tracked.txt"), "remote\n").unwrap();
    invoke(&peer, &["commit", "-am", "remote update"]);
    invoke(&peer, &["push"]);
    fetch_sync(dir.to_str().unwrap()).unwrap();
    assert_eq!(invoke(&dir, &["rev-parse", "HEAD"]), old_head);
    assert_ne!(invoke(&dir, &["rev-parse", "@{upstream}"]), old_head);
    std::fs::write(dir.join("tracked.txt"), "uncommitted\n").unwrap();
    assert!(pull_sync(dir.to_str().unwrap()).is_err());
    assert_eq!(invoke(&dir, &["rev-parse", "HEAD"]), old_head);
    assert_eq!(
        std::fs::read_to_string(dir.join("tracked.txt")).unwrap(),
        "uncommitted\n"
    );
    invoke(&dir, &["checkout", "--", "tracked.txt"]);
    pull_sync(dir.to_str().unwrap()).unwrap();
    assert_eq!(
        std::fs::read_to_string(dir.join("tracked.txt")).unwrap(),
        "remote\n"
    );
    std::fs::write(dir.join("local.txt"), "local\n").unwrap();
    invoke(&dir, &["add", "local.txt"]);
    invoke(&dir, &["commit", "-m", "local update"]);
    std::fs::write(peer.join("remote.txt"), "remote\n").unwrap();
    invoke(&peer, &["add", "remote.txt"]);
    invoke(&peer, &["commit", "-m", "another remote update"]);
    invoke(&peer, &["push"]);
    let local_head = invoke(&dir, &["rev-parse", "HEAD"]);
    assert!(pull_sync(dir.to_str().unwrap()).is_err());
    assert_eq!(invoke(&dir, &["rev-parse", "HEAD"]), local_head);
    for path in [&dir, &remote, &peer] {
        let _ = std::fs::remove_dir_all(path);
    }
}

#[test]
fn push_updates_only_the_current_upstream_and_rejects_divergence() {
    let dir = temp_repo("push");
    let remote = dir.with_extension("bare");
    let peer = dir.with_extension("peer");
    let git = git::git_path().unwrap();
    let invoke = |cwd: &Path, args: &[&str]| -> String {
        let output = Command::new(&git)
            .arg("-C")
            .arg(cwd)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    let parent = dir.parent().unwrap();
    invoke(
        parent,
        &[
            "clone",
            "--bare",
            dir.to_str().unwrap(),
            remote.to_str().unwrap(),
        ],
    );
    invoke(
        parent,
        &["clone", remote.to_str().unwrap(), peer.to_str().unwrap()],
    );
    invoke(&peer, &["config", "user.email", "test@example.com"]);
    invoke(&peer, &["config", "user.name", "Test"]);
    assert!(
        push_sync(dir.to_str().unwrap())
            .unwrap_err()
            .contains("no remote")
    );
    invoke(&dir, &["remote", "add", "origin", remote.to_str().unwrap()]);
    fetch_sync(dir.to_str().unwrap()).unwrap();
    let branch = invoke(&dir, &["branch", "--show-current"]);
    invoke(
        &dir,
        &["branch", "--set-upstream-to", &format!("origin/{branch}")],
    );
    invoke(
        &dir,
        &["config", "remote.origin.push", "+refs/heads/*:refs/heads/*"],
    );
    invoke(&dir, &["branch", "unrelated"]);
    std::fs::write(dir.join("local.txt"), "local\n").unwrap();
    invoke(&dir, &["add", "local.txt"]);
    invoke(&dir, &["commit", "-m", "local change"]);
    push_sync(dir.to_str().unwrap()).unwrap();
    assert_eq!(
        invoke(&remote, &["rev-parse", &format!("refs/heads/{branch}")]),
        invoke(&dir, &["rev-parse", "HEAD"])
    );
    let unrelated = Command::new(&git)
        .arg("-C")
        .arg(&remote)
        .args(["show-ref", "--verify", "--quiet", "refs/heads/unrelated"])
        .status()
        .unwrap();
    assert!(
        !unrelated.success(),
        "configured wildcard must not push another branch"
    );

    invoke(&peer, &["pull", "--ff-only"]);
    std::fs::write(peer.join("remote.txt"), "remote\n").unwrap();
    invoke(&peer, &["add", "remote.txt"]);
    invoke(&peer, &["commit", "-m", "remote change"]);
    invoke(&peer, &["push"]);
    let remote_head = invoke(&remote, &["rev-parse", &format!("refs/heads/{branch}")]);
    std::fs::write(dir.join("local2.txt"), "local again\n").unwrap();
    invoke(&dir, &["add", "local2.txt"]);
    invoke(&dir, &["commit", "-m", "divergent local change"]);
    assert!(push_sync(dir.to_str().unwrap()).is_err());
    assert_eq!(
        invoke(&remote, &["rev-parse", &format!("refs/heads/{branch}")]),
        remote_head
    );
    invoke(&dir, &["checkout", "--detach"]);
    assert!(
        push_sync(dir.to_str().unwrap())
            .unwrap_err()
            .contains("detached HEAD")
    );
    for path in [&dir, &remote, &peer] {
        let _ = std::fs::remove_dir_all(path);
    }
}

#[test]
fn push_publishes_new_branch_with_single_remote_and_rejects_multiple_remotes() {
    let dir = temp_repo("push-publish");
    let remote = dir.with_extension("bare");
    let remote2 = dir.with_extension("bare2");
    let git = git::git_path().unwrap();
    let invoke = |cwd: &Path, args: &[&str]| -> String {
        let output = Command::new(&git)
            .arg("-C")
            .arg(cwd)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    let parent = dir.parent().unwrap();
    invoke(
        parent,
        &[
            "clone",
            "--bare",
            dir.to_str().unwrap(),
            remote.to_str().unwrap(),
        ],
    );
    invoke(
        parent,
        &[
            "clone",
            "--bare",
            dir.to_str().unwrap(),
            remote2.to_str().unwrap(),
        ],
    );
    invoke(&dir, &["remote", "add", "origin", remote.to_str().unwrap()]);
    invoke(
        &dir,
        &["config", "remote.origin.push", "+refs/heads/*:refs/heads/*"],
    );
    invoke(&dir, &["branch", "unrelated"]);
    invoke(&dir, &["checkout", "-b", "feature/auto-publish"]);
    std::fs::write(dir.join("feature.txt"), "hello\n").unwrap();
    invoke(&dir, &["add", "feature.txt"]);
    invoke(&dir, &["commit", "-m", "feature commit"]);

    push_sync(dir.to_str().unwrap()).unwrap();
    assert_eq!(
        invoke(&remote, &["rev-parse", "refs/heads/feature/auto-publish"]),
        invoke(&dir, &["rev-parse", "HEAD"])
    );
    assert_eq!(
        invoke(
            &dir,
            &["config", "--get", "branch.feature/auto-publish.remote"]
        ),
        "origin"
    );
    assert_eq!(
        invoke(
            &dir,
            &["config", "--get", "branch.feature/auto-publish.merge"]
        ),
        "refs/heads/feature/auto-publish"
    );
    let unrelated = Command::new(&git)
        .arg("-C")
        .arg(&remote)
        .args(["show-ref", "--verify", "--quiet", "refs/heads/unrelated"])
        .status()
        .unwrap();
    assert!(
        !unrelated.success(),
        "auto-publish must not push unrelated branches"
    );

    invoke(
        &dir,
        &["remote", "add", "upstream", remote2.to_str().unwrap()],
    );
    std::fs::write(dir.join("feature2.txt"), "more\n").unwrap();
    invoke(&dir, &["add", "feature2.txt"]);
    invoke(&dir, &["commit", "-m", "second feature commit"]);
    push_sync(dir.to_str().unwrap()).unwrap();
    assert_eq!(
        invoke(&remote, &["rev-parse", "refs/heads/feature/auto-publish"]),
        invoke(&dir, &["rev-parse", "HEAD"])
    );

    invoke(&dir, &["checkout", "-b", "feature/ambiguous"]);
    let err = push_sync(dir.to_str().unwrap()).unwrap_err();
    assert!(
        err.contains("multiple remotes"),
        "expected multiple remotes error, got: {err}"
    );
    let published = Command::new(&git)
        .arg("-C")
        .arg(&remote)
        .args([
            "show-ref",
            "--verify",
            "--quiet",
            "refs/heads/feature/ambiguous",
        ])
        .status()
        .unwrap();
    assert!(!published.success());

    for path in [&dir, &remote, &remote2] {
        let _ = std::fs::remove_dir_all(path);
    }
}
