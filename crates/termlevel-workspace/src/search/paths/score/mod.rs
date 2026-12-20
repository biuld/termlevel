//! Tiered, human-intuitive file and directory path scorer.
//!
//! Single-token queries never scatter individual letters across unrelated
//! ancestor directories. Ranking follows strict priority tiers:
//! 1. Basename exact / stem exact match
//! 2. Basename prefix match
//! 3. Basename contiguous substring match
//! 4. Basename smart word-boundary / compact subsequence match
//! 5. Single ancestor directory segment contiguous match
//! 6. Compound separator split (`-`/`_`/`.`) with contiguous basename tail
//!
//! Multi-token queries (containing `/` or whitespace) match each token cleanly
//! within segments in order, strongly preferring a basename hit for the tail.

mod subsequence;

use super::super::types::SearchRange;
use subsequence::{best_segment_subsequence, is_boundary, to_utf16_ranges};

const TIER_EXACT: i32 = 1000;
const TIER_STEM_EXACT: i32 = 960;
const TIER_PREFIX: i32 = 820;
const TIER_SUBSTR: i32 = 660;
pub(super) const TIER_ACRONYM: i32 = 500;
const TIER_SEGMENT: i32 = 360;
const TIER_COMPOUND: i32 = 240;

#[derive(Clone, Copy)]
pub(super) struct PathChar {
    pub(super) raw: char,
    pub(super) lower: char,
    pub(super) utf16_start: u32,
    pub(super) utf16_end: u32,
}

#[derive(Clone, Copy)]
pub(super) struct Segment {
    pub(super) start: usize,
    pub(super) end: usize,
}

/// Pre-parsed and lowercased path query reused across all entries in a scan.
#[derive(Clone)]
pub(in crate::search::paths) struct PreparedPathQuery {
    tokens: Vec<Vec<char>>,
    compound_parts: Option<Vec<Vec<char>>>,
}

impl PreparedPathQuery {
    pub(in crate::search::paths) fn new(query: &str) -> Option<Self> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return None;
        }
        let has_multi = trimmed.contains('/') || trimmed.chars().any(char::is_whitespace);
        let tokens: Vec<Vec<char>> = if has_multi {
            trimmed
                .split(|ch: char| ch == '/' || ch.is_whitespace())
                .filter(|part| !part.is_empty())
                .map(|part| part.chars().flat_map(char::to_lowercase).collect())
                .collect()
        } else {
            let needle: Vec<char> = trimmed.chars().flat_map(char::to_lowercase).collect();
            if needle.is_empty() {
                Vec::new()
            } else {
                vec![needle]
            }
        };
        if tokens.is_empty() {
            return None;
        }
        let compound_parts = if tokens.len() == 1 {
            let parts: Vec<Vec<char>> = tokens[0]
                .split(|&ch| matches!(ch, '-' | '_' | '.'))
                .filter(|part| !part.is_empty())
                .map(|part| part.to_vec())
                .collect();
            if parts.len() >= 2 && parts.iter().all(|part| part.len() >= 2) {
                Some(parts)
            } else {
                None
            }
        } else {
            None
        };
        Some(Self {
            tokens,
            compound_parts,
        })
    }

    pub(in crate::search::paths) fn score(
        &self,
        path: &str,
        is_dir: bool,
    ) -> Option<(u32, Vec<SearchRange>)> {
        let chars = to_path_chars(path);
        if chars.is_empty() {
            return None;
        }
        let segments = split_segments(&chars);
        let basename = *segments.last()?;

        let (mut score, matched) = if self.tokens.len() == 1 {
            score_single_token(
                &chars,
                &segments,
                basename,
                &self.tokens[0],
                self.compound_parts.as_deref(),
            )?
        } else {
            score_multi_token(&chars, &segments, basename, &self.tokens)?
        };

        // Slight tie-breaker: prefer shorter paths and exact directory/file clarity.
        score -= ((chars.len() as i32) / 6).min(40);
        if is_dir && matched.first().is_some_and(|&i| i >= basename.start) {
            score += 4;
        }

        let ranges = to_utf16_ranges(&chars, &matched);
        Some((score.max(1) as u32, ranges))
    }
}

#[cfg(test)]
pub(crate) fn score_path(path: &str, query: &str, is_dir: bool) -> Option<(u32, Vec<SearchRange>)> {
    PreparedPathQuery::new(query)?.score(path, is_dir)
}

fn to_path_chars(path: &str) -> Vec<PathChar> {
    let mut out = Vec::with_capacity(path.len());
    let mut utf16 = 0u32;
    for raw in path.chars() {
        let utf16_end = utf16 + raw.len_utf16() as u32;
        if raw.is_ascii() {
            out.push(PathChar {
                raw,
                lower: raw.to_ascii_lowercase(),
                utf16_start: utf16,
                utf16_end,
            });
        } else {
            for lower in raw.to_lowercase() {
                out.push(PathChar {
                    raw,
                    lower,
                    utf16_start: utf16,
                    utf16_end,
                });
            }
        }
        utf16 = utf16_end;
    }
    out
}

fn split_segments(chars: &[PathChar]) -> Vec<Segment> {
    let mut segments = Vec::new();
    let mut start = 0;
    for (idx, ch) in chars.iter().enumerate() {
        if ch.raw == '/' {
            if idx > start {
                segments.push(Segment { start, end: idx });
            }
            start = idx + 1;
        }
    }
    if start < chars.len() {
        segments.push(Segment {
            start,
            end: chars.len(),
        });
    }
    segments
}

fn score_single_token(
    chars: &[PathChar],
    segments: &[Segment],
    basename: Segment,
    needle: &[char],
    compound_parts: Option<&[Vec<char>]>,
) -> Option<(i32, Vec<usize>)> {
    // Tiers 1–4: match inside basename directly.
    if let Some((score, positions)) = match_token_in_segment(chars, basename, needle, true) {
        return Some((score, positions));
    }

    // Tier 5: contiguous substring inside a single ancestor segment (deepest preferred).
    let ancestor_count = segments.len().saturating_sub(1);
    for (rev_idx, &seg) in segments[..ancestor_count].iter().rev().enumerate() {
        if let Some((pos, boundary)) = find_best_substring(chars, seg, needle) {
            let seg_len = seg.end - seg.start;
            let mut score = TIER_SEGMENT;
            if pos == seg.start && needle.len() == seg_len {
                score += 70;
            } else if pos == seg.start {
                score += 45;
            } else if boundary {
                score += 25;
            }
            score -= ((rev_idx as i32) * 14).min(60);
            let positions = (pos..pos + needle.len()).collect();
            return Some((score, positions));
        }
    }

    // Tier 6: compound token split on '-', '_', '.' where basename contiguously
    // contains the final subpart and ancestor segments contain earlier subparts.
    score_compound_token(chars, segments, basename, compound_parts?)
}

fn score_compound_token(
    chars: &[PathChar],
    segments: &[Segment],
    basename: Segment,
    parts: &[Vec<char>],
) -> Option<(i32, Vec<usize>)> {
    if parts.len() < 2 || segments.len() < 2 {
        return None;
    }

    let tail = parts.last()?;
    let (tail_pos, tail_boundary) = find_best_substring(chars, basename, tail)?;

    let prefix_parts = &parts[..parts.len() - 1];
    let ancestors = &segments[..segments.len() - 1];
    let mut positions = Vec::new();
    let mut seg_cursor = 0usize;
    let mut char_cursor = 0usize;
    let mut boundary_hits = i32::from(tail_boundary);

    for part in prefix_parts {
        let mut found = None;
        for (s_idx, &seg) in ancestors.iter().enumerate().skip(seg_cursor) {
            let search_start = if s_idx == seg_cursor {
                seg.start.max(char_cursor)
            } else {
                seg.start
            };
            if search_start >= seg.end {
                continue;
            }
            let sub = Segment {
                start: search_start,
                end: seg.end,
            };
            if let Some((pos, boundary)) = find_best_substring(chars, sub, part) {
                found = Some((s_idx, pos, boundary));
                break;
            }
        }
        let (s_idx, pos, boundary) = found?;
        if boundary {
            boundary_hits += 1;
        }
        positions.extend(pos..pos + part.len());
        seg_cursor = s_idx;
        char_cursor = pos + part.len();
    }

    positions.extend(tail_pos..tail_pos + tail.len());
    let mut score = TIER_COMPOUND + boundary_hits * 20;
    if tail_pos == basename.start {
        score += 30;
    }
    Some((score, positions))
}

fn score_multi_token(
    chars: &[PathChar],
    segments: &[Segment],
    basename: Segment,
    tokens: &[Vec<char>],
) -> Option<(i32, Vec<usize>)> {
    let mut positions = Vec::new();
    let mut seg_idx = 0usize;
    let mut char_cursor = 0usize;
    let mut total_score = 0i32;
    let last_token_idx = tokens.len() - 1;

    for (t_idx, token) in tokens.iter().enumerate() {
        let is_last = t_idx == last_token_idx;
        let mut best: Option<(i32, usize, Vec<usize>)> = None;

        for (s_idx, &seg) in segments.iter().enumerate().skip(seg_idx) {
            let start = if s_idx == seg_idx {
                seg.start.max(char_cursor)
            } else {
                seg.start
            };
            if start >= seg.end {
                continue;
            }
            let slice = Segment {
                start,
                end: seg.end,
            };
            if let Some((mut seg_score, seg_pos)) =
                match_token_in_segment(chars, slice, token, is_last && seg.start == basename.start)
            {
                if is_last && seg.start == basename.start {
                    seg_score += 140;
                }
                if best.as_ref().is_none_or(|(b, _, _)| seg_score > *b) {
                    best = Some((seg_score, s_idx, seg_pos));
                    if !is_last && seg_score >= TIER_SUBSTR {
                        break;
                    }
                }
            }
        }

        let (seg_score, matched_seg, matched_pos) = best?;
        char_cursor = matched_pos.last().copied().unwrap_or(0) + 1;
        seg_idx = matched_seg;
        total_score += seg_score;
        positions.extend(matched_pos);
    }

    let avg = total_score / (tokens.len() as i32);
    Some((avg, positions))
}

/// Matches a single token strictly inside one path segment across Tiers 1–4.
fn match_token_in_segment(
    chars: &[PathChar],
    seg: Segment,
    needle: &[char],
    allow_stem_exact: bool,
) -> Option<(i32, Vec<usize>)> {
    let seg_len = seg.end - seg.start;
    if needle.is_empty() || needle.len() > seg_len {
        return None;
    }

    // Tier 1: Exact segment match.
    if seg_len == needle.len() && equals_slice(chars, seg.start, needle) {
        return Some((TIER_EXACT, (seg.start..seg.end).collect()));
    }

    // Tier 1b: Exact stem match (e.g. `claim-scope` -> `claim-scope.md`).
    if allow_stem_exact && let Some(dot) = last_dot(chars, seg) {
        let stem_len = dot - seg.start;
        if stem_len == needle.len() && equals_slice(chars, seg.start, needle) {
            return Some((TIER_STEM_EXACT, (seg.start..dot).collect()));
        }
    }

    // Tier 2: Prefix match.
    if equals_slice(chars, seg.start, needle) {
        let coverage = ((needle.len() * 80) / seg_len.max(1)) as i32;
        return Some((
            TIER_PREFIX + coverage,
            (seg.start..seg.start + needle.len()).collect(),
        ));
    }

    // Tier 3: Contiguous substring match.
    if let Some((pos, boundary)) = find_best_substring(chars, seg, needle) {
        let coverage = ((needle.len() * 60) / seg_len.max(1)) as i32;
        let bonus = if boundary { 60 } else { 0 };
        return Some((
            TIER_SUBSTR + bonus + coverage,
            (pos..pos + needle.len()).collect(),
        ));
    }

    // Tier 4: Smart boundary / compact subsequence strictly inside this segment.
    best_segment_subsequence(chars, seg, needle)
}

fn equals_slice(chars: &[PathChar], start: usize, needle: &[char]) -> bool {
    chars[start..start + needle.len()]
        .iter()
        .zip(needle.iter())
        .all(|(pc, &nc)| pc.lower == nc)
}

fn last_dot(chars: &[PathChar], seg: Segment) -> Option<usize> {
    (seg.start + 1..seg.end)
        .rev()
        .find(|&i| chars[i].raw == '.')
}

fn find_best_substring(chars: &[PathChar], seg: Segment, needle: &[char]) -> Option<(usize, bool)> {
    let seg_len = seg.end - seg.start;
    if needle.is_empty() || needle.len() > seg_len {
        return None;
    }
    let mut best: Option<(usize, bool)> = None;
    let limit = seg.end - needle.len();
    for pos in seg.start..=limit {
        if equals_slice(chars, pos, needle) {
            let boundary = pos == seg.start || is_boundary(chars, pos);
            if boundary {
                return Some((pos, true));
            }
            if best.is_none() {
                best = Some((pos, false));
            }
        }
    }
    best
}
