//! Optimal DP subsequence alignment and UTF-16 range conversion for path scoring.

use super::super::super::types::SearchRange;
use super::{PathChar, Segment, TIER_ACRONYM};

const MAX_GAP_PENALTY_STEPS: usize = 14;

/// Optimal DP subsequence alignment inside one segment with an O(n) feasibility
/// gate so non-matching paths exit immediately with zero DP allocations.
pub(super) fn best_segment_subsequence(
    chars: &[PathChar],
    seg: Segment,
    needle: &[char],
) -> Option<(i32, Vec<usize>)> {
    let m = needle.len();
    let n = seg.end - seg.start;
    if m < 2 || m > n || n > 128 {
        return None;
    }

    // Fast linear feasibility check before allocating any DP buffer.
    let mut qi = 0usize;
    for pc in &chars[seg.start..seg.end] {
        if pc.lower == needle[qi] {
            qi += 1;
            if qi == m {
                break;
            }
        }
    }
    if qi < m {
        return None;
    }

    let neg_inf = i32::MIN / 4;
    let mut dp = vec![neg_inf; m * n];
    let mut prev = vec![usize::MAX; m * n];

    for (j, slot) in dp.iter_mut().enumerate().take(n) {
        let idx = seg.start + j;
        if chars[idx].lower == needle[0] {
            let boundary = j == 0 || is_boundary(chars, idx);
            let mut s = if j == 0 {
                36
            } else if boundary {
                26
            } else {
                0
            };
            s -= (j as i32).min(16);
            *slot = s;
        }
    }

    for (i, &target_ch) in needle.iter().enumerate().take(m).skip(1) {
        let prev_row = (i - 1) * n;
        let cur_row = i * n;
        let mut best_far_score = neg_inf;
        let mut best_far_k = usize::MAX;
        for j in i..n {
            if j > MAX_GAP_PENALTY_STEPS + 1 {
                let far_k = j - MAX_GAP_PENALTY_STEPS - 2;
                let far_val = dp[prev_row + far_k];
                if far_val > best_far_score {
                    best_far_score = far_val;
                    best_far_k = far_k;
                }
            }
            let idx = seg.start + j;
            if chars[idx].lower != target_ch {
                continue;
            }
            let boundary = is_boundary(chars, idx);
            let mut chosen_score = neg_inf;
            let mut chosen_k = usize::MAX;

            // Consecutive transition.
            let adj = dp[prev_row + j - 1];
            if adj > neg_inf {
                chosen_score = adj + 22 + if boundary { 12 } else { 0 };
                chosen_k = j - 1;
            }
            // Exact gap-aware non-consecutive transition across near window and capped far tail.
            let jump_bonus = if boundary { 20 } else { -8 };
            let near_start = j.saturating_sub(MAX_GAP_PENALTY_STEPS + 1).max(i - 1);
            for k in near_start..j.saturating_sub(1) {
                let val = dp[prev_row + k];
                if val <= neg_inf {
                    continue;
                }
                let gap = ((j - k - 1) as i32).min(MAX_GAP_PENALTY_STEPS as i32);
                let jump = val + jump_bonus - gap * 2;
                if jump > chosen_score {
                    chosen_score = jump;
                    chosen_k = k;
                }
            }
            if best_far_k != usize::MAX {
                let jump = best_far_score + jump_bonus - (MAX_GAP_PENALTY_STEPS as i32) * 2;
                if jump > chosen_score {
                    chosen_score = jump;
                    chosen_k = best_far_k;
                }
            }

            dp[cur_row + j] = chosen_score;
            prev[cur_row + j] = chosen_k;
        }
    }

    let last_row = (m - 1) * n;
    let (best_end, &best_raw) = dp[last_row..last_row + n]
        .iter()
        .enumerate()
        .max_by_key(|&(_, s)| s)?;
    if best_raw <= neg_inf / 2 {
        return None;
    }

    let mut positions = vec![0usize; m];
    let mut cur = best_end;
    for i in (0..m).rev() {
        positions[i] = seg.start + cur;
        cur = prev[i * n + cur];
        if i > 0 && cur == usize::MAX {
            return None;
        }
    }

    // Quality gate: reject scattered non-boundary noise.
    let mut anchored = 0usize;
    for (idx_in_q, &pos) in positions.iter().enumerate() {
        let on_boundary = pos == seg.start || is_boundary(chars, pos);
        let consecutive = idx_in_q > 0 && pos == positions[idx_in_q - 1] + 1;
        if on_boundary || consecutive {
            anchored += 1;
        }
    }
    if m <= 3 {
        if anchored < m {
            return None;
        }
    } else {
        let span = positions[m - 1] - positions[0] + 1;
        if anchored * 10 < m * 7 || span > m * 3 + 2 {
            return None;
        }
    }

    let score =
        (TIER_ACRONYM + best_raw.clamp(-40, 110) - ((n as i32) / 3).min(30)).max(TIER_ACRONYM - 30);
    Some((score, positions))
}

pub(super) fn is_boundary(chars: &[PathChar], idx: usize) -> bool {
    if idx == 0 {
        return true;
    }
    let prev = chars[idx - 1].raw;
    let curr = chars[idx].raw;
    matches!(prev, '/' | '_' | '-' | '.' | ' ') || (prev.is_lowercase() && curr.is_uppercase())
}

pub(super) fn to_utf16_ranges(chars: &[PathChar], matched: &[usize]) -> Vec<SearchRange> {
    let mut sorted = matched.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    let mut ranges: Vec<SearchRange> = Vec::new();
    for idx in sorted {
        let pc = chars[idx];
        if let Some(last) = ranges.last_mut()
            && last.end >= pc.utf16_start
        {
            last.end = last.end.max(pc.utf16_end);
        } else {
            ranges.push(SearchRange {
                start: pc.utf16_start,
                end: pc.utf16_end,
            });
        }
    }
    ranges
}
