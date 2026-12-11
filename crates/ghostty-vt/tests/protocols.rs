use termlevel_ghostty_vt::{raw as ffi, *};

#[test]
fn incremental_search_preserves_native_wrapped_matches_and_screen_results() -> Result<()> {
    let mut t = Terminal::new(6, 3)?;
    t.set_scrollback(2000)?;
    for _ in 0..1000 {
        t.write(b"abcdefghi\r\n")?;
    }
    let expected = t.find_all("defghi")?;
    let mut found = None;
    for _ in 0..10000 {
        if let Some(matches) = t.search_step("defghi")? {
            found = Some(matches);
            break;
        }
    }
    assert_eq!(found.unwrap(), expected);
    t.write(b"\x1b[?1049hXYZ")?;
    assert!(t.alternate_screen()?);
    for _ in 0..1000 {
        if let Some(matches) = t.search_step("defghi")? {
            assert!(matches.is_empty());
            return Ok(());
        }
    }
    panic!("incremental search did not complete");
}

#[test]
fn desktop_notifications_are_owned_and_parse_across_chunks() -> Result<()> {
    let mut terminal = Terminal::new(20, 4)?;
    terminal.write(b"\x1b]777;notify;Build done;")?;
    terminal.write("测试通过\x1b\\".as_bytes())?;
    terminal.write(b"\x1b]9;Simple notice\x07")?;
    let events = terminal.take_events();
    drop(terminal);
    assert!(
        events.contains(&Event::Notification {
            title: "Build done".into(),
            body: "测试通过".into()
        }),
        "{events:?}"
    );
    assert!(
        events.iter().any(
            |event| matches!(event, Event::Notification { body, .. } if body == "Simple notice")
        ),
        "{events:?}"
    );
    Ok(())
}

#[test]
fn progress_reports_are_coalesced_and_never_become_notifications() -> Result<()> {
    let mut terminal = Terminal::new(20, 4)?;
    terminal.write(b"\x1b]9;4;1;10\x07")?;
    terminal.write(b"\x1b]9;4;1;20\x07\x1b]9;4;1;42\x1b\\")?;
    let events = terminal.take_events();
    assert_eq!(
        events,
        vec![Event::Progress(ProgressReport {
            state: ProgressState::Set,
            percent: Some(42),
        })]
    );
    assert!(
        events
            .iter()
            .all(|event| !matches!(event, Event::Notification { .. }))
    );
    Ok(())
}

#[test]
fn every_progress_state_and_missing_percentage_is_owned() -> Result<()> {
    let mut terminal = Terminal::new(20, 4)?;
    for (sequence, expected) in [
        (
            b"\x1b]9;4;0\x07".as_slice(),
            ProgressReport {
                state: ProgressState::Remove,
                percent: None,
            },
        ),
        (
            b"\x1b]9;4;2\x07",
            ProgressReport {
                state: ProgressState::Error,
                percent: None,
            },
        ),
        (
            b"\x1b]9;4;3\x07",
            ProgressReport {
                state: ProgressState::Indeterminate,
                percent: None,
            },
        ),
        (
            b"\x1b]9;4;4;17\x07",
            ProgressReport {
                state: ProgressState::Pause,
                percent: Some(17),
            },
        ),
    ] {
        terminal.write(sequence)?;
        assert_eq!(
            terminal.take_events(),
            vec![Event::Progress(expected)],
            "{sequence:?}"
        );
    }
    Ok(())
}

#[test]
fn program_status_reports_are_owned_and_decoded() -> Result<()> {
    let mut terminal = Terminal::new(20, 4)?;
    terminal.write(b"\x1b]7501;state=blocked:kind=permission:app=terraform:msg=QXBwbHk/")?;
    terminal.write(b"\x1b\\")?;
    assert_eq!(
        terminal.take_events(),
        vec![Event::ProgramStatus(ProgramStatusReport {
            state: ProgramStatusState::Blocked,
            kind: ProgramStatusKind::Permission,
            percent: None,
            id: String::new(),
            app: "terraform".into(),
            title: String::new(),
            message: "Apply?".into(),
        })]
    );
    Ok(())
}

#[test]
fn program_status_clear_and_support_query_are_forwarded() -> Result<()> {
    let mut terminal = Terminal::new(20, 4)?;
    terminal.write(b"\x1b]7501;state=working:id=build/test:app=cargo:progress=40\x07")?;
    terminal.write(b"\x1b]7501;state=clear:id=build\x07")?;
    let events = terminal.take_events();
    assert!(
        events.contains(&Event::ProgramStatus(ProgramStatusReport {
            state: ProgramStatusState::Working,
            kind: ProgramStatusKind::None,
            percent: Some(40),
            id: "build/test".into(),
            app: "cargo".into(),
            title: String::new(),
            message: String::new(),
        })),
        "{events:?}"
    );
    assert!(
        events.contains(&Event::ProgramStatus(ProgramStatusReport {
            state: ProgramStatusState::Clear,
            kind: ProgramStatusKind::None,
            percent: None,
            id: "build".into(),
            app: String::new(),
            title: String::new(),
            message: String::new(),
        })),
        "{events:?}"
    );
    terminal.write(b"\x1b]7501;?\x1b\\")?;
    let reply = terminal
        .take_events()
        .into_iter()
        .find_map(|event| match event {
            Event::WritePty(bytes) => Some(bytes),
            _ => None,
        })
        .expect("program status query reply");
    assert!(
        reply.starts_with(b"\x1b]7501;?") && reply.windows(7).any(|part| part == b"working"),
        "{reply:?}"
    );
    Ok(())
}

#[test]
fn reset_clears_progress_and_program_status_before_reset() -> Result<()> {
    let mut terminal = Terminal::new(20, 4)?;
    terminal.write(b"\x1b]9;4;1;33\x07")?;
    terminal.write(b"\x1b]7501;state=working:id=build\x07")?;
    terminal.take_events();
    terminal.write(b"\x1bc")?;
    let events = terminal.take_events();
    let progress = events.iter().position(|event| {
        matches!(
            event,
            Event::Progress(ProgressReport {
                state: ProgressState::Remove,
                ..
            })
        )
    });
    let clear = events.iter().position(|event| {
        matches!(
            event,
            Event::ProgramStatus(ProgramStatusReport {
                state: ProgramStatusState::Clear,
                id,
                ..
            }) if id.is_empty()
        )
    });
    let reset = events.iter().position(|event| *event == Event::Reset);
    assert!(progress.is_some(), "{events:?}");
    assert!(clear.is_some(), "{events:?}");
    assert!(reset.is_some(), "{events:?}");
    assert!(progress < reset && clear < reset, "{events:?}");
    Ok(())
}

#[test]
fn osc22_mouse_shape_is_read_from_terminal_data() -> Result<()> {
    let mut terminal = Terminal::new(20, 4)?;
    assert_eq!(terminal.mouse_shape()?, MouseShape::Text);
    terminal.write(b"\x1b]22;pointer\x07")?;
    assert_eq!(terminal.mouse_shape()?, MouseShape::Pointer);
    terminal.write(b"\x1b]22;not-allowed\x07")?;
    assert_eq!(terminal.mouse_shape()?, MouseShape::NotAllowed);
    terminal.write(b"\x1b]22;\x07")?;
    assert_eq!(terminal.mouse_shape()?, MouseShape::Text);
    terminal.write(b"\x1b]22;unknown-shape\x07")?;
    assert_eq!(terminal.mouse_shape()?, MouseShape::Text);
    terminal.write(b"\x1bc")?;
    assert_eq!(terminal.mouse_shape()?, MouseShape::Text);
    Ok(())
}

#[test]
fn osc133_semantic_prompt_events_are_owned() -> Result<()> {
    let mut terminal = Terminal::new(40, 8)?;
    terminal.write(b"\x1b]133;A\x07")?;
    assert!(matches!(
        terminal.take_events().as_slice(),
        [Event::SemanticPrompt(SemanticPromptReport {
            kind: SemanticPromptKind::PromptStart,
            prompt_kind: SemanticPromptPromptKind::Primary,
            cursor_at_prompt: true,
            ..
        })]
    ));
    terminal.write(b"\x1b]133;B\x07")?;
    assert!(matches!(
        terminal.take_events().as_slice(),
        [Event::SemanticPrompt(SemanticPromptReport {
            kind: SemanticPromptKind::InputStart,
            cursor_at_prompt: true,
            ..
        })]
    ));
    terminal.write(b"\x1b]133;C\x07")?;
    assert!(matches!(
        terminal.take_events().as_slice(),
        [Event::SemanticPrompt(SemanticPromptReport {
            kind: SemanticPromptKind::OutputStart,
            cursor_at_prompt: false,
            ..
        })]
    ));
    terminal.write(b"\x1b]133;D;0\x07")?;
    assert!(matches!(
        terminal.take_events().as_slice(),
        [Event::SemanticPrompt(SemanticPromptReport {
            kind: SemanticPromptKind::CommandEnd,
            has_exit_code: true,
            exit_code: 0,
            cursor_at_prompt: false,
            ..
        })]
    ));
    Ok(())
}

#[test]
fn osc5522_writes_text_lists_mimes_and_reads_only_requested_data() -> Result<()> {
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    use std::sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    };
    #[derive(Default)]
    struct Host {
        text: Mutex<String>,
        reads: AtomicUsize,
    }
    impl Clipboard for Host {
        fn read(&self) -> Result<String> {
            self.reads.fetch_add(1, Ordering::AcqRel);
            Ok(self.text.lock().unwrap().clone())
        }
        fn write(&self, text: &str) -> Result<()> {
            *self.text.lock().unwrap() = text.to_owned();
            Ok(())
        }
    }
    fn replies(terminal: &mut Terminal) -> String {
        terminal
            .take_events()
            .into_iter()
            .filter_map(|event| match event {
                Event::WritePty(bytes) => Some(String::from_utf8_lossy(&bytes).into_owned()),
                _ => None,
            })
            .collect()
    }
    let host = Arc::new(Host::default());
    *host.text.lock().unwrap() = "existing".into();
    let mut terminal = Terminal::new(20, 3)?;
    terminal.set_clipboard(host.clone())?;

    let mime = STANDARD.encode("text/plain");
    let data = STANDARD.encode("copied text");
    terminal.write(b"\x1b]5522;type=write\x1b\\")?;
    terminal.write(format!("\x1b]5522;type=wdata:mime={mime};{data}\x1b\\").as_bytes())?;
    terminal.write(b"\x1b]5522;type=wdata\x1b\\")?;
    assert_eq!(*host.text.lock().unwrap(), "copied text");
    assert!(replies(&mut terminal).contains("status=DONE"));

    // A listing request is answered from the advertised MIME types and must
    // not read clipboard data or consume a grant.
    let before = host.reads.load(Ordering::Acquire);
    terminal.write(format!("\x1b]5522;type=read;{}\x1b\\", STANDARD.encode(".")).as_bytes())?;
    let reply = replies(&mut terminal);
    assert_eq!(host.reads.load(Ordering::Acquire), before);
    assert!(reply.contains("status=OK"), "{reply}");
    assert!(reply.contains(&STANDARD.encode("text/plain\n")), "{reply}");

    terminal.write(
        format!(
            "\x1b]5522;type=read;{}\x1b\\",
            STANDARD.encode("text/plain")
        )
        .as_bytes(),
    )?;
    let reply = replies(&mut terminal);
    assert_eq!(host.reads.load(Ordering::Acquire), before + 1);
    assert!(reply.contains("status=OK"));
    assert!(reply.contains(&STANDARD.encode("copied text")), "{reply}");
    Ok(())
}

#[test]
fn clipboard_paste_becomes_a_kitty_event_and_text_paste_never_does() -> Result<()> {
    use std::sync::Arc;
    struct Host;
    impl Clipboard for Host {
        fn read(&self) -> Result<String> {
            Ok("x".into())
        }
        fn write(&self, _: &str) -> Result<()> {
            Ok(())
        }
    }
    let mut terminal = Terminal::new(20, 3)?;
    terminal.set_clipboard(Arc::new(Host))?;
    assert_eq!(
        terminal.paste("ab", PasteSource::Clipboard, false)?.bytes,
        b"ab"
    );
    let unsafe_result = terminal.paste("a\nb", PasteSource::Clipboard, false);
    assert!(matches!(unsafe_result, Err(Error(code)) if code == ffi::GHOSTTY_REJECTED));
    terminal.write(b"\x1b[?2004h")?;
    assert_eq!(
        terminal.paste("a\nb", PasteSource::Clipboard, false)?.bytes,
        b"\x1b[200~a\nb\x1b[201~"
    );
    terminal.write(b"\x1b[?5522h")?;
    let event = terminal.paste("hello", PasteSource::Clipboard, false)?;
    assert!(event.pasted);
    assert!(event.bytes.starts_with(b"\x1b]5522;"));
    assert!(
        !terminal
            .paste("hello", PasteSource::Text, false)?
            .bytes
            .starts_with(b"\x1b]5522;")
    );
    Ok(())
}

#[test]
fn osc21_color_operations_reach_the_rendered_frame() -> Result<()> {
    let mut terminal = Terminal::new(8, 2)?;
    terminal.set_default_colors(
        Color {
            r: 255,
            g: 255,
            b: 255,
        },
        Color { r: 0, g: 0, b: 0 },
    )?;
    let mut renderer = RenderState::new()?;
    let original = renderer.capture(&mut terminal)?.background;
    terminal.write(b"\x1b]21;background=#ff0000\x07")?;
    let changed = renderer.capture(&mut terminal)?.background;
    assert_eq!(changed, Color { r: 255, g: 0, b: 0 });
    terminal.write(b"\x1b]21;background\x07")?;
    assert_eq!(renderer.capture(&mut terminal)?.background, original);
    terminal.write(b"\x1b]21;background=?\x07")?;
    assert!(
        terminal
            .take_events()
            .iter()
            .any(|event| matches!(event, Event::WritePty(bytes) if !bytes.is_empty()))
    );
    Ok(())
}

#[test]
fn osc66_text_sizing_is_discarded_by_the_pinned_terminal() -> Result<()> {
    let mut terminal = Terminal::new(20, 3)?;
    terminal.write(b"\x1b]66;s=2;Scaled text\x07")?;
    assert!(!terminal.text()?.contains("Scaled text"));
    Ok(())
}

#[test]
fn xtshiftescape_controls_mouse_shift_capture_state() -> Result<()> {
    let mut terminal = Terminal::new(80, 24)?;
    assert_eq!(terminal.mouse_shift_capture()?, None);

    terminal.write(b"\x1b[>1s")?;
    assert_eq!(terminal.mouse_shift_capture()?, Some(true));

    // Encoding a shifted click under SGR mouse tracking includes the Shift bit (+4).
    terminal.write(b"\x1b[?1000h\x1b[?1006h")?;
    let shifted_click = MouseEvent {
        action: ffi::GHOSTTY_MOUSE_ACTION_PRESS,
        button: Some(ffi::GHOSTTY_MOUSE_BUTTON_LEFT),
        modifiers: ffi::GHOSTTY_MODS_SHIFT as u16,
        x: 16.0,
        y: 16.0,
        any_button_pressed: true,
    };
    assert_eq!(
        terminal.encode_mouse(shifted_click, 8, 16)?,
        b"\x1b[<4;3;2M"
    );

    terminal.write(b"\x1b[>0s")?;
    assert_eq!(terminal.mouse_shift_capture()?, Some(false));

    terminal.write(b"\x1b[>1s")?;
    assert_eq!(terminal.mouse_shift_capture()?, Some(true));

    terminal.reset()?;
    assert_eq!(terminal.mouse_shift_capture()?, None);
    Ok(())
}
