//! Vendor OSC parsers: OSC 1 icon name, ConEmu OSC 9, Kitty OSC 72 DnD, iTerm2 OSC 1337.

use super::{Effect, decode_base64, split_kv, split_semi, valid_id};

pub(super) fn parse_icon_name(bytes: &[u8], effects: &mut Vec<Effect>) {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return;
    };
    if text.chars().any(char::is_control) {
        return;
    }
    let text: String = text.chars().take(160).collect();
    let trimmed = text.trim();
    if !trimmed.is_empty() {
        effects.push(Effect::IconName(trimmed.to_owned()));
    }
}

/// ConEmu OSC 9 subcommands. Safe display-only keys are mapped; sleep,
/// wait-input, GUI macro, process execution, environment output and xterm
/// emulation are recognized but deliberately have no effect.
pub(super) fn parse_conemu(rest: &[u8], effects: &mut Vec<Effect>) {
    let (selector, payload) = split_semi(rest);
    let Some(text) = clean_text(payload, 4096) else {
        return;
    };
    match selector {
        b"2" => effects.push(Effect::Notification {
            external_id: None,
            title: "Terminal message".into(),
            body: text,
            level: "info",
        }),
        b"3" => effects.push(Effect::Title(text.chars().take(160).collect())),
        b"11" => effects.push(Effect::Comment(text.chars().take(256).collect())),
        _ => {}
    }
}

/// Kitty OSC 72 drag-and-drop requests. Local drops are accepted, queried and
/// served for `text/uri-list`; drag-out, remote and image paths are not mapped.
pub(super) fn parse_dnd(rest: &[u8], terminator: u8, effects: &mut Vec<Effect>) {
    let (metadata, payload) = split_semi(rest);
    let mut kind = None;
    let mut id = None;
    let mut x = None;
    let mut operation = None;
    for field in metadata.split(|byte| *byte == b':') {
        let Some((key, value)) = split_kv(field) else {
            continue;
        };
        match key {
            b"t" => kind = std::str::from_utf8(value).ok(),
            b"i" => {
                id = std::str::from_utf8(value)
                    .ok()
                    .filter(|id| valid_id(id))
                    .map(str::to_owned);
            }
            b"x" => {
                x = std::str::from_utf8(value)
                    .ok()
                    .and_then(|value| value.parse().ok());
            }
            b"o" => operation = Some(value),
            _ => {}
        }
    }
    match kind {
        Some("a") => {
            let mimes: Vec<String> = std::str::from_utf8(payload)
                .unwrap_or("")
                .split_whitespace()
                .take(16)
                .filter(|mime| {
                    mime.len() <= 128 && mime.bytes().all(|b| (0x21..=0x7e).contains(&b))
                })
                .map(str::to_owned)
                .collect();
            effects.push(Effect::DndAccept(mimes));
        }
        Some("A") => effects.push(Effect::DndDisable),
        Some("q") => effects.push(Effect::DndQuery { id, terminator }),
        Some("r") => {
            if operation.is_some() {
                effects.push(Effect::DndComplete);
            } else if let Some(index) = x.filter(|index| *index > 0) {
                effects.push(Effect::DndRequest { index, terminator });
            }
        }
        _ => {}
    }
}

/// iTerm2 OSC 1337 keys. Only SetUserVar is display-safe; SetMark has no
/// navigation surface and StealFocus, SetProfile and OpenURL are refused.
pub(super) fn parse_iterm2(rest: &[u8], effects: &mut Vec<Effect>) {
    let Some(rest) = rest.strip_prefix(b"SetUserVar") else {
        return;
    };
    let payload = rest
        .strip_prefix(b"=")
        .or_else(|| rest.strip_prefix(b";"))
        .unwrap_or(rest);
    let Some((raw_name, raw_value)) = split_kv(payload) else {
        return;
    };
    let Ok(name) = std::str::from_utf8(raw_name) else {
        return;
    };
    if name.is_empty()
        || name.len() > 64
        || !name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-'))
    {
        return;
    }
    let Some(decoded) = decode_base64(raw_value) else {
        return;
    };
    let Ok(value) = String::from_utf8(decoded) else {
        return;
    };
    if value.chars().any(char::is_control) {
        return;
    }
    effects.push(Effect::UserVar {
        name: name.into(),
        value: value.chars().take(1024).collect(),
    });
}

fn clean_text(bytes: &[u8], limit: usize) -> Option<String> {
    let text = std::str::from_utf8(bytes).ok()?;
    if text.chars().any(|ch| ch.is_control() && ch != '\t') {
        return None;
    }
    Some(text.chars().take(limit).collect())
}
