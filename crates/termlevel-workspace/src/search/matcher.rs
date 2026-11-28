//! Pattern construction, UTF-16 range conversion, and bounded line windowing.

use std::ops::Range;

use grep_matcher::Matcher;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};

use super::types::{SearchOptions, SearchRange};

/// Longest line text a result carries, in UTF-16 units.
const WINDOW_UTF16: usize = 240;
/// Text kept before the first match on a long line.
const LEAD_UTF16: usize = 60;

pub(crate) struct Line {
    pub line: u32,
    pub column: u32,
    pub text: String,
    pub ranges: Vec<SearchRange>,
}

pub(crate) fn build(query: &str, options: &SearchOptions) -> Result<RegexMatcher, String> {
    let mut builder = RegexMatcherBuilder::new();
    builder
        .fixed_strings(!options.regex)
        .case_insensitive(!options.case_sensitive)
        .multi_line(true)
        .line_terminator(Some(b'\n'))
        .ban_byte(Some(b'\0'))
        .word(options.whole_word)
        .size_limit(1 << 20)
        .dfa_size_limit(1 << 20)
        .nest_limit(64);
    builder
        .build(query)
        .map_err(|error| format!("Invalid search pattern: {error}"))
}

/// One matching line from the searcher, with UTF-16 ranges and a bounded
/// display text. Lines that are not valid UTF-8 are skipped: the Files view
/// cannot edit them, so a result could not open there.
pub(crate) fn line(
    matcher: &RegexMatcher,
    bytes: &[u8],
    number: u64,
) -> Result<Option<Line>, String> {
    let raw = bytes.strip_suffix(b"\n").unwrap_or(bytes);
    let raw = raw.strip_suffix(b"\r").unwrap_or(raw);
    let Ok(text) = std::str::from_utf8(raw) else {
        return Ok(None);
    };
    let mut byte_ranges = Vec::new();
    if matcher
        .find_iter(raw, |found| {
            if found.start() < found.end() && found.start() < raw.len() {
                byte_ranges.push(found.start()..found.end().min(raw.len()));
            }
            true
        })
        .is_err()
    {
        return Err("The search pattern failed.".into());
    }
    if byte_ranges.is_empty() {
        return Ok(None);
    }
    let (display, shifted, first_utf16) = excerpt_utf16(text, &byte_ranges);
    Ok(Some(Line {
        line: number as u32,
        column: first_utf16 + 1,
        text: display,
        ranges: shifted,
    }))
}

/// Converts sorted non-overlapping byte ranges into UTF-16 ranges in a single
/// linear scan, then windows long lines around the first match.
/// Returns `(display_text, shifted_ranges, first_match_utf16_column)`.
pub(super) fn excerpt_utf16(
    text: &str,
    byte_ranges: &[Range<usize>],
) -> (String, Vec<SearchRange>, u32) {
    let ranges = byte_ranges_to_utf16(text, byte_ranges);
    let first_utf16 = ranges.first().map_or(0, |r| r.start);
    let (display, shifted) = window(text, &ranges);
    (display, shifted, first_utf16)
}

fn byte_ranges_to_utf16(text: &str, byte_ranges: &[Range<usize>]) -> Vec<SearchRange> {
    let mut out = Vec::with_capacity(byte_ranges.len());
    let mut cursor_byte = 0usize;
    let mut cursor_utf16 = 0usize;
    for range in byte_ranges {
        let start_byte = range.start.min(text.len());
        let end_byte = range.end.min(text.len());
        if start_byte < cursor_byte {
            // Non-monotonic fallback (should not occur for regex find_iter).
            let start = text[..start_byte].encode_utf16().count();
            let end = start + text[start_byte..end_byte].encode_utf16().count();
            out.push(SearchRange {
                start: start as u32,
                end: end as u32,
            });
            continue;
        }
        cursor_utf16 += text[cursor_byte..start_byte].encode_utf16().count();
        let start_u16 = cursor_utf16;
        cursor_utf16 += text[start_byte..end_byte].encode_utf16().count();
        cursor_byte = end_byte;
        out.push(SearchRange {
            start: start_u16 as u32,
            end: cursor_utf16 as u32,
        });
    }
    out
}

/// Keep a long line readable around its first match.
fn window(text: &str, ranges: &[SearchRange]) -> (String, Vec<SearchRange>) {
    if utf16_len(text) <= WINDOW_UTF16 {
        return (text.to_owned(), ranges.to_vec());
    }
    let first = ranges.first().map_or(0, |range| range.start as usize);
    let start_byte = byte_at_utf16(text, first.saturating_sub(LEAD_UTF16));
    let start = utf16_len(&text[..start_byte]);
    let mut end_byte = text.len();
    let mut width = 0;
    for (offset, ch) in text[start_byte..].char_indices() {
        if width + ch.len_utf16() > WINDOW_UTF16 {
            end_byte = start_byte + offset;
            break;
        }
        width += ch.len_utf16();
    }
    let prefix = if start_byte > 0 { "…" } else { "" };
    let suffix = if end_byte < text.len() { "…" } else { "" };
    let lead = utf16_len(prefix);
    let content_end = lead + utf16_len(&text[start_byte..end_byte]);
    let mut shifted = Vec::with_capacity(ranges.len());
    for range in ranges {
        let from = (range.start as usize).saturating_sub(start) + lead;
        let to = (range.end as usize).saturating_sub(start) + lead;
        if to <= lead || from >= content_end {
            continue;
        }
        shifted.push(SearchRange {
            start: from.clamp(lead, content_end) as u32,
            end: to.clamp(lead, content_end) as u32,
        });
    }
    (
        format!("{prefix}{}{suffix}", &text[start_byte..end_byte]),
        shifted,
    )
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// The byte index of the character holding a UTF-16 offset.
fn byte_at_utf16(text: &str, offset: usize) -> usize {
    let mut seen = 0;
    for (byte, ch) in text.char_indices() {
        if seen + ch.len_utf16() > offset {
            return byte;
        }
        seen += ch.len_utf16();
    }
    text.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn range(start: u32, end: u32) -> SearchRange {
        SearchRange { start, end }
    }

    fn utf16_slice<'a>(text: &'a str, range: &SearchRange) -> &'a str {
        let start = byte_at_utf16(text, range.start as usize);
        let end = byte_at_utf16(text, range.end as usize);
        &text[start..end]
    }

    #[test]
    fn keeps_a_short_line_as_it_is() {
        let (text, ranges) = window("abc", &[range(1, 2)]);
        assert_eq!(text, "abc");
        assert_eq!(ranges, vec![range(1, 2)]);
    }

    #[test]
    fn windows_a_long_line_around_the_first_match() {
        let text = format!("{}needle{}", "a".repeat(400), "b".repeat(400));
        let (display, ranges) = window(&text, &[range(400, 406)]);
        assert!(display.starts_with('…'));
        assert!(display.ends_with('…'));
        assert!(display.contains("needle"));
        assert!(utf16_len(&display) <= WINDOW_UTF16 + 2);
        assert_eq!(utf16_slice(&display, &ranges[0]), "needle");
    }

    #[test]
    fn snaps_a_utf16_offset_to_a_character_boundary() {
        let text = "😀abc";
        assert_eq!(byte_at_utf16(text, 0), 0);
        // The second UTF-16 unit of an emoji still starts at the emoji.
        assert_eq!(byte_at_utf16(text, 1), 0);
        assert_eq!(byte_at_utf16(text, 2), 4);
        assert_eq!(byte_at_utf16(text, 3), 5);
    }
}
