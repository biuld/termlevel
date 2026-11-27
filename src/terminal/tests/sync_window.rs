use super::{emulator, lines};
use crate::terminal::*;

#[test]
fn synchronized_output_is_atomic_and_has_a_timeout() {
    let mut term = emulator(20, 3, 0);
    term.feed(b"A\x1b[?2026hB");
    assert_eq!(term.line(0).text(), "A");
    let deadline = term.sync_deadline().unwrap();
    assert!(term.flush_sync(deadline + std::time::Duration::from_nanos(1), false));
    assert_eq!(term.line(0).text(), "AB");
    term.feed(b"\x1b[?2026hC\x1b[?2026l");
    assert_eq!(term.line(0).text(), "ABC");
    assert!(!term.flush_sync(deadline, true));
}

#[test]
fn synchronized_image_replacement_keeps_the_previous_pixels_until_commit() {
    let mut term = GhosttyEmulator::new(TerminalSize::new(80, 24), 100);
    term.resize_cells(TerminalSize::new(80, 24), 8, 16);
    let mut window = crate::session_view::window::Window::default();
    term.feed(b"\x1b_Ga=T,f=32,s=1,v=1,c=2,r=2,i=49374;/wAA/w==\x1b\\");
    let mut previous = term
        .begin_window(&mut window, false, None)
        .unwrap()
        .finish();
    assert_eq!(previous.images.len(), 1);
    for n in 0..20 {
        term.feed(b"\x1b[?2026h");
        term.feed(b"\x1b_Ga=d,d=I,i=49374,q=2;\x1b\\");
        let held = term
            .begin_window(&mut window, false, Some(&previous))
            .unwrap()
            .finish();
        assert_eq!(held.images.len(), 1, "held replacement {n}");
        assert_eq!(
            &*held.images[0].pixels.rgba,
            &*previous.images[0].pixels.rgba
        );
        let payload = if n % 2 == 0 { "AP8A/w==" } else { "/wAA/w==" };
        term.feed(
            format!("\x1b[H\x1b_Ga=T,f=32,s=1,v=1,c=2,r=2,i=49374;{payload}\x1b\\\x1b[?2026l")
                .as_bytes(),
        );
        previous = term
            .begin_window(&mut window, false, Some(&held))
            .unwrap()
            .finish();
        assert_eq!(previous.images.len(), 1, "committed replacement {n}");
        let expected = if n % 2 == 0 {
            [0, 255, 0, 255]
        } else {
            [255, 0, 0, 255]
        };
        assert_eq!(
            &*previous.images[0].pixels.rgba, &expected,
            "replacement {n}"
        );
    }
}

#[test]
fn active_chunked_image_transfer_survives_the_initial_sync_deadline() {
    use crate::session_view::window::Window;
    let mut term = emulator(20, 3, 0);
    term.resize_cells(TerminalSize::new(20, 3), 8, 16);
    term.feed(b"\x1b_Ga=T,f=32,s=1,v=1,c=1,r=1,i=42;/wAA/w==\x1b\\\x1b[H");
    let mut window = Window::default();
    let previous = term.capture_window(&mut window, false, None).unwrap();
    term.feed(b"\x1b[?2026h\x1b[?25l\x1b_Ga=d,d=I,i=42;\x1b\\");
    let since = term.state.borrow().terminal.render_hold().unwrap().since;
    let original_deadline = term.sync_deadline().unwrap();
    for (ms, chunk) in [
        (
            100,
            &b"\x1b_Ga=T,f=32,s=1,v=1,c=1,r=1,i=42,m=1;AP8A\x1b\\"[..],
        ),
        (200, &b"\x1b_Gm=1;/w==\x1b\\"[..]),
    ] {
        let now = since + Duration::from_millis(ms);
        term.feed_at(chunk, now);
        assert!(!term.flush_sync(now, false));
        let held = term
            .capture_window(&mut window, false, Some(&previous))
            .unwrap();
        assert_eq!(&*held.images[0].pixels.rgba, &[255, 0, 0, 255]);
        assert!(held.frame.cursor.visible);
    }
    assert!(term.sync_deadline().unwrap() > original_deadline);
    term.feed_at(
        b"\x1b_Gm=0;\x1b\\\x1b[H\x1b[?25h\x1b[?2026l",
        since + Duration::from_millis(250),
    );
    let next = term
        .capture_window(&mut window, false, Some(&previous))
        .unwrap();
    assert_eq!(&*next.images[0].pixels.rgba, &[0, 255, 0, 255]);
    assert!(next.frame.cursor.visible);
    assert!(term.sync_deadline().is_none());
}

#[test]
fn sync_watchdog_flushes_idle_output_and_bounds_continuous_output() {
    let mut term = emulator(20, 3, 0);
    term.feed(b"\x1b[?2026hA");
    let since = term.state.borrow().terminal.render_hold().unwrap().since;
    term.feed_at(b"B", since + Duration::from_millis(100));
    assert!(!term.flush_sync(since + Duration::from_millis(200), false));
    assert!(term.flush_sync(since + Duration::from_millis(250), false));
    assert_eq!(term.line(0).text(), "AB");

    term.feed(b"\x1b[?2026h");
    let since = term.state.borrow().terminal.render_hold().unwrap().since;
    for ms in (100..=1000).step_by(100) {
        let now = since + Duration::from_millis(ms);
        term.feed_at(b"C", now);
        assert_eq!(term.flush_sync(now, false), ms == 1000);
    }
    assert!(!term.render_held());
    assert!(term.line(0).text().ends_with("CCCCCCCCCC"));
}

#[test]
fn synchronized_snapshot_does_not_consume_another_renderers_dirty_rows() {
    let mut term = emulator(20, 3, 10);
    term.feed(b"old");
    assert_eq!(term.line(0).text(), "old");
    term.feed(b"A\x1b[?2026h\x1b[?2026l");
    assert_eq!(term.line(0).text(), "oldA");
    term.feed(b"\x1b[?2026h\x1b[31mB");
    assert_eq!(term.line(0).text(), "oldA");
    assert!(term.flush_sync(Instant::now(), true));
    assert_eq!(term.line(0).text(), "oldAB");
}

#[test]
fn consecutive_sync_holds_preserve_the_last_displayed_frame() {
    use crate::session_view::window::Window;
    let mut term = emulator(20, 3, 10);
    let mut window = Window::default();

    term.feed(b"header\r\n\x1b[?2026h");
    let first_hold = term.capture_window(&mut window, false, None).unwrap();
    assert_eq!(window_text(&first_hold, 1), "");

    term.feed(b"streamed text\x1b[?2026l");
    let displayed = term
        .capture_window(&mut window, false, Some(&first_hold))
        .unwrap();
    assert_eq!(window_text(&displayed, 1), "streamed text");

    term.feed(b"\x1b[?2026h\r\x1b[2K");
    let second_hold = term
        .capture_window(&mut window, false, Some(&displayed))
        .unwrap();
    assert_eq!(second_hold.text, displayed.text);

    term.feed(b"more text\x1b[?2026l");
    let committed = term
        .capture_window(&mut window, false, Some(&second_hold))
        .unwrap();
    assert_eq!(window_text(&committed, 1), "more text");
}

#[test]
fn a_hold_started_after_output_in_the_same_chunk_keeps_history_bounded() {
    let mut term = emulator(20, 2, 2);
    term.feed(b"zero\r\none\r\ntwo\r\nthree\r\nfour\x1b[?2026hheld");
    assert_eq!(term.line_count(), 4);
    assert_eq!(lines(&term), ["one", "two", "three", "four"]);
    assert!(term.flush_sync(Instant::now(), true));
    assert_eq!(lines(&term), ["one", "two", "three", "fourheld"]);
}

#[test]
fn ghostty_encodes_committed_unicode_and_function_keys() {
    let mut term = emulator(80, 24, 100);
    assert_eq!(
        term.encode_text("中文e\u{301}").unwrap(),
        "中文e\u{301}".as_bytes()
    );
    let event = termlevel_ghostty_vt::KeyEvent::press(raw::GHOSTTY_KEY_F5, "");
    assert_eq!(term.encode_key(&event).unwrap(), b"\x1b[15~");
    term.feed(b"\x1b[>8u");
    assert_eq!(term.encode_text("a").unwrap(), b"\x1b[97u");
}

#[test]
fn native_spans_anchor_wide_and_combining_text_to_grid_columns() {
    let mut emu = GhosttyEmulator::new(TerminalSize::new(20, 4), 10);
    emu.feed("ab中文e\u{301}Z".as_bytes());
    let runs = emu.grid_runs(0);
    let spans: Vec<_> = runs
        .iter()
        .map(|r| (r.col, r.cells, r.run.text.as_str()))
        .collect();
    assert_eq!(
        spans,
        [
            (0, 2, "ab"),
            (2, 2, "中"),
            (4, 2, "文"),
            (6, 1, "e\u{301}"),
            (7, 1, "Z")
        ]
    );
    assert_eq!(emu.input_cursor().col, 8);
    emu.feed(b"\x1b[?25l");
    assert!(emu.cursor().is_none());
    assert_eq!(
        emu.input_cursor().col,
        8,
        "IME anchor remains valid with hidden TUI cursor"
    );
}

fn window_text(snap: &WindowSnap, row: usize) -> String {
    snap.rows[row]
        .iter()
        .map(|run| run.run.text.as_str())
        .collect()
}

#[test]
fn grid_window_uses_frame_rows_and_clear_never_reveals_history() {
    use crate::session_view::window::Window;
    let mut term = emulator(20, 3, 10);
    term.feed(b"one\r\ntwo\r\nthree\r\nfour\r\nfive\r\n");
    let mut w = Window::default();
    let before = term.capture_window(&mut w, false, None).unwrap();
    term.feed(b"\x1b[H\x1b[2Jnew prompt");
    let snap = term.capture_window(&mut w, false, Some(&before)).unwrap();
    assert_eq!(snap.origin, snap.count - 3);
    assert_eq!(window_text(&snap, 0), "new prompt");
    assert!(window_text(&snap, 1).is_empty());
    let repeated = term.capture_window(&mut w, false, Some(&snap)).unwrap();
    assert!(Arc::ptr_eq(&snap, &repeated));
}

#[test]
fn grid_history_anchor_follows_reflow_and_survives_alternate_screen() {
    use crate::session_view::window::Window;
    let mut term = emulator(12, 3, 20);
    term.feed(b"abcdefghijkl\r\nTARGET\r\nnext\r\nlast\r\nprompt");
    let mut w = Window::default();
    term.capture_window(&mut w, false, None).unwrap();
    w.follow_user(1);
    let snap = term.capture_window(&mut w, true, None).unwrap();
    assert_eq!(window_text(&snap, 0), "TARGET");
    term.resize(TerminalSize::new(6, 3));
    let snap = term.capture_window(&mut w, false, Some(&snap)).unwrap();
    assert_eq!(window_text(&snap, 0), "TARGET");
    assert!(snap.origin > 1, "preceding soft line gained a physical row");
    term.feed(b"\x1b[?1049hFULL SCREEN");
    let alt = term.capture_window(&mut w, false, Some(&snap)).unwrap();
    assert!(alt.alternate);
    assert_eq!(alt.origin, 0);
    term.feed(b"\x1b[2J\x1b[?1049l");
    let restored = term.capture_window(&mut w, false, Some(&alt)).unwrap();
    assert!(!restored.alternate);
    assert_eq!(window_text(&restored, 0), "TARGET");
    term.resize(TerminalSize::new(20, 3));
    let wide = term.capture_window(&mut w, false, Some(&restored)).unwrap();
    assert_eq!(window_text(&wide, 0), "TARGET");
}

#[test]
fn consecutive_sync_transactions_publish_completed_boundary_without_an_unheld_tick() {
    use crate::session_view::window::Window;
    let mut term = emulator(20, 3, 20);
    term.feed(b"\x1b[?1049hZERO");
    let mut window = Window::default();
    let mut shown = term.capture_window(&mut window, false, None).unwrap();
    term.feed(b"\x1b[?2026h\x1b[HFRAME_000");
    for n in 1..=160 {
        term.feed(format!("\x1b[?2026l\x1b[?2026h\x1b[HFRAME_{n:03}").as_bytes());
        assert!(term.render_held());
        let next = term
            .capture_window(&mut window, false, Some(&shown))
            .unwrap();
        assert_eq!(window_text(&next, 0), format!("FRAME_{:03}", n - 1));
        assert!(!Arc::ptr_eq(&next, &shown));
        let repeat = term
            .capture_window(&mut window, false, Some(&next))
            .unwrap();
        assert!(Arc::ptr_eq(&repeat, &next), "same boundary must be cached");
        shown = next;
    }
    term.feed(b"\x1b[?2026l");
    let final_frame = term
        .capture_window(&mut window, false, Some(&shown))
        .unwrap();
    assert_eq!(window_text(&final_frame, 0), "FRAME_160");
}

#[test]
fn held_active_boundary_never_reads_partial_live_screen_or_size() {
    use crate::session_view::window::Window;
    let mut term = emulator(12, 3, 20);
    term.feed(b"READY");
    let mut window = Window::default();
    let before = term.capture_window(&mut window, false, None).unwrap();
    term.feed(b"\x1b[?2026h\x1b[?1049hSECRET");
    let held = term
        .capture_window(&mut window, false, Some(&before))
        .unwrap();
    assert_eq!(window_text(&held, 0), "READY");
    assert!(!held.alternate);
    assert_eq!((held.frame.cols, held.frame.rows), (12, 3));
    term.feed(b" MORE PARTIAL");
    let same = term
        .capture_window(&mut window, false, Some(&held))
        .unwrap();
    assert!(Arc::ptr_eq(&same, &held));
    term.feed(b"\x1b[?2026l\x1b[?2026h\x1b[2JINCOMPLETE");
    let committed = term
        .capture_window(&mut window, false, Some(&same))
        .unwrap();
    assert!(committed.alternate);
    assert!(committed.text.contains("SECRET"));
    assert!(!committed.text.contains("INCOMPLETE"));
}

#[test]
fn held_window_freezes_screen_identity_until_native_resize_commits() {
    use crate::session_view::window::Window;
    let mut term = emulator(12, 3, 20);
    term.feed(b"old0\r\nold1\r\nold2\r\nold3\r\nprompt");
    let mut w = Window::default();
    term.capture_window(&mut w, false, None).unwrap();
    w.follow_user(0);
    let before = term.capture_window(&mut w, true, None).unwrap();
    term.feed(b"\x1b[?2026h\x1b[?1049hSECRET");
    assert!(term.render_held(), "hold survived screen switch");
    let held = term.capture_window(&mut w, false, Some(&before)).unwrap();
    assert!(Arc::ptr_eq(&held, &before));
    assert_eq!(
        (held.frame.cols, held.frame.rows, held.alternate),
        (12, 3, false)
    );
    assert_eq!(w.origin, before.origin);
    let mut initial = Window::default();
    let initial = term.capture_window(&mut initial, false, None).unwrap();
    assert_eq!(
        (initial.frame.cols, initial.frame.rows, initial.alternate),
        (12, 3, false)
    );
    term.resize(TerminalSize::new(30, 8));
    assert!(
        !term.render_held(),
        "libghostty-vt 1.0.2 resize commits the hold"
    );
    let released = term.capture_window(&mut w, false, Some(&held)).unwrap();
    assert_eq!(
        (released.frame.cols, released.frame.rows, released.alternate),
        (30, 8, true)
    );
}

#[test]
fn grid_selection_changes_snapshot_even_when_text_does_not_change() {
    use crate::session_view::window::Window;
    let mut term = emulator(20, 3, 10);
    term.feed(b"select me");
    let mut w = Window::default();
    let before = term.capture_window(&mut w, false, None).unwrap();
    term.select((0, 0), (5, 0), false, false);
    let selected = term.capture_window(&mut w, false, Some(&before)).unwrap();
    assert!(!Arc::ptr_eq(&before.frame, &selected.frame));
    assert!(selected.rows[0].iter().any(|run| run.selected));
}

#[test]
fn grid_image_snapshot_uses_active_frame_and_animation_idle_keeps_identity() {
    use crate::session_view::window::Window;
    let mut term = emulator(10, 3, 10);
    term.resize_cells(TerminalSize::new(10, 3), 8, 16);
    term.feed(b"\x1b_Ga=T,f=32,s=1,v=1,c=1,r=1,i=42;/wAA/w==\x1b\\");
    let mut w = Window::default();
    let before = term.capture_window(&mut w, false, None).unwrap();
    assert_eq!(before.images.len(), 1);
    assert!(Arc::ptr_eq(
        &before.images[0].pixels,
        &before.frame.images[0].pixels
    ));
    assert!(!term.tick_images(1));
    let after = term.capture_window(&mut w, false, Some(&before)).unwrap();
    assert!(Arc::ptr_eq(&before, &after));
}

#[test]
fn window_second_phase_uses_only_owned_data_after_terminal_mutation_and_drop() {
    use crate::session_view::window::Window;
    let mut term = emulator(20, 3, 10);
    term.feed(b"old\x1b[31mRED");
    let mut w = Window::default();
    let capture = term.begin_window(&mut w, false, None).unwrap();
    term.feed(b"\x1b[2J\x1b[HNEW\x1b]4;1;rgb:00/ff/00\x07");
    drop(term);
    let snap = capture.finish();
    assert_eq!(window_text(&snap, 0), "oldRED");
    assert_eq!(
        snap.rows[0][1].run.style.fg,
        Some(TerminalColor::Indexed(1))
    );
    assert!(snap.text.starts_with("oldRED\n"));
}
