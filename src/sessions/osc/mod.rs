//! Bounded OSC observation for sequences the pinned terminal library discards.
//!
//! libghostty-vt 1.0.2 recognizes OSC 99 but exposes no callback for it. This
//! scanner sees the same PTY bytes without changing what the terminal parses.
//! It is incremental across reads, bounded per sequence and never replies except
//! to an explicit protocol query.
use super::status::SessionContext;
use base64::Engine;
use std::collections::HashMap;

mod context;
use context::parse_context;

/// Longest single OSC sequence kept. Larger ones are discarded whole.
const RAW_LIMIT: usize = 16 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Effect {
    Notification {
        external_id: Option<String>,
        title: String,
        body: String,
        level: &'static str,
    },
    Close {
        external_id: String,
    },
    IconName(String),
    Title(String),
    Comment(String),
    UserVar {
        name: String,
        value: String,
    },
    DndAccept(Vec<String>),
    DndDisable,
    DndQuery {
        id: Option<String>,
        terminator: u8,
    },
    DndRequest {
        index: u32,
        terminator: u8,
    },
    DndComplete,
    Context(Option<Box<SessionContext>>),
    Reply(Vec<u8>),
}

#[derive(Default)]
pub(crate) struct Scanner {
    state: State,
    buffer: Vec<u8>,
    overflow: bool,
    pending: HashMap<String, Partial>,
    anonymous: Option<Partial>,
    contexts: Vec<SessionContext>,
}

#[derive(Default)]
struct Partial {
    title: String,
    body: String,
    urgency: u8,
    done: bool,
}

#[derive(Default, Clone, Copy, PartialEq, Eq)]
enum State {
    #[default]
    Ground,
    Escape,
    Osc,
    OscEscape,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Part {
    Title,
    Body,
    Close,
    Query,
    Ignore,
}

impl Scanner {
    /// Feed raw PTY output. Sequences may split anywhere across calls.
    pub(crate) fn observe(&mut self, bytes: &[u8]) -> Vec<Effect> {
        let mut effects = Vec::new();
        for &byte in bytes {
            match self.state {
                State::Ground => {
                    if byte == 0x1b {
                        self.state = State::Escape;
                    }
                }
                State::Escape => match byte {
                    0x5d => {
                        self.buffer.clear();
                        self.overflow = false;
                        self.state = State::Osc;
                    }
                    0x1b => {}
                    _ => self.state = State::Ground,
                },
                State::Osc => match byte {
                    0x07 => self.finish(0x07, &mut effects),
                    0x1b => self.state = State::OscEscape,
                    0x18 | 0x1a => {
                        self.buffer.clear();
                        self.overflow = false;
                        self.state = State::Ground;
                    }
                    _ => self.push(byte),
                },
                State::OscEscape => match byte {
                    0x5c => self.finish(0x1b, &mut effects),
                    0x5d => {
                        self.buffer.clear();
                        self.overflow = false;
                        self.state = State::Osc;
                    }
                    0x18 | 0x1a => {
                        self.buffer.clear();
                        self.overflow = false;
                        self.state = State::Ground;
                    }
                    _ => {
                        self.buffer.clear();
                        self.overflow = false;
                        self.state = State::Ground;
                    }
                },
            }
        }
        effects
    }

    fn push(&mut self, byte: u8) {
        if self.overflow {
            return;
        }
        if self.buffer.len() >= RAW_LIMIT {
            self.overflow = true;
            self.buffer.clear();
            return;
        }
        self.buffer.push(byte);
    }

    fn finish(&mut self, terminator: u8, effects: &mut Vec<Effect>) {
        self.state = State::Ground;
        let raw = std::mem::take(&mut self.buffer);
        if self.overflow {
            self.overflow = false;
            return;
        }
        let Some(end) = raw.iter().position(|byte| *byte == b';') else {
            return;
        };
        match &raw[..end] {
            b"99" => parse(&raw[end + 1..], terminator, self, effects),
            b"1" => {
                if let Some(name) = clean_icon_name(&raw[end + 1..]) {
                    effects.push(Effect::IconName(name));
                }
            }
            b"3008" => parse_context(&raw[end + 1..], self, effects),
            b"9" => parse_conemu(&raw[end + 1..], effects),
            b"1337" => parse_iterm2(&raw[end + 1..], effects),
            b"72" => parse_dnd(&raw[end + 1..], terminator, effects),
            _ => {}
        }
    }
}

fn parse(rest: &[u8], terminator: u8, scanner: &mut Scanner, effects: &mut Vec<Effect>) {
    let (metadata, payload) = match rest.iter().position(|byte| *byte == b';') {
        Some(end) => (&rest[..end], &rest[end + 1..]),
        None => (rest, &[][..]),
    };
    let meta = metadata_of(metadata);
    if meta.id_invalid {
        return;
    }
    let text = decode(payload, meta.encoded);
    match meta.part {
        Part::Close => {
            if let Some(id) = meta.id {
                scanner.pending.remove(&id);
                effects.push(Effect::Close { external_id: id });
            }
        }
        Part::Query => {
            let id = meta.id.map(|id| format!("i={id}:")).unwrap_or_default();
            let end: &[u8] = if terminator == 0x07 {
                b"\x07"
            } else {
                b"\x1b\\"
            };
            let mut reply = format!("\x1b]99;{id}p=?").into_bytes();
            reply.extend_from_slice(end);
            effects.push(Effect::Reply(reply));
        }
        Part::Title | Part::Body => {
            let Some(text) = text else { return };
            let entry = match &meta.id {
                Some(id) => scanner.pending.entry(id.clone()).or_default(),
                None => scanner.anonymous.get_or_insert_with(Partial::default),
            };
            let part = if meta.part == Part::Title {
                &mut entry.title
            } else {
                &mut entry.body
            };
            if part.len() < RAW_LIMIT {
                part.push_str(&text);
            }
            entry.urgency = meta.urgency;
            entry.done = meta.done;
            if !entry.done {
                return;
            }
            let done = match &meta.id {
                Some(id) => scanner.pending.remove(id),
                None => scanner.anonymous.take(),
            };
            let Some(done) = done else { return };
            if done.title.is_empty() && done.body.is_empty() {
                return;
            }
            effects.push(Effect::Notification {
                external_id: meta.id,
                title: done.title,
                body: done.body,
                level: if done.urgency >= 2 { "warning" } else { "info" },
            });
        }
        Part::Ignore => {}
    }
}

struct Meta {
    id: Option<String>,
    id_invalid: bool,
    part: Part,
    encoded: bool,
    done: bool,
    urgency: u8,
}

fn metadata_of(bytes: &[u8]) -> Meta {
    let mut meta = Meta {
        id: None,
        id_invalid: false,
        part: Part::Title,
        encoded: false,
        done: true,
        urgency: 1,
    };
    for field in bytes.split(|byte| *byte == b':') {
        let Some(eq) = field.iter().position(|byte| *byte == b'=') else {
            continue;
        };
        let value = &field[eq + 1..];
        match &field[..eq] {
            b"i" if meta.id.is_none() => match std::str::from_utf8(value) {
                Ok(id) if valid_id(id) => meta.id = Some(id.to_owned()),
                _ => meta.id_invalid = true,
            },
            b"p" => {
                meta.part = match value {
                    b"title" => Part::Title,
                    b"body" => Part::Body,
                    b"close" => Part::Close,
                    b"?" | b"query" => Part::Query,
                    _ => Part::Ignore,
                };
            }
            b"e" => meta.encoded = value == b"1",
            b"d" => meta.done = value != b"0",
            b"u" => {
                meta.urgency = match value {
                    b"0" => 0,
                    b"2" => 2,
                    _ => 1,
                }
            }
            _ => {}
        }
    }
    meta
}

/// ConEmu OSC 9 subcommands. Safe display-only keys are mapped; sleep,
/// wait-input, GUI macro, process execution, environment output and xterm
/// emulation are recognized but deliberately have no effect.
fn parse_conemu(rest: &[u8], effects: &mut Vec<Effect>) {
    let (selector, payload) = match rest.iter().position(|byte| *byte == b';') {
        Some(end) => (&rest[..end], &rest[end + 1..]),
        None => (rest, &[][..]),
    };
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
fn parse_dnd(rest: &[u8], terminator: u8, effects: &mut Vec<Effect>) {
    let (metadata, payload) = match rest.iter().position(|byte| *byte == b';') {
        Some(end) => (&rest[..end], &rest[end + 1..]),
        None => (rest, &[][..]),
    };
    let mut kind = None;
    let mut id = None;
    let mut x = None;
    let mut operation = None;
    for field in metadata.split(|byte| *byte == b':') {
        let Some(eq) = field.iter().position(|byte| *byte == b'=') else {
            continue;
        };
        let value = &field[eq + 1..];
        match &field[..eq] {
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
                    .and_then(|value| value.parse().ok())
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
fn parse_iterm2(rest: &[u8], effects: &mut Vec<Effect>) {
    let Some(rest) = rest.strip_prefix(b"SetUserVar") else {
        return;
    };
    let payload = rest
        .strip_prefix(b"=")
        .or_else(|| rest.strip_prefix(b";"))
        .unwrap_or(rest);
    let Some(eq) = payload.iter().position(|byte| *byte == b'=') else {
        return;
    };
    let Some(name) = std::str::from_utf8(&payload[..eq]).ok() else {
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
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(&payload[eq + 1..])
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(&payload[eq + 1..]));
    let Ok(value) = decoded else { return };
    let Ok(value) = String::from_utf8(value) else {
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

fn clean_icon_name(bytes: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(bytes).ok()?;
    if text.chars().any(char::is_control) {
        return None;
    }
    let text: String = text.chars().take(160).collect();
    (!text.trim().is_empty()).then(|| text.trim().to_owned())
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'+' | b'.'))
}

fn decode(payload: &[u8], encoded: bool) -> Option<String> {
    if payload.is_empty() {
        return Some(String::new());
    }
    let bytes = if encoded {
        base64::engine::general_purpose::STANDARD
            .decode(payload)
            .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(payload))
            .ok()?
    } else {
        let text = std::str::from_utf8(payload).ok()?;
        if text.chars().any(|ch| (ch as u32) < 0x20 && ch != '\t') {
            return None;
        }
        return Some(text.to_owned());
    };
    String::from_utf8(bytes).ok()
}

#[cfg(test)]
mod tests;
