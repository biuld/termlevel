//! Kitty OSC 99 desktop notification state machine.

use super::{
    Effect, MAX_PENDING, RAW_LIMIT, Scanner, decode_base64, osc_end, split_kv, split_semi, valid_id,
};

#[derive(Default)]
pub(super) struct Partial {
    title: String,
    body: String,
    urgency: u8,
    done: bool,
    updated: u64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Part {
    Title,
    Body,
    Close,
    Query,
    Ignore,
}

struct Meta {
    id: Option<String>,
    id_invalid: bool,
    part: Part,
    encoded: bool,
    done: bool,
    urgency: u8,
}

pub(super) fn parse(rest: &[u8], terminator: u8, scanner: &mut Scanner, effects: &mut Vec<Effect>) {
    let (metadata, payload) = split_semi(rest);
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
            let mut reply = format!("\x1b]99;{id}p=?").into_bytes();
            reply.extend_from_slice(osc_end(terminator));
            effects.push(Effect::Reply(reply));
        }
        Part::Title | Part::Body => {
            let Some(text) = text else { return };
            scanner.pending_seq = scanner.pending_seq.wrapping_add(1);
            let seq = scanner.pending_seq;
            if let Some(id) = &meta.id
                && !scanner.pending.contains_key(id)
                && scanner.pending.len() >= MAX_PENDING
                && let Some(oldest) = scanner
                    .pending
                    .iter()
                    .min_by_key(|(_, item)| item.updated)
                    .map(|(key, _)| key.clone())
            {
                scanner.pending.remove(&oldest);
            }
            let entry = match &meta.id {
                Some(id) => scanner.pending.entry(id.clone()).or_default(),
                None => scanner.anonymous.get_or_insert_with(Partial::default),
            };
            entry.updated = seq;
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
        let Some((key, value)) = split_kv(field) else {
            continue;
        };
        match key {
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

fn decode(payload: &[u8], encoded: bool) -> Option<String> {
    if payload.is_empty() {
        return Some(String::new());
    }
    if encoded {
        String::from_utf8(decode_base64(payload)?).ok()
    } else {
        let text = std::str::from_utf8(payload).ok()?;
        if text.chars().any(|ch| (ch as u32) < 0x20 && ch != '\t') {
            return None;
        }
        Some(text.to_owned())
    }
}
