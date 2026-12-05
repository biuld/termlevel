//! Tiered fuzzy scoring for Search Everywhere workspace symbol search.

use crate::search::SearchRange;

use super::types::FileSymbol;

/// Tiered fuzzy score for a workspace symbol against `query`.
/// Returns `(score, utf16_ranges_in_name)` or `None` when the symbol does not match.
pub(crate) fn score_symbol(
    sym: &FileSymbol,
    path: &str,
    query: &str,
    prefer_prefixes: &[String],
) -> Option<(u32, Vec<SearchRange>)> {
    let needle = query.trim();
    if needle.is_empty() {
        return None;
    }

    let (base, ranges) = match_name(&sym.name, needle)?;
    let mut score = base;

    // Gentle locality boost for active terminal directory / Git repo prefixes.
    for (idx, prefix) in prefer_prefixes.iter().enumerate() {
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

fn match_name(name: &str, needle: &str) -> Option<(u32, Vec<SearchRange>)> {
    let name_chars: Vec<char> = name.chars().collect();
    let needle_chars: Vec<char> = needle.chars().collect();
    if needle_chars.len() > name_chars.len() {
        return None;
    }

    let name_lower: Vec<char> = name_chars.iter().map(|c| c.to_ascii_lowercase()).collect();
    let needle_lower: Vec<char> = needle_chars
        .iter()
        .map(|c| c.to_ascii_lowercase())
        .collect();

    // Tier 1: exact match.
    if name_lower == needle_lower {
        let score = if name_chars == needle_chars {
            1000
        } else {
            980
        };
        return Some((score, vec![utf16_range(&name_chars, 0, name_chars.len())]));
    }

    // Tier 2: prefix match.
    if name_lower.starts_with(&needle_lower) {
        let case_bonus = if name_chars.starts_with(&needle_chars) {
            15
        } else {
            0
        };
        return Some((
            860 + case_bonus,
            vec![utf16_range(&name_chars, 0, needle_chars.len())],
        ));
    }

    // Tier 3: contiguous substring (preferring word boundaries).
    if let Some((best_pos, on_boundary)) =
        find_best_substring(&name_chars, &name_lower, &needle_lower)
    {
        let base: u32 = if on_boundary { 740 } else { 640 };
        let pos_penalty = (best_pos.min(40) as u32) * 2;
        return Some((
            base.saturating_sub(pos_penalty),
            vec![utf16_range(
                &name_chars,
                best_pos,
                best_pos + needle_chars.len(),
            )],
        ));
    }

    // Tier 4: camelCase / snake_case word-boundary subsequence (e.g., `sw` -> `SearchWorkspace`).
    let matched = match_subsequence(&name_chars, &name_lower, &needle_chars, &needle_lower)?;
    let boundary_hits = matched
        .iter()
        .filter(|&&idx| is_word_boundary(&name_chars, idx))
        .count();
    let span = matched.last().copied().unwrap_or(0) - matched.first().copied().unwrap_or(0) + 1;
    let is_acronym = boundary_hits == matched.len();
    // Gate sparse scattered single-letter noise across long identifiers.
    if !is_acronym && needle_chars.len() >= 2 && span > needle_chars.len() * 4 && boundary_hits < 2
    {
        return None;
    }
    let base: u32 = if is_acronym { 720 } else { 480 };
    let bonus = (boundary_hits as u32) * 14;
    let span_penalty = ((span.saturating_sub(needle_chars.len())).min(40) as u32) * 4;
    let score = base
        .saturating_add(bonus)
        .saturating_sub(span_penalty)
        .max(120);
    Some((score, indices_to_utf16_ranges(&name_chars, &matched)))
}

fn find_best_substring(
    name_chars: &[char],
    name_lower: &[char],
    needle_lower: &[char],
) -> Option<(usize, bool)> {
    let n = needle_lower.len();
    let mut best: Option<(usize, bool)> = None;
    for pos in 0..=name_lower.len().saturating_sub(n) {
        if &name_lower[pos..pos + n] == needle_lower {
            let boundary = is_word_boundary(name_chars, pos);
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
    name_chars: &[char],
    name_lower: &[char],
    needle_chars: &[char],
    needle_lower: &[char],
) -> Option<Vec<usize>> {
    let m = needle_lower.len();
    let n = name_lower.len();
    if m == 0 || m > n {
        return None;
    }
    // Quick feasibility check.
    let mut qi = 0;
    for &ch in name_lower {
        if ch == needle_lower[qi] {
            qi += 1;
            if qi == m {
                break;
            }
        }
    }
    if qi < m {
        return None;
    }

    // Small DP choosing optimal boundary-aligned, compact indices.
    let neg_inf = i32::MIN / 4;
    let mut dp = vec![vec![neg_inf; n]; m];
    let mut prev = vec![vec![usize::MAX; n]; m];

    for j in 0..n {
        if name_lower[j] == needle_lower[0] {
            let mut s = if is_word_boundary(name_chars, j) {
                30
            } else {
                5
            };
            if name_chars[j] == needle_chars[0] {
                s += 4;
            }
            s -= (j as i32).min(30);
            dp[0][j] = s;
        }
    }

    for i in 1..m {
        let mut best_prev_score = neg_inf;
        let mut best_prev_idx = usize::MAX;
        for j in i..n {
            if dp[i - 1][j - 1] > best_prev_score {
                best_prev_score = dp[i - 1][j - 1];
                best_prev_idx = j - 1;
            }
            if name_lower[j] == needle_lower[i] && best_prev_idx != usize::MAX {
                let mut score = best_prev_score;
                let adjacent = dp[i - 1][j - 1];
                let (chosen_prev, step_score) = if adjacent != neg_inf {
                    let adj_total = adjacent + 22;
                    let jump_total = score
                        + if is_word_boundary(name_chars, j) {
                            26
                        } else {
                            2
                        }
                        - ((j - best_prev_idx - 1) as i32).min(24) * 2;
                    if adj_total >= jump_total {
                        (j - 1, adj_total)
                    } else {
                        (best_prev_idx, jump_total)
                    }
                } else {
                    score += if is_word_boundary(name_chars, j) {
                        26
                    } else {
                        2
                    };
                    score -= ((j - best_prev_idx - 1) as i32).min(24) * 2;
                    (best_prev_idx, score)
                };
                let case_bonus = if name_chars[j] == needle_chars[i] {
                    4
                } else {
                    0
                };
                dp[i][j] = step_score + case_bonus;
                prev[i][j] = chosen_prev;
            }
        }
    }

    let mut best_end = usize::MAX;
    let mut best_score = neg_inf;
    for (j, &val) in dp[m - 1].iter().enumerate().take(n).skip(m - 1) {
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
            cur = prev[i][cur];
        }
    }
    Some(indices)
}

fn is_word_boundary(chars: &[char], idx: usize) -> bool {
    if idx == 0 {
        return true;
    }
    let prev = chars[idx - 1];
    let curr = chars[idx];
    matches!(prev, '_' | '-' | '.' | '/' | ':')
        || (prev.is_ascii_lowercase() && curr.is_ascii_uppercase())
}

fn utf16_range(chars: &[char], start_char: usize, end_char: usize) -> SearchRange {
    let start: u32 = chars[..start_char]
        .iter()
        .map(|c| c.len_utf16() as u32)
        .sum();
    let len: u32 = chars[start_char..end_char]
        .iter()
        .map(|c| c.len_utf16() as u32)
        .sum();
    SearchRange {
        start,
        end: start + len,
    }
}

fn indices_to_utf16_ranges(chars: &[char], indices: &[usize]) -> Vec<SearchRange> {
    let mut offsets = Vec::with_capacity(chars.len() + 1);
    let mut acc = 0u32;
    for &ch in chars {
        offsets.push(acc);
        acc += ch.len_utf16() as u32;
    }
    offsets.push(acc);

    let mut ranges: Vec<SearchRange> = Vec::new();
    for &idx in indices {
        let start = offsets[idx];
        let end = offsets[idx + 1];
        if let Some(last) = ranges.last_mut()
            && last.end == start
        {
            last.end = end;
            continue;
        }
        ranges.push(SearchRange { start, end });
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
