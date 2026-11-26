use super::*;
use termlevel_ghostty_vt::{MouseShape, ProgramStatusState, ProgressState, SemanticPromptKind};

mod sync_window;

pub(super) fn emulator(cols: u16, rows: u16, history: usize) -> GhosttyEmulator {
    GhosttyEmulator::new(TerminalSize::new(cols, rows), history)
}

pub(super) fn lines(term: &GhosttyEmulator) -> Vec<String> {
    (0..term.line_count())
        .map(|i| term.line(i).text())
        .collect()
}

#[test]
fn split_utf8_and_escape_sequences_keep_parser_state() {
    let mut term = emulator(20, 3, 10);
    for byte in "中e\u{301}\x1b[38;2;1;2;3m文".as_bytes() {
        term.feed(&[*byte]);
    }
    assert_eq!(term.line(0).text(), "中e\u{301}文");
    assert_eq!(
        term.line(0).runs[1].style.fg,
        Some(TerminalColor::Rgb(1, 2, 3))
    );
    assert_eq!(term.cursor().unwrap().col, 5);
}

#[test]
fn styles_and_background_spaces_survive_conversion() {
    let mut term = emulator(20, 2, 0);
    term.feed(b"\x1b[1;2;3;4;7;9;31;48;5;200mA \x1b[0mB");
    let line = term.line(0);
    assert_eq!(line.text(), "A B");
    let style = line.runs[0].style;
    assert_eq!(style.fg, Some(TerminalColor::Indexed(1)));
    assert_eq!(style.bg, Some(TerminalColor::Indexed(200)));
    assert!(style.bold && style.dim && style.italic && style.underline);
    assert!(style.inverse && style.strikethrough);
    assert_eq!(line.runs[1].style, TerminalStyle::default());
    term.feed(b"\r\n\x1b[44m  ");
    assert!(term.line(1).text().starts_with("  "));
    assert_eq!(
        term.line(1).runs[0].style.bg,
        Some(TerminalColor::Indexed(4))
    );
}

#[test]
fn search_matches_case_insensitively_in_order() {
    let mut term = emulator(20, 4, 10);
    term.feed(b"Hello\r\nhello\r\nnone");
    let hits = term.search("HELLO");
    assert_eq!(hits.len(), 2);
    assert_eq!(
        hits[0],
        SearchHit {
            line: 0,
            col: 0,
            cols: 5
        }
    );
    assert_eq!(hits[1].line, 1);
    assert!(term.search("").is_empty());
    assert!(term.search("missing").is_empty());
}

#[test]
fn search_wide_glyph_uses_its_column_span() {
    let mut term = emulator(20, 2, 4);
    term.feed("a中b".as_bytes());
    assert_eq!(
        term.search("中"),
        vec![SearchHit {
            line: 0,
            col: 1,
            cols: 2
        }]
    );
}

#[test]
fn scrollback_limit_keeps_ten_thousand_lines() {
    assert_eq!(SCROLLBACK_LIMIT, 10_000);
    assert_eq!(clamp_scrollback(1), SCROLLBACK_MIN);
    assert_eq!(clamp_scrollback(usize::MAX), SCROLLBACK_MAX);
}

#[test]
fn set_scrollback_drops_the_oldest_lines() {
    let mut term = emulator(10, 2, 4);
    term.feed(b"zero\r\none\r\ntwo\r\nthree\r\nfour");
    assert_eq!(lines(&term), ["zero", "one", "two", "three", "four"]);
    term.set_scrollback(2);
    assert_eq!(lines(&term), ["one", "two", "three", "four"]);
    term.set_scrollback(20);
    assert_eq!(
        lines(&term),
        ["one", "two", "three", "four"],
        "growing the limit cannot resurrect discarded rows"
    );
    assert!(term.backend_events().is_empty());
}

#[test]
fn history_is_bounded_and_ordered_oldest_first() {
    let mut term = emulator(10, 2, 2);
    term.feed(b"zero\r\none\r\ntwo\r\nthree\r\nfour");
    assert_eq!(lines(&term), ["one", "two", "three", "four"]);
    assert!(term.line(4).runs.is_empty());
    assert_eq!(term.cursor().unwrap().row, 1);
}

#[test]
fn clear_erases_the_screen_and_keeps_scrolled_history() {
    let mut term = emulator(20, 3, 10);
    term.feed(b"one\r\ntwo\r\nthree\r\nfour\r\nfive\r\n");
    term.feed(b"\x1b[H\x1b[2Jnew prompt");
    assert_eq!(lines(&term), ["one", "two", "three", "new prompt", "", ""]);
    assert_eq!(term.cursor().unwrap().row, 0);
}

#[test]
fn alternate_screen_restores_primary_and_has_no_history() {
    let mut term = emulator(20, 2, 10);
    term.feed(b"history\r\nshell\r\nprompt");
    let before = lines(&term);
    term.feed(b"\x1b[?1049h\x1b[2J\x1b[Hfull screen");
    assert_eq!(term.line_count(), 2);
    assert_eq!(term.line(0).text(), "full screen");
    term.feed(b"\x1b[?1049l");
    assert_eq!(lines(&term), before);
}

#[test]
fn shrinking_then_growing_reflows_primary_content() {
    let mut term = emulator(12, 3, 10);
    term.feed(b"abcdefghijkl");
    term.resize(TerminalSize::new(6, 3));
    assert_eq!(&lines(&term)[..2], ["abcdef", "ghijkl"]);
    term.resize(TerminalSize::new(20, 3));
    assert_eq!(term.line(0).text(), "abcdefghijkl");
}

#[test]
fn modes_title_bell_and_query_replies_are_forwarded_once() {
    let mut term = emulator(20, 3, 0);
    term.feed(b"\x1b]0;build\x07\x1b[?1h\x1b[?2004h\x1b[?25lab\x1b[6n\x07");
    assert!(term.modes().application_cursor && term.modes().bracketed_paste);
    assert!(term.cursor().is_none());
    assert_eq!(
        term.take_events(),
        [
            TerminalEmulatorEvent::Title("build".into()),
            TerminalEmulatorEvent::Reply(b"\x1b[1;3R".to_vec()),
            TerminalEmulatorEvent::Bell,
        ]
    );
    assert!(term.take_events().is_empty());
    term.feed(b"\x1b[?1l\x1b[?2004l\x1b[?25h");
    assert!(!term.modes().application_cursor && !term.modes().bracketed_paste);
    assert_eq!(term.cursor().unwrap().col, 2);
}

#[test]
fn progress_and_program_status_map_to_backend_events_not_preview_events() {
    let mut term = emulator(20, 3, 0);
    term.feed(b"\x1b]9;4;1;42\x07\x1b]7501;state=working:app=cargo:progress=40\x07");
    let events = term.backend_events();
    assert!(matches!(
        events.as_slice(),
        [
            BackendEvent::Progress(ProgressReport {
                state: ProgressState::Set,
                percent: Some(42),
            }),
            BackendEvent::ProgramStatus(ProgramStatusReport {
                state: ProgramStatusState::Working,
                percent: Some(40),
                app,
                ..
            }),
        ] if app == "cargo"
    ));
    assert!(term.take_events().is_empty());
}

#[test]
fn pwd_prompt_and_mouse_shape_are_mapped_to_backend_events() {
    let mut term = emulator(40, 6, 0);
    term.feed(b"\x1b]7;file://localhost/tmp\x07\x1b]133;A\x07\x1b]22;pointer\x07");
    let events = term.backend_events();
    assert!(events.iter().any(|event| matches!(
        event,
        BackendEvent::WorkingDirectoryChanged(value) if value == "file://localhost/tmp"
    )));
    assert!(events.iter().any(|event| matches!(
        event,
        BackendEvent::SemanticPrompt(report)
            if report.kind == SemanticPromptKind::PromptStart && report.cursor_at_prompt
    )));
    assert!(
        events
            .iter()
            .any(|event| matches!(event, BackendEvent::MouseShape(MouseShape::Pointer)))
    );
    term.feed(b"\x1b]22;text\x07");
    assert!(
        term.backend_events()
            .iter()
            .any(|event| matches!(event, BackendEvent::MouseShape(MouseShape::Text)))
    );
}

#[test]
fn palette_changes_and_resets_are_reflected_in_existing_cells() {
    let mut term = emulator(10, 2, 0);
    term.feed(b"\x1b[31mA");
    assert_eq!(
        term.line(0).runs[0].style.fg,
        Some(TerminalColor::Indexed(1))
    );
    term.feed(b"\x1b]4;1;rgb:12/34/56\x07");
    assert_eq!(
        term.line(0).runs[0].style.fg,
        Some(TerminalColor::Rgb(0x12, 0x34, 0x56))
    );
    term.feed(b"\x1b]104;1\x07");
    assert_eq!(
        term.line(0).runs[0].style.fg,
        Some(TerminalColor::Indexed(1))
    );
}

#[test]
fn independent_emulators_and_reset_do_not_leak_output() {
    let mut first = emulator(20, 3, 10);
    let mut second = emulator(20, 3, 10);
    first.feed(b"first\r\noutput");
    second.feed(b"second");
    first.feed(b"\x1bc");
    assert_eq!(lines(&first), ["", "", ""]);
    assert_eq!(second.line(0).text(), "second");
    first.resize(TerminalSize::new(1, 1));
    first.feed(b"ab");
    assert!(first.line_count() >= 1);
}
