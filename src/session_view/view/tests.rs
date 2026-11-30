use super::{file_link, release_action, release_action_in_snap, whole_rows};
use crate::{
    session_view::{link, window::Window},
    terminal::GhosttyEmulator,
};
use nsh_base::TerminalSize;

#[test]
fn large_wheel_deltas_are_not_truncated() {
    assert_eq!(whole_rows(65.0), 65);
    assert_eq!(whole_rows(-33.0), 33);
    assert_eq!(whole_rows(0.99), 0);
    assert_eq!(whole_rows(-1.99), 1);
}

#[test]
fn release_uses_the_final_cell_not_a_queued_intermediate_one() {
    assert_eq!(release_action(Some((3, 4)), (3, 4)), Some(false));
    assert_eq!(release_action(Some((3, 4)), (9, 4)), Some(true));
    assert_eq!(release_action(None, (3, 4)), None);
}

#[test]
fn click_jitter_within_same_wide_character_clears_selection() {
    let mut emu = GhosttyEmulator::new(TerminalSize::new(20, 2), 0);
    emu.feed("你好世界".as_bytes());
    let snap = emu.capture_snap(&mut Window::default());
    // "你" occupies cols 0 and 1; pressing on 0 and releasing on 1 (or vice versa) is a click.
    assert_eq!(
        release_action_in_snap(&snap, Some((0, 0)), (1, 0)),
        Some(false)
    );
    assert_eq!(
        release_action_in_snap(&snap, Some((1, 0)), (0, 0)),
        Some(false)
    );
    // Dragging from "你" (col 0) to "好" (col 2) extends selection.
    assert_eq!(
        release_action_in_snap(&snap, Some((0, 0)), (2, 0)),
        Some(true)
    );
}

#[test]
fn file_links_carry_position_and_directory() {
    let root = std::env::temp_dir().join(format!("termlevel-file-link-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let file = root.join("main.rs");
    std::fs::write(&file, "x").unwrap();
    let target = link::Target::File {
        path: file,
        line: Some(12),
        column: Some(3),
        is_dir: false,
    };
    let link = file_link(&target, "open", "local").unwrap();
    assert_eq!(link.line, Some(12));
    assert_eq!(link.column, Some(3));
    assert_eq!(link.host_id, "local");
    assert!(!link.directory);
    let directory = link::Target::File {
        path: root.clone(),
        line: None,
        column: None,
        is_dir: true,
    };
    let remote_dir = file_link(&directory, "files", "prod-ssh").unwrap();
    assert!(remote_dir.directory);
    assert_eq!(remote_dir.host_id, "prod-ssh");
    assert!(
        file_link(
            &link::Target::Url("https://example.com".into()),
            "open",
            "local"
        )
        .is_none()
    );
    std::fs::remove_dir_all(root).unwrap();
}
