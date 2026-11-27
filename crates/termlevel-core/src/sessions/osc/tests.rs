use super::*;

fn notification(effects: Vec<Effect>) -> (Option<String>, String, String) {
    match effects.into_iter().next() {
        Some(Effect::Notification {
            external_id,
            title,
            body,
            ..
        }) => (external_id, title, body),
        other => panic!("expected notification, got {other:?}"),
    }
}

#[test]
fn title_and_body_chunks_survive_split_escapes_and_bel_or_st() {
    let mut scanner = Scanner::default();
    let mut effects = scanner.observe(b"\x1b]99;i=7:d=0;Hel");
    assert!(effects.is_empty());
    effects = scanner.observe(b"lo\x07\x1b]99;i=7:p=body;Wor");
    assert!(effects.is_empty());
    effects = scanner.observe(b"ld\x1b\\");
    assert_eq!(
        notification(effects),
        (Some("7".into()), "Hello".into(), "World".into())
    );
}

#[test]
fn base64_close_query_and_invalid_identifiers_are_bounded() {
    let mut scanner = Scanner::default();
    let payload = base64::engine::general_purpose::STANDARD.encode("Bye");
    let effects = scanner.observe(format!("\x1b]99;i=a-1:p=body:e=1;{payload}\x07").as_bytes());
    assert_eq!(
        notification(effects),
        (Some("a-1".into()), "".into(), "Bye".into())
    );
    let effects = scanner.observe(b"\x1b]99;i=a-1:p=close;\x07");
    assert_eq!(
        effects,
        vec![Effect::Close {
            external_id: "a-1".into()
        }]
    );
    let effects = scanner.observe(b"\x1b]99;i=q:p=?;\x07");
    assert!(
        matches!(effects.as_slice(), [Effect::Reply(reply)] if reply == b"\x1b]99;i=q:p=?\x07")
    );
    assert!(scanner.observe(b"\x1b]99;i=bad id;text\x07").is_empty());
}

#[test]
fn icon_name_is_bounded_and_control_free() {
    let mut scanner = Scanner::default();
    let effects = scanner.observe(b"\x1b]1;vi\x1b\\");
    assert_eq!(effects, vec![Effect::IconName("vi".into())]);
    assert!(scanner.observe(b"\x1b]1;bad\x01name\x07").is_empty());
}

#[test]
fn dnd_accept_query_request_and_completion_are_classified() {
    let mut scanner = Scanner::default();
    assert_eq!(
        scanner.observe(b"\x1b]72;t=a;text/uri-list text/plain\x07"),
        vec![Effect::DndAccept(vec![
            "text/uri-list".into(),
            "text/plain".into()
        ])]
    );
    assert_eq!(
        scanner.observe(b"\x1b]72;t=q:i=q1;\x07"),
        vec![Effect::DndQuery {
            id: Some("q1".into()),
            terminator: 0x07
        }]
    );
    assert_eq!(
        scanner.observe(b"\x1b]72;t=r:x=1\x07"),
        vec![Effect::DndRequest {
            index: 1,
            terminator: 0x07
        }]
    );
    assert_eq!(
        scanner.observe(b"\x1b]72;t=r:o=1\x07"),
        vec![Effect::DndComplete]
    );
    assert_eq!(
        scanner.observe(b"\x1b]72;t=A\x07"),
        vec![Effect::DndDisable]
    );
}

#[test]
fn iterm2_user_vars_decode_and_other_keys_are_refused() {
    let mut scanner = Scanner::default();
    let value = base64::engine::general_purpose::STANDARD.encode("busy");
    let effects = scanner.observe(format!("\x1b]1337;SetUserVar=agent={value}\x07").as_bytes());
    assert_eq!(
        effects,
        vec![Effect::UserVar {
            name: "agent".into(),
            value: "busy".into()
        }]
    );
    assert!(
        scanner
            .observe(b"\x1b]1337;SetMark\x07\x1b]1337;StealFocus\x07\x1b]1337;OpenURL;https://example.com\x07")
            .is_empty()
    );
}

#[test]
fn conemu_safe_keys_map_and_dangerous_keys_do_nothing() {
    let mut scanner = Scanner::default();
    let effects = scanner.observe(b"\x1b]9;3;Build\x07\x1b]9;2;Tests passed\x07");
    assert_eq!(
        effects,
        vec![
            Effect::Title("Build".into()),
            Effect::Notification {
                external_id: None,
                title: "Terminal message".into(),
                body: "Tests passed".into(),
                level: "info",
            },
        ]
    );
    let effects = scanner.observe(b"\x1b]9;11;release check\x07");
    assert_eq!(effects, vec![Effect::Comment("release check".into())]);
    assert!(
        scanner
            .observe(b"\x1b]9;6;Macro\x07\x1b]9;7;rm -rf /\x07")
            .is_empty()
    );
    assert!(scanner.observe(b"\x1b]9;1;500\x07\x1b]9;5\x07").is_empty());
}

#[test]
fn hierarchical_context_starts_nests_and_ends() {
    let mut scanner = Scanner::default();
    let effects =
        scanner.observe(b"\x1b]3008;start=a;type=container;hostname=zeta;user=me;cwd=\\x5csrv\x07");
    let Some(Effect::Context(Some(context))) = effects.first() else {
        panic!("expected context, got {effects:?}");
    };
    assert_eq!(context.kind, "container");
    assert_eq!(context.hostname.as_deref(), Some("zeta"));
    assert_eq!(context.cwd.as_deref(), Some("\\srv"));
    let effects = scanner.observe(b"\x1b]3008;start=b;type=shell;comm=zsh\x07");
    let Some(Effect::Context(Some(context))) = effects.first() else {
        panic!("expected nested context");
    };
    assert_eq!(context.id, "b");
    let effects = scanner.observe(b"\x1b]3008;end=b;exit=success;status=0\x07");
    let Some(Effect::Context(Some(context))) = effects.first() else {
        panic!("expected outer context");
    };
    assert_eq!(context.id, "a");
    let effects = scanner.observe(b"\x1b]3008;end=a\x07");
    assert_eq!(effects, vec![Effect::Context(None)]);
}

#[test]
fn oversized_sequences_are_dropped_without_losing_later_ones() {
    let mut scanner = Scanner::default();
    let mut large = b"\x1b]99;".to_vec();
    large.extend(std::iter::repeat_n(b'x', RAW_LIMIT + 10));
    large.push(0x07);
    assert!(scanner.observe(&large).is_empty());
    let effects = scanner.observe(b"\x1b]99;;ok\x07");
    assert_eq!(notification(effects), (None, "ok".into(), "".into()));
}
