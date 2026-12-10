//! Configurable detach key sequence parser and streaming byte filter.
//!
//! Default sequence is `ctrl-],d` (press Ctrl+], then `d` to detach; press
//! Ctrl+] twice to forward a literal `0x1d` to the attached session).

/// Specification of a 0, 1, or 2-byte detach sequence.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DetachSequence {
    Disabled,
    Single(u8),
    Two { prefix: u8, action: u8 },
}

impl Default for DetachSequence {
    fn default() -> Self {
        Self::Two {
            prefix: 0x1d, // Ctrl+]
            action: b'd',
        }
    }
}

impl DetachSequence {
    /// Parses specs like `"ctrl-],d"`, `"ctrl-a,d"`, `"ctrl-\\"`, `"ctrl-p,ctrl-q"`, or `"none"`.
    pub fn parse(spec: &str) -> Result<Self, String> {
        let trimmed = spec.trim();
        if trimmed.eq_ignore_ascii_case("none") || trimmed.eq_ignore_ascii_case("off") {
            return Ok(Self::Disabled);
        }
        let parts: Vec<&str> = trimmed.split(',').map(str::trim).collect();
        match parts.as_slice() {
            [one] => Ok(Self::Single(parse_key_token(one)?)),
            [first, second] => Ok(Self::Two {
                prefix: parse_key_token(first)?,
                action: parse_key_token(second)?,
            }),
            _ => Err(format!(
                "invalid --detach-key '{spec}': expected 1 or 2 comma-separated keys (e.g. ctrl-],d) or 'none'"
            )),
        }
    }

    pub fn display_hint(&self) -> String {
        match *self {
            Self::Disabled => "disabled".into(),
            Self::Single(b) => format_key_byte(b),
            Self::Two { prefix, action } => {
                format!(
                    "{} then {}",
                    format_key_byte(prefix),
                    format_key_byte(action)
                )
            }
        }
    }
}

fn parse_key_token(token: &str) -> Result<u8, String> {
    if token.is_empty() {
        return Err("empty key token in --detach-key".into());
    }
    let lower = token.to_ascii_lowercase();
    if let Some(rest) = lower
        .strip_prefix("ctrl-")
        .or_else(|| lower.strip_prefix('^'))
    {
        let mut chars = rest.chars();
        let Some(ch) = chars.next() else {
            return Err(format!("missing key after ctrl- in '{token}'"));
        };
        if chars.next().is_some() {
            return Err(format!("unsupported ctrl key '{token}'"));
        }
        return match ch {
            '@' | ' ' => Ok(0x00),
            'a'..='z' => Ok((ch as u8) - b'a' + 1),
            '[' => Ok(0x1b),
            '\\' => Ok(0x1c),
            ']' => Ok(0x1d),
            '^' => Ok(0x1e),
            '_' => Ok(0x1f),
            _ => Err(format!("unsupported ctrl key '{token}'")),
        };
    }
    let bytes = token.as_bytes();
    if bytes.len() == 1 && bytes[0].is_ascii_graphic() {
        Ok(bytes[0])
    } else {
        Err(format!(
            "unsupported key token '{token}' (use e.g. ctrl-], ctrl-a, d)"
        ))
    }
}

fn format_key_byte(b: u8) -> String {
    match b {
        0x00 => "Ctrl+@".into(),
        0x01..=0x1a => format!("Ctrl+{}", ((b - 1) + b'a') as char),
        0x1b => "Ctrl+[".into(),
        0x1c => "Ctrl+\\".into(),
        0x1d => "Ctrl+]".into(),
        0x1e => "Ctrl+^".into(),
        0x1f => "Ctrl+_".into(),
        0x21..=0x7e => (b as char).to_string(),
        other => format!("0x{other:02x}"),
    }
}

/// Output of feeding raw stdin bytes through `DetachFilter`.
#[derive(Debug, PartialEq, Eq)]
pub struct DetachResult {
    pub forward: Vec<u8>,
    pub detached: bool,
}

/// Streaming filter that intercepts a configured detach sequence while
/// preserving literal passthrough for all other keystrokes.
pub struct DetachFilter {
    seq: DetachSequence,
    armed: bool,
}

impl DetachFilter {
    pub fn new(seq: DetachSequence) -> Self {
        Self { seq, armed: false }
    }

    pub fn feed(&mut self, input: &[u8]) -> DetachResult {
        match self.seq {
            DetachSequence::Disabled => DetachResult {
                forward: input.to_vec(),
                detached: false,
            },
            DetachSequence::Single(trigger) => {
                let mut forward = Vec::with_capacity(input.len());
                for &b in input {
                    if b == trigger {
                        return DetachResult {
                            forward,
                            detached: true,
                        };
                    }
                    forward.push(b);
                }
                DetachResult {
                    forward,
                    detached: false,
                }
            }
            DetachSequence::Two { prefix, action } => {
                let mut forward = Vec::with_capacity(input.len() + usize::from(self.armed));
                for &b in input {
                    if self.armed {
                        self.armed = false;
                        // Match exact action byte (and Ctrl+<action> when action is an ASCII letter).
                        let ctrl_action = if action.is_ascii_alphabetic() {
                            Some((action.to_ascii_lowercase() - b'a') + 1)
                        } else {
                            None
                        };
                        if b == action
                            || (action.is_ascii_alphabetic() && b.eq_ignore_ascii_case(&action))
                            || ctrl_action == Some(b)
                        {
                            return DetachResult {
                                forward,
                                detached: true,
                            };
                        }
                        if b == prefix {
                            // Double-tap prefix forwards one literal prefix byte.
                            forward.push(prefix);
                        } else {
                            forward.push(prefix);
                            forward.push(b);
                        }
                    } else if b == prefix {
                        self.armed = true;
                    } else {
                        forward.push(b);
                    }
                }
                DetachResult {
                    forward,
                    detached: false,
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_detach_sequences_and_rejects_invalid_specs() {
        assert_eq!(
            DetachSequence::parse("ctrl-],d").unwrap(),
            DetachSequence::Two {
                prefix: 0x1d,
                action: b'd'
            }
        );
        assert_eq!(
            DetachSequence::parse("ctrl-\\").unwrap(),
            DetachSequence::Single(0x1c)
        );
        assert_eq!(
            DetachSequence::parse("ctrl-p,ctrl-q").unwrap(),
            DetachSequence::Two {
                prefix: 0x10,
                action: 0x11
            }
        );
        assert_eq!(
            DetachSequence::parse("none").unwrap(),
            DetachSequence::Disabled
        );
        assert!(DetachSequence::parse("ctrl-],d,x").is_err());
        assert!(DetachSequence::parse("ctrl-").is_err());
    }

    #[test]
    fn two_key_filter_handles_detach_double_prefix_and_passthrough() {
        let mut filter = DetachFilter::new(DetachSequence::default());

        // Ordinary text passes through immediately.
        assert_eq!(
            filter.feed(b"hello"),
            DetachResult {
                forward: b"hello".to_vec(),
                detached: false
            }
        );

        // Prefix followed by unrelated key forwards both bytes.
        assert_eq!(
            filter.feed(&[0x1d]),
            DetachResult {
                forward: Vec::new(),
                detached: false
            }
        );
        assert_eq!(
            filter.feed(b"x"),
            DetachResult {
                forward: vec![0x1d, b'x'],
                detached: false
            }
        );

        // Double prefix forwards one literal 0x1d.
        assert_eq!(
            filter.feed(&[0x1d, 0x1d]),
            DetachResult {
                forward: vec![0x1d],
                detached: false
            }
        );

        // Prefix + d detaches across chunk boundaries without leaking bytes.
        assert_eq!(
            filter.feed(b"ab\x1d"),
            DetachResult {
                forward: b"ab".to_vec(),
                detached: false
            }
        );
        assert_eq!(
            filter.feed(b"d"),
            DetachResult {
                forward: Vec::new(),
                detached: true
            }
        );
    }

    #[test]
    fn single_key_and_disabled_filters_behave_as_configured() {
        let mut single = DetachFilter::new(DetachSequence::Single(0x1c));
        assert_eq!(
            single.feed(b"hi\x1cbye"),
            DetachResult {
                forward: b"hi".to_vec(),
                detached: true
            }
        );

        let mut disabled = DetachFilter::new(DetachSequence::Disabled);
        assert_eq!(
            disabled.feed(b"\x1dd"),
            DetachResult {
                forward: b"\x1dd".to_vec(),
                detached: false
            }
        );
    }
}
