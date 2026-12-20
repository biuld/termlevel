//! Tiered fuzzy scoring for Search Everywhere workspace symbol search.

use crate::search::SearchRange;

use super::types::FileSymbol;

const MAX_DP_NAME_LEN: usize = 128;
const MAX_GAP_PENALTY_STEPS: usize = 24;

/// Pre-parsed and lowercased symbol query reused across all symbols in a scan.
#[derive(Clone)]
pub(crate) struct PreparedSymbolQuery {
    needle_chars: Vec<char>,
    needle_lower: Vec<char>,
    prefer_prefixes: Vec<String>,
}

impl PreparedSymbolQuery {
    pub(crate) fn new(query: &str, prefer_prefixes: Vec<String>) -> Option<Self> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return None;
        }
        let needle_chars: Vec<char> = trimmed.chars().collect();
        let needle_lower: Vec<char> = trimmed.chars().flat_map(char::to_lowercase).collect();
        if needle_lower.is_empty() {
            return None;
        }
        Some(Self {
            needle_chars,
            needle_lower,
            prefer_prefixes,
        })
    }

    pub(crate) fn score(&self, sym: &FileSymbol, path: &str) -> Option<(u32, Vec<SearchRange>)> {
        let (base, ranges) = match_name(&sym.name, &self.needle_chars, &self.needle_lower)?;
        let mut score = base;

        // Gentle locality boost for active terminal directory / Git repo prefixes.
        for (idx, prefix) in self.prefer_prefixes.iter().enumerate() {
            if !prefix.is_empty() && path_has_prefix(path, prefix) {
                score = score.saturating_add(16u32.saturating_sub((idx as u32) * 4).max(4));
                break;
            }
        }

        // Prefer top-level definitions slightly over deeply nested members on ties.
        if sym.container.is_none() {
            score = score.saturating_add(6);
        }

        // Mild tie-break favoring shorter names and shallower paths.
        let len_penalty = (sym.name.len().min(60) as u32) / 3;
        let depth_penalty = (path.bytes().filter(|&b| b == b'/').count().min(10) as u32) * 2;
        score = score
            .saturating_sub(len_penalty)
            .saturating_sub(depth_penalty)
            .max(1);

        Some((score, ranges))
    }
}

/// Tiered fuzzy score for a workspace symbol against `query`.
/// Returns `(score, utf16_ranges_in_name)` or `None` when the symbol does not match.
#[cfg(test)]
pub(crate) fn score_symbol(
    sym: &FileSymbol,
    path: &str,
    query: &str,
    prefer_prefixes: &[String],
) -> Option<(u32, Vec<SearchRange>)> {
    PreparedSymbolQuery::new(query, prefer_prefixes.to_vec())?.score(sym, path)
}

#[derive(Clone, Copy)]
struct NameChar {
    raw: char,
    lower: char,
    utf16_start: u32,
    utf16_end: u32,
}

fn to_name_chars(name: &str) -> Vec<NameChar> {
    let mut out = Vec::with_capacity(name.len());
    let mut utf16 = 0u32;
    for raw in name.chars() {
        let utf16_end = utf16 + raw.len_utf16() as u32;
        if raw.is_ascii() {
            out.push(NameChar {
                raw,
                lower: raw.to_ascii_lowercase(),
                utf16_start: utf16,
                utf16_end,
            });
        } else {
            for lower in raw.to_lowercase() {
                out.push(NameChar {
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

fn match_name(
    name: &str,
    needle_chars: &[char],
    needle_lower: &[char],
) -> Option<(u32, Vec<SearchRange>)> {
    // Fast feasibility reject before allocating NameChar buffer.
    if name.len() < needle_lower.len() && name.is_ascii() {
        return None;
    }
    let chars = to_name_chars(name);
    if needle_lower.len() > chars.len() {
        return None;
    }

    // Tier 1: exact match.
    if chars.len() == needle_lower.len() && equals_lower(&chars, 0, needle_lower) {
        let exact_case = chars.len() == needle_chars.len()
            && chars
                .iter()
                .zip(needle_chars.iter())
                .all(|(c, &n)| c.raw == n);
        let score = if exact_case { 1000 } else { 980 };
        return Some((score, vec![span_utf16(&chars, 0, chars.len())]));
    }

    // Tier 2: prefix match.
    if equals_lower(&chars, 0, needle_lower) {
        let exact_case = needle_lower.len() == needle_chars.len()
            && chars[..needle_chars.len()]
                .iter()
                .zip(needle_chars.iter())
                .all(|(c, &n)| c.raw == n);
        let case_bonus = if exact_case { 15 } else { 0 };
        return Some((
            860 + case_bonus,
            vec![span_utf16(&chars, 0, needle_lower.len())],
        ));
    }

    // Tier 3: contiguous substring (preferring word boundaries).
    if let Some((best_pos, on_boundary)) = find_best_substring(&chars, needle_lower) {
        let base: u32 = if on_boundary { 740 } else { 640 };
        let pos_penalty = (best_pos.min(40) as u32) * 2;
        return Some((
            base.saturating_sub(pos_penalty),
            vec![span_utf16(&chars, best_pos, best_pos + needle_lower.len())],
        ));
    }

    // Tier 4: camelCase / snake_case word-boundary subsequence (e.g., `sw` -> `SearchWorkspace`).
    let matched = match_subsequence(&chars, needle_chars, needle_lower)?;
    let boundary_hits = matched
        .iter()
        .filter(|&&idx| is_word_boundary(&chars, idx))
        .count();
    let span = matched.last().copied().unwrap_or(0) - matched.first().copied().unwrap_or(0) + 1;
    let is_acronym = boundary_hits == matched.len();
    // Gate sparse scattered single-letter noise across long identifiers.
    if !is_acronym && needle_lower.len() >= 2 && span > needle_lower.len() * 4 && boundary_hits < 2
    {
        return None;
    }
    let base: u32 = if is_acronym { 720 } else { 480 };
    let bonus = (boundary_hits as u32) * 14;
    let span_penalty = ((span.saturating_sub(needle_lower.len())).min(40) as u32) * 4;
    let score = base
        .saturating_add(bonus)
        .saturating_sub(span_penalty)
        .max(120);
    Some((score, indices_to_utf16_ranges(&chars, &matched)))
}

fn equals_lower(chars: &[NameChar], start: usize, needle_lower: &[char]) -> bool {
    chars[start..start + needle_lower.len()]
        .iter()
        .zip(needle_lower.iter())
        .all(|(c, &n)| c.lower == n)
}

fn find_best_substring(chars: &[NameChar], needle_lower: &[char]) -> Option<(usize, bool)> {
    let n = needle_lower.len();
    let mut best: Option<(usize, bool)> = None;
    for pos in 0..=chars.len().saturating_sub(n) {
        if equals_lower(chars, pos, needle_lower) {
            let boundary = is_word_boundary(chars, pos);
            match best {
                None => best = Some((pos, boundary)),
                Some((_, false)) if boundary => best = Some((pos, true)),
                _ => {}
            }
            if boundary {
                break;
            }
        }
    }
    best
}

fn match_subsequence(
    chars: &[NameChar],
    needle_chars: &[char],
    needle_lower: &[char],
) -> Option<Vec<usize>> {
    let m = needle_lower.len();
    let n = chars.len();
    if m == 0 || m > n || n > MAX_DP_NAME_LEN {
        return None;
    }
    // Quick feasibility check.
    let mut qi = 0;
    for ch in chars {
        if ch.lower == needle_lower[qi] {
            qi += 1;
            if qi == m {
                break;
            }
        }
    }
    if qi < m {
        return None;
    }

    let same_case = |j: usize, i: usize| -> i32 {
        if needle_chars.len() == m && chars[j].raw == needle_chars[i] {
            4
        } else {
            0
        }
    };

    // Flat DP choosing optimal boundary-aligned, compact indices with exact gap penalty.
    let neg_inf = i32::MIN / 4;
    let mut dp = vec![neg_inf; m * n];
    let mut prev = vec![usize::MAX; m * n];

    for j in 0..n {
        if chars[j].lower == needle_lower[0] {
            let mut s = if is_word_boundary(chars, j) { 30 } else { 5 };
            s += same_case(j, 0);
            s -= (j as i32).min(30);
            dp[j] = s;
        }
    }

    for (i, &target_ch) in needle_lower.iter().enumerate().take(m).skip(1) {
        let prev_row = (i - 1) * n;
        let cur_row = i * n;
        let mut best_far_score = neg_inf;
        let mut best_far_idx = usize::MAX;
        for j in i..n {
            if j > MAX_GAP_PENALTY_STEPS + 1 {
                let far_k = j - MAX_GAP_PENALTY_STEPS - 2;
                let far_val = dp[prev_row + far_k];
                if far_val > best_far_score {
                    best_far_score = far_val;
                    best_far_idx = far_k;
                }
            }
            if chars[j].lower != target_ch {
                continue;
            }
            let boundary_bonus = if is_word_boundary(chars, j) { 26 } else { 2 };
            let mut chosen_score = neg_inf;
            let mut chosen_prev = usize::MAX;

            // Adjacent transition.
            let adj = dp[prev_row + j - 1];
            if adj > neg_inf {
                let adj_total = adj + 22;
                let adj_boundary = adj + boundary_bonus;
                chosen_score = adj_total.max(adj_boundary);
                chosen_prev = j - 1;
            }
            // Non-adjacent transition across near window and capped far tail.
            let near_start = j.saturating_sub(MAX_GAP_PENALTY_STEPS + 1).max(i - 1);
            for k in near_start..j.saturating_sub(1) {
                let val = dp[prev_row + k];
                if val <= neg_inf {
                    continue;
                }
                let gap = ((j - k - 1) as i32).min(MAX_GAP_PENALTY_STEPS as i32);
                let jump = val + boundary_bonus - gap * 2;
                if jump > chosen_score {
                    chosen_score = jump;
                    chosen_prev = k;
                }
            }
            if best_far_idx != usize::MAX {
                let jump = best_far_score + boundary_bonus - (MAX_GAP_PENALTY_STEPS as i32) * 2;
                if jump > chosen_score {
                    chosen_score = jump;
                    chosen_prev = best_far_idx;
                }
            }

            if chosen_prev != usize::MAX {
                dp[cur_row + j] = chosen_score + same_case(j, i);
                prev[cur_row + j] = chosen_prev;
            }
        }
    }

    let last_row = (m - 1) * n;
    let mut best_end = usize::MAX;
    let mut best_score = neg_inf;
    for (j, &val) in dp[last_row..last_row + n].iter().enumerate().skip(m - 1) {
        if val > best_score {
            best_score = val;
            best_end = j;
        }
    }
    if best_end == usize::MAX {
        return None;
    }

    let mut indices = vec![0usize; m];
    let mut cur = best_end;
    for i in (0..m).rev() {
        indices[i] = cur;
        if i > 0 {
            cur = prev[i * n + cur];
        }
    }
    Some(indices)
}

fn is_word_boundary(chars: &[NameChar], idx: usize) -> bool {
    if idx == 0 {
        return true;
    }
    let prev = chars[idx - 1].raw;
    let curr = chars[idx].raw;
    matches!(prev, '_' | '-' | '.' | '/' | ':') || (prev.is_lowercase() && curr.is_uppercase())
}

fn span_utf16(chars: &[NameChar], start_char: usize, end_char: usize) -> SearchRange {
    if start_char >= end_char || start_char >= chars.len() {
        return SearchRange { start: 0, end: 0 };
    }
    let start = chars[start_char].utf16_start;
    let end = chars[end_char - 1].utf16_end;
    SearchRange { start, end }
}

fn indices_to_utf16_ranges(chars: &[NameChar], indices: &[usize]) -> Vec<SearchRange> {
    let mut ranges: Vec<SearchRange> = Vec::new();
    for &idx in indices {
        let ch = chars[idx];
        if let Some(last) = ranges.last_mut()
            && last.end >= ch.utf16_start
        {
            last.end = last.end.max(ch.utf16_end);
            continue;
        }
        ranges.push(SearchRange {
            start: ch.utf16_start,
            end: ch.utf16_end,
        });
    }
    ranges
}

fn path_has_prefix(path: &str, prefix: &str) -> bool {
    let clean = prefix.trim_matches('/');
    path == clean
        || path
            .strip_prefix(clean)
            .is_some_and(|rest| rest.starts_with('/'))
}
