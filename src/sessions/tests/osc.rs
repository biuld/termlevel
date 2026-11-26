use super::{super::*, finished, output, shell, wait_for};

#[test]
fn pwd_uris_and_bare_paths_are_decoded_and_validated() {
    assert_eq!(
        decode_pwd("file://localhost/tmp/a%20b"),
        Some("/tmp/a b".into())
    );
    assert_eq!(decode_pwd("file:///tmp/x"), Some("/tmp/x".into()));
    assert_eq!(decode_pwd("/tmp/x"), Some("/tmp/x".into()));
    assert_eq!(decode_pwd("file://server/tmp"), None);
    assert_eq!(decode_pwd("http://example.com/x"), None);
    assert_eq!(decode_pwd("relative/path"), None);
    assert_eq!(decode_pwd(""), None);
    assert_eq!(decode_pwd("/tmp/\n"), None);
}

#[test]
fn real_shell_pwd_prompt_and_mouse_shape_reach_info() {
    let mut manager = SessionManager::default();
    let session = shell(&mut manager);
    session.input(b"printf '\\033]7;file://localhost/tmp\\007'\n");
    wait_for(|| session.info().current_cwd.as_deref() == Some("/tmp"));
    session.input(b"printf '\\033]22;pointer\\007'\n");
    wait_for(|| session.info().mouse_shape == "pointer");
    session.input(b"printf '\\033]7501;state=working:id=build\\007'\n");
    wait_for(|| {
        session
            .info()
            .activity
            .as_ref()
            .is_some_and(|activity| activity.state == "working")
    });
    session.input(b"printf '\\033]133;A\\007'\n");
    wait_for(|| session.info().at_prompt);
    assert!(session.info().activity.is_none());
    session.input(b"printf '\\033]133;C\\007'\n");
    wait_for(|| !session.info().at_prompt);
    session.input(b"printf '\\033]7;\\007'\n");
    wait_for(|| session.info().current_cwd.is_none());
    session.input(b"exit 7\n");
    wait_for(|| session.info().exit_code == Some(7));
    let info = session.info();
    assert!(info.current_cwd.is_none());
    assert!(!info.at_prompt);
    assert_eq!(info.mouse_shape, "text");
    manager.shutdown();
    wait_for(|| finished(&session));
}

#[test]
fn osc72_local_drop_is_served_to_the_program() {
    use base64::Engine;
    let mut manager = SessionManager::default();
    let mut command = CommandBuilder::new("/usr/bin/python3");
    command.arg(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/probes/dnd_probe.py"
    ));
    let info = manager.open("/tmp".into(), command);
    let session = manager.get(&info.id).unwrap();
    wait_for(|| output(&session).contains("DND_READY"));
    let uris = ["file:///tmp/one".to_string(), "file:///tmp/two".to_string()];
    assert!(session.drag_drop(&uris));
    wait_for(|| output(&session).contains("DND_DONE"));
    let text = output(&session);
    let mut hex = String::new();
    let mut collecting = false;
    for line in text.lines().map(str::trim) {
        if let Some(rest) = line.strip_prefix("DND_DATA_HEX=") {
            collecting = true;
            hex.push_str(rest);
        } else if collecting && line == "DND_DONE" {
            break;
        } else if collecting {
            hex.push_str(line);
        }
    }
    let bytes: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap())
        .collect();
    let event = String::from_utf8_lossy(&bytes);
    assert!(event.contains("t=r:x=1:m=1;"), "{event:?}");
    assert!(event.contains("t=r:x=1:m=0;"), "{event:?}");
    let expected =
        base64::engine::general_purpose::STANDARD.encode("file:///tmp/one\r\nfile:///tmp/two");
    assert!(event.contains(&expected), "{event:?}");
    manager.shutdown();
    wait_for(|| finished(&session));
}

#[test]
fn osc133_command_and_exit_code_reach_session_info() {
    let mut manager = SessionManager::default();
    let session = shell(&mut manager);
    session.input(b"printf '\\033]133;C;cmdline=echo hello\\007'\n");
    wait_for(|| session.info().last_command.as_deref() == Some("echo hello"));
    session.input(b"printf '\\033]133;D;7\\007'\n");
    wait_for(|| session.info().last_exit_code == Some(7));
    manager.shutdown();
    wait_for(|| finished(&session));
}

#[test]
fn iterm2_user_vars_replace_by_name_and_ignore_other_keys() {
    let mut manager = SessionManager::default();
    let session = shell(&mut manager);
    session.input(b"printf '\\033]1337;SetUserVar=agent=YnVzeQ==\\007'\n");
    wait_for(|| {
        let vars = session.info().user_vars;
        vars.len() == 1 && vars[0].name == "agent" && vars[0].value == "busy"
    });
    session.input(b"printf '\\033]1337;SetUserVar=agent=ZG9uZQ==\\007'\n");
    wait_for(|| {
        let vars = session.info().user_vars;
        vars.len() == 1 && vars[0].value == "done"
    });
    session.input(b"printf '\\033]1337;SetMark\\007\\033]1337;StealFocus\\007'\n");
    wait_for(|| session.info().user_vars.len() == 1);
    manager.shutdown();
    wait_for(|| finished(&session));
}

#[test]
fn conemu_title_message_and_comment_reach_the_session() {
    let mut manager = SessionManager::default();
    let session = shell(&mut manager);
    let id = session.info().id.clone();
    session.input(b"printf '\\033]9;3;CONEMU_TITLE\\007'\n");
    wait_for(|| session.info().title == "CONEMU_TITLE");
    session.input(b"printf '\\033]9;2;CONEMU_MESSAGE\\007'\n");
    wait_for(|| {
        crate::notifications::Notifications::list()
            .iter()
            .any(|notice| {
                notice.session_id.as_deref() == Some(&id)
                    && notice.title == "Terminal message"
                    && notice.body == "CONEMU_MESSAGE"
            })
    });
    session.input(b"printf '\\033]9;11;CONEMU_COMMENT\\007'\n");
    wait_for(|| session.info().comment == "CONEMU_COMMENT");
    manager.shutdown();
    wait_for(|| finished(&session));
}

#[test]
fn osc3008_context_stack_reaches_session_info() {
    let mut manager = SessionManager::default();
    let session = shell(&mut manager);
    session.input(b"printf '\\033]3008;start=outer;type=container;hostname=zeta;user=me\\007'\n");
    wait_for(|| {
        let context = session.info().context;
        context.is_some_and(|context| {
            context.id == "outer"
                && context.kind == "container"
                && context.hostname.as_deref() == Some("zeta")
        })
    });
    session.input(b"printf '\\033]3008;start=inner;type=shell;comm=zsh\\007'\n");
    wait_for(|| {
        session
            .info()
            .context
            .is_some_and(|context| context.id == "inner")
    });
    session.input(b"printf '\\033]3008;end=inner\\007'\n");
    wait_for(|| {
        session
            .info()
            .context
            .is_some_and(|context| context.id == "outer")
    });
    session.input(b"printf '\\033]3008;end=outer\\007'\n");
    wait_for(|| session.info().context.is_none());
    manager.shutdown();
    wait_for(|| finished(&session));
}

#[test]
fn osc1_icon_name_is_separate_from_the_title() {
    let mut manager = SessionManager::default();
    let session = shell(&mut manager);
    session.input(b"printf '\\033]1;ICON_OSC1\\007\\033]0;TITLE_OSC1\\007'\n");
    wait_for(|| {
        let info = session.info();
        info.icon_name == "ICON_OSC1" && info.title == "TITLE_OSC1"
    });
    manager.shutdown();
    wait_for(|| finished(&session));
}

#[test]
fn osc99_notification_reaches_history_and_close_removes_it() {
    let mut manager = SessionManager::default();
    let session = shell(&mut manager);
    let id = session.info().id.clone();
    session.input(b"printf '\\033]99;i=osc99-test:d=0;OSC99_TITLE\\007'\n");
    session.input(b"printf '\\033]99;i=osc99-test:p=body;OSC99_BODY\\007'\n");
    wait_for(|| {
        crate::notifications::Notifications::list()
            .iter()
            .any(|notice| {
                notice.session_id.as_deref() == Some(&id)
                    && notice.title == "OSC99_TITLE"
                    && notice.body == "OSC99_BODY"
            })
    });
    session.input(b"printf '\\033]99;i=osc99-test:p=close;\\007'\n");
    wait_for(|| {
        !crate::notifications::Notifications::list()
            .iter()
            .any(|notice| {
                notice.session_id.as_deref() == Some(&id) && notice.title == "OSC99_TITLE"
            })
    });
    manager.shutdown();
    wait_for(|| finished(&session));
}

#[test]
fn kitty_clipboard_paste_event_reaches_the_real_pty() {
    let mut manager = SessionManager::default();
    let mut command = CommandBuilder::new("/usr/bin/python3");
    command.arg(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/probes/clipboard_paste_probe.py"
    ));
    let info = manager.open("/tmp".into(), command);
    let session = manager.get(&info.id).unwrap();
    wait_for(|| output(&session).contains("PASTE_READY"));
    session.paste("hello");
    wait_for(|| output(&session).contains("PASTE_EVENT_END"));
    let text = output(&session);
    let mut hex = String::new();
    let mut collecting = false;
    for line in text.lines().map(str::trim) {
        if line == "PASTE_EVENT_HEX=" {
            collecting = true;
        } else if line == "PASTE_EVENT_END" {
            break;
        } else if collecting {
            hex.push_str(line);
        }
    }
    let bytes: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).unwrap())
        .collect();
    let event = String::from_utf8_lossy(&bytes);
    assert!(bytes.starts_with(b"\x1b]5522;"), "{event:?}");
    assert!(event.contains("type=read:status=OK"), "{event:?}");
    assert!(event.contains("pw="), "{event:?}");
    assert!(event.contains("type=read:status=DONE"), "{event:?}");
    manager.shutdown();
    wait_for(|| finished(&session));
}

#[test]
fn reply_storm_survives_a_client_that_reads_only_after_writing_all_queries() {
    let mut manager = SessionManager::default();
    let mut command = CommandBuilder::new("/usr/bin/python3");
    command.arg(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/probes/input_backpressure_probe.py"
    ));
    let info = manager.open("/tmp".into(), command);
    let session = manager.get(&info.id).unwrap();
    wait_for(|| session.info().exit_code.is_some());
    assert_eq!(session.info().exit_code, Some(0), "{}", output(&session));
    wait_for(|| output(&session).contains("INPUT_REPLIES_OK count=20000"));
    assert_eq!(session.info().error, None);
    assert_eq!(session.info().input_warning, None);
    manager.shutdown();
    wait_for(|| finished(&session));
}

#[test]
fn rejected_paste_is_a_warning_and_a_later_delivered_input_clears_it() {
    let mut manager = SessionManager::default();
    let session = shell(&mut manager);
    session.input(&vec![b'x'; input_queue::INPUT_LIMIT + 1]);
    assert_eq!(session.info().state, "running");
    assert_eq!(session.info().error, None);
    assert!(
        session
            .info()
            .input_warning
            .unwrap()
            .contains("paste exceeds")
    );
    session.input(b"printf 'AFTER_REJECT_%s\\n' OK\n");
    wait_for(|| output(&session).contains("AFTER_REJECT_OK"));
    wait_for(|| session.info().input_warning.is_none());
    assert_eq!(session.info().state, "running");
    manager.shutdown();
    wait_for(|| finished(&session));
}

#[test]
fn notification_source_titles_stay_with_the_terminal_that_sent_them() {
    let mut manager = SessionManager::default();
    let first = shell(&mut manager);
    let first_id = first.info().id.clone();
    first.input(b"printf '\\033]0;TITLE_ALPHA\\007\\033]777;notify;Alpha;From alpha\\007'\n");
    let second = shell(&mut manager);
    let second_id = second.info().id.clone();
    second.input(b"printf '\\033]0;TITLE_BETA\\007\\033]777;notify;Beta;From beta\\007'\n");
    wait_for(|| {
        let notes = crate::notifications::Notifications::list();
        notes.iter().any(|entry| {
            entry.session_id.as_deref() == Some(&first_id) && entry.source_title == "TITLE_ALPHA"
        }) && notes.iter().any(|entry| {
            entry.session_id.as_deref() == Some(&second_id) && entry.source_title == "TITLE_BETA"
        })
    });
    first.input(b"printf '\\033]0;TITLE_LATER\\007'\n");
    wait_for(|| first.info().title == "TITLE_LATER");
    let notes = crate::notifications::Notifications::list();
    assert!(notes.iter().any(|entry| {
        entry.session_id.as_deref() == Some(&first_id)
            && entry.title == "Alpha"
            && entry.source_title == "TITLE_ALPHA"
    }));
    assert!(notes.iter().any(|entry| {
        entry.session_id.as_deref() == Some(&second_id)
            && entry.title == "Beta"
            && entry.source_title == "TITLE_BETA"
    }));
    manager.shutdown();
    wait_for(|| finished(&first) && finished(&second));
}

#[test]
fn notifications_survive_session_close_without_a_mounted_view() {
    let mut manager = SessionManager::default();
    let session = shell(&mut manager);
    let id = session.info().id;
    session.input(b"printf '\\033]777;notify;SESSION_NOTICE;Background done\\007'\n");
    wait_for(|| {
        crate::notifications::Notifications::list()
            .iter()
            .any(|entry| {
                entry.session_id.as_deref() == Some(&id) && entry.title == "SESSION_NOTICE"
            })
    });
    manager.close(&id);
    wait_for(|| finished(&session));
    assert!(
        crate::notifications::Notifications::list()
            .iter()
            .any(
                |entry| entry.session_id.as_deref() == Some(&id) && entry.body == "Background done"
            )
    );
}
