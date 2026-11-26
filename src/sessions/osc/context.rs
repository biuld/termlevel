use super::{Effect, Scanner, SessionContext};

pub(super) fn parse_context(rest: &[u8], scanner: &mut Scanner, effects: &mut Vec<Effect>) {
    let (head, metadata) = match rest.iter().position(|byte| *byte == b';') {
        Some(end) => (&rest[..end], &rest[end + 1..]),
        None => (rest, &[][..]),
    };
    let Some(eq) = head.iter().position(|byte| *byte == b'=') else {
        return;
    };
    let action = &head[..eq];
    let id = std::str::from_utf8(&head[eq + 1..]).ok().unwrap_or("");
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|byte| (0x20..=0x7e).contains(&byte)) {
        return;
    }
    let mut context = SessionContext {
        id: id.to_owned(),
        ..Default::default()
    };
    for field in metadata.split(|byte| *byte == b';') {
        let Some(eq) = field.iter().position(|byte| *byte == b'=') else {
            continue;
        };
        let key = &field[..eq];
        let Some(value) = unescape(&field[eq + 1..]) else {
            continue;
        };
        let field_value = || (!value.is_empty()).then(|| value.clone());
        match key {
            b"type" => context.kind = field_value().unwrap_or_default(),
            b"user" => context.user = field_value(),
            b"hostname" => context.hostname = field_value(),
            b"cwd" => context.cwd = field_value(),
            b"comm" => context.comm = field_value(),
            b"cmdline" => context.cmdline = field_value(),
            b"sessionid" => context.session = field_value(),
            b"container" => context.container = field_value(),
            b"vm" => context.vm = field_value(),
            b"pid" => context.pid = field_value().and_then(|value| value.parse().ok()),
            b"exit" => context.exit = field_value(),
            b"status" => context.status = field_value().and_then(|value| value.parse().ok()),
            b"signal" => context.signal = field_value(),
            _ => {}
        }
    }
    match action {
        b"start" => {
            if let Some(index) = scanner
                .contexts
                .iter()
                .position(|item| item.id == context.id)
            {
                scanner.contexts.truncate(index + 1);
                scanner.contexts[index] = context;
            } else {
                scanner.contexts.push(context);
            }
            effects.push(Effect::Context(
                scanner.contexts.last().cloned().map(Box::new),
            ));
        }
        b"end" => {
            if let Some(index) = scanner.contexts.iter().position(|item| item.id == id) {
                scanner.contexts.truncate(index);
                effects.push(Effect::Context(
                    scanner.contexts.last().cloned().map(Box::new),
                ));
            }
        }
        _ => {}
    }
}

fn unescape(bytes: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(bytes).ok()?;
    let text = text.replace("\\x3b", ";").replace("\\x5c", "\\");
    if text.chars().any(|ch| ch.is_control()) {
        return None;
    }
    Some(text.chars().take(256).collect())
}
