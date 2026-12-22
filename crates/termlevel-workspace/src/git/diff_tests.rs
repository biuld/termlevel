use super::*;

#[test]
fn diff_content_returns_full_texts_and_falls_back_for_binary() {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "termlevel-git-diff-content-{}-{stamp}",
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

    let py_old = concat!(
        "\"\"\"Module docstring.\n",
        "Line 2.\nLine 3.\nLine 4.\nLine 5.\nLine 6.\nLine 7.\nLine 8.\n",
        "\"\"\"\n\nfrom typing import ClassVar, Protocol\n\nclass View:\n    x: int = 1\n",
    );
    let py_new = concat!(
        "\"\"\"Module docstring.\n",
        "Line 2.\nLine 3.\nLine 4.\nLine 5.\nLine 6.\nLine 7.\nLine 8.\n",
        "\"\"\"\n\nfrom typing import ClassVar, Literal, Protocol\n\nclass View:\n    x: int = 2\n",
    );
    std::fs::write(dir.join("views.py"), py_old).unwrap();
    std::fs::write(dir.join("blob.bin"), b"\x00\x01\x02old").unwrap();
    run(&["add", "views.py", "blob.bin"]);
    run(&["commit", "-qm", "init"]);
    let base_oid = String::from_utf8_lossy(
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

    std::fs::write(dir.join("views.py"), py_new).unwrap();
    std::fs::write(dir.join("blob.bin"), b"\x00\x01\x02new").unwrap();
    std::fs::write(dir.join("fresh.py"), "x = 1\n").unwrap();

    let head = diff_content_sync(dir.to_str().unwrap(), "views.py", "head").unwrap();
    assert!(
        head.patch
            .contains("+from typing import ClassVar, Literal, Protocol")
    );
    assert_eq!(head.old_text.as_deref(), Some(py_old));
    assert_eq!(head.new_text.as_deref(), Some(py_new));

    let base = diff_content_sync(
        dir.to_str().unwrap(),
        "views.py",
        &format!("base:{base_oid}"),
    )
    .unwrap();
    assert_eq!(base.old_text.as_deref(), Some(py_old));
    assert_eq!(base.new_text.as_deref(), Some(py_new));

    let bin = diff_content_sync(dir.to_str().unwrap(), "blob.bin", "head").unwrap();
    assert!(bin.patch.contains("Binary files"));
    assert_eq!(bin.old_text, None);
    assert_eq!(bin.new_text, None);

    let untracked = diff_content_sync(dir.to_str().unwrap(), "fresh.py", "untracked").unwrap();
    assert_eq!(untracked.old_text.as_deref(), Some(""));
    assert_eq!(untracked.new_text.as_deref(), Some("x = 1\n"));

    run(&["add", "views.py"]);
    let staged = diff_content_sync(dir.to_str().unwrap(), "views.py", "staged").unwrap();
    assert_eq!(staged.old_text.as_deref(), Some(py_old));
    assert_eq!(staged.new_text.as_deref(), Some(py_new));
    run(&["commit", "-qm", "update views"]);
    let head_oid = String::from_utf8_lossy(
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

    let commit_content =
        commit_file_content_sync(dir.to_str().unwrap(), &head_oid, "views.py", 0).unwrap();
    assert_eq!(commit_content.old_text.as_deref(), Some(py_old));
    assert_eq!(commit_content.new_text.as_deref(), Some(py_new));
    let root_content =
        commit_file_content_sync(dir.to_str().unwrap(), &base_oid, "views.py", 0).unwrap();
    assert_eq!(root_content.old_text.as_deref(), Some(""));
    assert_eq!(root_content.new_text.as_deref(), Some(py_old));

    let _ = std::fs::remove_dir_all(&dir);
}
