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
mod osc99;
mod vendors;

/// Longest single OSC sequence kept. Larger ones are discarded whole.
pub(super) const RAW_LIMIT: usize = 16 * 1024;
const MAX_PENDING: usize = 64;
const MAX_CONTEXT_DEPTH: usize = 64;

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
    prefix_checked: bool,
    discard: bool,
    pending: HashMap<String, osc99::Partial>,
    pending_seq: u64,
    anonymous: Option<osc99::Partial>,
    contexts: Vec<SessionContext>,
}

#[derive(Default, Clone, Copy, PartialEq, Eq)]
enum State {
    #[default]
    Ground,
    Escape,
    Osc,
    OscEscape,
}

impl Scanner {
    /// Feed raw PTY output. Sequences may split anywhere across calls.
    pub(crate) fn observe(&mut self, bytes: &[u8]) -> Vec<Effect> {
        let mut effects = Vec::new();
        let mut index = 0;
        while index < bytes.len() {
            if self.state == State::Ground {
                // Fast-skip plain output chunks that contain no ESC byte.
                let Some(offset) = bytes[index..].iter().position(|&b| b == 0x1b) else {
                    break;
                };
                self.state = State::Escape;
                index += offset + 1;
                continue;
            }
            let byte = bytes[index];
            index += 1;
            match self.state {
                State::Ground => unreachable!(),
                State::Escape => match byte {
                    0x5d => self.begin_osc(),
                    0x1b => {}
                    _ => self.state = State::Ground,
                },
                State::Osc => match byte {
                    0x07 => self.finish(0x07, &mut effects),
                    0x1b => self.state = State::OscEscape,
                    0x18 | 0x1a => self.abort_osc(),
                    _ => self.push(byte),
                },
                State::OscEscape => match byte {
                    0x5c => self.finish(0x1b, &mut effects),
                    0x5d => self.begin_osc(),
                    _ => self.abort_osc(),
                },
            }
        }
        effects
    }

    fn begin_osc(&mut self) {
        self.buffer.clear();
        self.prefix_checked = false;
        self.discard = false;
        self.state = State::Osc;
    }

    fn abort_osc(&mut self) {
        self.buffer.clear();
        self.prefix_checked = false;
        self.discard = false;
        self.state = State::Ground;
    }

    fn push(&mut self, byte: u8) {
        if self.discard {
            return;
        }
        if !self.prefix_checked {
            if byte == b';' {
                if !is_tracked_osc(&self.buffer) {
                    self.discard = true;
                    self.buffer.clear();
                    return;
                }
                self.prefix_checked = true;
            } else if self.buffer.len() >= 4 || !byte.is_ascii_digit() {
                self.discard = true;
                self.buffer.clear();
                return;
            }
        }
        if self.buffer.len() >= RAW_LIMIT {
            self.discard = true;
            self.buffer.clear();
            return;
        }
        self.buffer.push(byte);
    }

    fn finish(&mut self, terminator: u8, effects: &mut Vec<Effect>) {
        self.state = State::Ground;
        if self.discard || !self.prefix_checked {
            self.discard = false;
            self.prefix_checked = false;
            self.buffer.clear();
            return;
        }
        self.prefix_checked = false;
        let mut raw = std::mem::take(&mut self.buffer);
        if let Some(end) = raw.iter().position(|byte| *byte == b';') {
            let payload = &raw[end + 1..];
            match &raw[..end] {
                b"99" => osc99::parse(payload, terminator, self, effects),
                b"1" => vendors::parse_icon_name(payload, effects),
                b"3008" => context::parse_context(payload, self, effects),
                b"9" => vendors::parse_conemu(payload, effects),
                b"1337" => vendors::parse_iterm2(payload, effects),
                b"72" => vendors::parse_dnd(payload, terminator, effects),
                _ => {}
            }
        }
        raw.clear();
        self.buffer = raw;
    }
}

fn is_tracked_osc(number: &[u8]) -> bool {
    matches!(number, b"1" | b"9" | b"72" | b"99" | b"1337" | b"3008")
}

pub(crate) fn osc_end(terminator: u8) -> &'static [u8] {
    if terminator == 0x07 {
        b"\x07"
    } else {
        b"\x1b\\"
    }
}

pub(super) fn split_semi(bytes: &[u8]) -> (&[u8], &[u8]) {
    match bytes.iter().position(|byte| *byte == b';') {
        Some(end) => (&bytes[..end], &bytes[end + 1..]),
        None => (bytes, &[][..]),
    }
}

pub(super) fn split_kv(field: &[u8]) -> Option<(&[u8], &[u8])> {
    let eq = field.iter().position(|byte| *byte == b'=')?;
    Some((&field[..eq], &field[eq + 1..]))
}

pub(super) fn decode_base64(bytes: &[u8]) -> Option<Vec<u8>> {
    base64::engine::general_purpose::STANDARD
        .decode(bytes)
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(bytes))
        .ok()
}

pub(super) fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'+' | b'.'))
}

#[cfg(test)]
mod tests;
