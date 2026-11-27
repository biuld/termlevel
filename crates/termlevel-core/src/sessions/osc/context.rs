use super::{Effect, MAX_CONTEXT_DEPTH, Scanner, SessionContext, split_kv, split_semi};

pub(super) fn parse_context(rest: &[u8], scanner: &mut Scanner, effects: &mut Vec<Effect>) {
    let (head, metadata) = split_semi(rest);
    let Some((action, raw_id)) = split_kv(head) else {
        return;
    };
    let id = std::str::from_utf8(raw_id).ok().unwrap_or("");
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|byte| (0x20..=0x7e).contains(&byte)) {
        return;
    }
    let mut context = SessionContext {
        id: id.to_owned(),
        ..Default::default()
    };
    for field in metadata.split(|byte| *byte == b';') {
        let Some((key, raw_value)) = split_kv(field) else {
            continue;
        };
        let Some(value) = unescape(raw_value) else {
            continue;
        };
        let opt = (!value.is_empty()).then_some(value);
        match key {
            b"type" => context.kind = opt.unwrap_or_default(),
            b"user" => context.user = opt,
            b"hostname" => context.hostname = opt,
            b"cwd" => context.cwd = opt,
            b"comm" => context.comm = opt,
            b"cmdline" => context.cmdline = opt,
            b"sessionid" => context.session = opt,
            b"container" => context.container = opt,
            b"vm" => context.vm = opt,
            b"pid" => context.pid = opt.and_then(|v| v.parse().ok()),
            b"exit" => context.exit = opt,
            b"status" => context.status = opt.and_then(|v| v.parse().ok()),
            b"signal" => context.signal = opt,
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
            } else if scanner.contexts.len() < MAX_CONTEXT_DEPTH {
                scanner.contexts.push(context);
            } else {
                return;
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
    if text.chars().any(char::is_control) {
        return None;
    }
    Some(text.chars().take(256).collect())
}
