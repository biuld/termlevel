//! Row-level dirty diff, scroll delta detection, frame-local style palette,
//! and accessible text reconstruction for `ViewportUpdate`.

use crate::{
    GridRun, TerminalColor, TerminalStyle,
    pb::{
        DirtyRow, FullRows, PackedRow, PackedRun, PackedStyle, PatchRows, viewport_update::Delta,
    },
};
use std::{
    collections::HashMap,
    hash::{DefaultHasher, Hash, Hasher},
    sync::Arc,
};

const COLOR_INDEXED_TAG: u32 = 1 << 24;
const COLOR_RGB_TAG: u32 = 2 << 24;

pub fn pack_color(color: Option<TerminalColor>) -> u32 {
    match color {
        None => 0,
        Some(TerminalColor::Indexed(n)) => COLOR_INDEXED_TAG | u32::from(n),
        Some(TerminalColor::Rgb(r, g, b)) => {
            COLOR_RGB_TAG | (u32::from(r) << 16) | (u32::from(g) << 8) | u32::from(b)
        }
    }
}

pub fn unpack_color(raw: u32) -> Option<TerminalColor> {
    match raw >> 24 {
        1 => Some(TerminalColor::Indexed((raw & 0xff) as u8)),
        2 => Some(TerminalColor::Rgb(
            ((raw >> 16) & 0xff) as u8,
            ((raw >> 8) & 0xff) as u8,
            (raw & 0xff) as u8,
        )),
        _ => None,
    }
}

pub fn pack_style(style: TerminalStyle) -> PackedStyle {
    let mut flags = 0u32;
    if style.bold {
        flags |= 1 << 0;
    }
    if style.dim {
        flags |= 1 << 1;
    }
    if style.italic {
        flags |= 1 << 2;
    }
    if style.underline {
        flags |= 1 << 3;
    }
    if style.strikethrough {
        flags |= 1 << 4;
    }
    if style.inverse {
        flags |= 1 << 5;
    }
    if style.hidden {
        flags |= 1 << 6;
    }
    PackedStyle {
        fg: pack_color(style.fg),
        bg: pack_color(style.bg),
        flags,
    }
}

pub fn unpack_style(packed: &PackedStyle) -> TerminalStyle {
    TerminalStyle {
        fg: unpack_color(packed.fg),
        bg: unpack_color(packed.bg),
        bold: packed.flags & (1 << 0) != 0,
        dim: packed.flags & (1 << 1) != 0,
        italic: packed.flags & (1 << 2) != 0,
        underline: packed.flags & (1 << 3) != 0,
        strikethrough: packed.flags & (1 << 4) != 0,
        inverse: packed.flags & (1 << 5) != 0,
        hidden: packed.flags & (1 << 6) != 0,
    }
}

fn row_hash(runs: &[GridRun]) -> u64 {
    let mut hasher = DefaultHasher::new();
    runs.hash(&mut hasher);
    hasher.finish()
}

struct StylePalette {
    entries: Vec<PackedStyle>,
    index: HashMap<TerminalStyle, u32>,
}

impl StylePalette {
    fn new() -> Self {
        Self {
            entries: Vec::new(),
            index: HashMap::new(),
        }
    }

    fn intern(&mut self, style: TerminalStyle) -> u32 {
        if let Some(&idx) = self.index.get(&style) {
            return idx;
        }
        let idx = self.entries.len() as u32;
        self.entries.push(pack_style(style));
        self.index.insert(style, idx);
        idx
    }

    fn pack_row(&mut self, runs: &[GridRun]) -> PackedRow {
        PackedRow {
            runs: runs
                .iter()
                .map(|r| PackedRun {
                    col: r.col as u32,
                    cells: r.cells as u32,
                    text: r.text.clone(),
                    style_index: self.intern(r.style),
                    selected: r.selected,
                    hyperlink: r.hyperlink.clone(),
                })
                .collect(),
        }
    }
}

/// Stateful per-stream viewport delta encoder (one per `WatchViewport` stream on the daemon).
#[derive(Default)]
pub struct ViewportDeltaEncoder {
    last_cols: u16,
    last_rows: u16,
    last_alternate: bool,
    last_hashes: Vec<u64>,
}

impl ViewportDeltaEncoder {
    pub fn reset(&mut self) {
        self.last_hashes.clear();
        self.last_cols = 0;
        self.last_rows = 0;
    }

    /// Encode the new viewport against the previous sent frame, producing either
    /// `FullRows` or a compact `PatchRows` (with optional `scroll_delta`).
    pub fn encode(
        &mut self,
        cols: u16,
        rows_count: u16,
        alternate: bool,
        rows: &[Vec<GridRun>],
    ) -> (Vec<PackedStyle>, Delta) {
        let hashes: Vec<u64> = rows.iter().map(|r| row_hash(r)).collect();
        let mut palette = StylePalette::new();

        let can_patch = !self.last_hashes.is_empty()
            && self.last_cols == cols
            && self.last_rows == rows_count
            && self.last_alternate == alternate
            && self.last_hashes.len() == hashes.len();

        let delta = if can_patch {
            let scroll = detect_scroll_delta(&self.last_hashes, &hashes);
            let dirty_indices = collect_dirty_rows(&self.last_hashes, &hashes, scroll);
            // Fall back to full frame when more than 65% of rows changed.
            if dirty_indices.len() * 100 > hashes.len().max(1) * 65 {
                Delta::Full(FullRows {
                    rows: rows.iter().map(|r| palette.pack_row(r)).collect(),
                })
            } else {
                let dirty = dirty_indices
                    .into_iter()
                    .map(|idx| DirtyRow {
                        row: idx as u32,
                        content: Some(palette.pack_row(&rows[idx])),
                    })
                    .collect();
                Delta::Patch(PatchRows {
                    scroll_delta: scroll,
                    dirty,
                })
            }
        } else {
            Delta::Full(FullRows {
                rows: rows.iter().map(|r| palette.pack_row(r)).collect(),
            })
        };

        self.last_cols = cols;
        self.last_rows = rows_count;
        self.last_alternate = alternate;
        self.last_hashes = hashes;
        (palette.entries, delta)
    }
}

/// Detect uniform vertical scroll between consecutive frames by comparing row hashes.
fn detect_scroll_delta(prev: &[u64], next: &[u64]) -> i32 {
    let n = prev.len();
    if n < 3 {
        return 0;
    }
    let max_shift = (n / 2).min(16);
    let mut best_shift = 0i32;
    let mut best_matches = prev.iter().zip(next.iter()).filter(|(a, b)| a == b).count();

    for shift in 1..=max_shift {
        // Positive scroll_delta: viewport moved down (rows shifted up by `shift`).
        let up_matches = prev[shift..]
            .iter()
            .zip(next[..n - shift].iter())
            .filter(|(a, b)| a == b)
            .count();
        if up_matches > best_matches {
            best_matches = up_matches;
            best_shift = shift as i32;
        }
        // Negative scroll_delta: viewport moved up (rows shifted down by `shift`).
        let down_matches = prev[..n - shift]
            .iter()
            .zip(next[shift..].iter())
            .filter(|(a, b)| a == b)
            .count();
        if down_matches > best_matches {
            best_matches = down_matches;
            best_shift = -(shift as i32);
        }
    }
    best_shift
}

fn collect_dirty_rows(prev: &[u64], next: &[u64], scroll: i32) -> Vec<usize> {
    let n = next.len();
    let mut dirty = Vec::new();
    for (idx, &hash) in next.iter().enumerate() {
        let src = idx as i64 + i64::from(scroll);
        let unchanged = src >= 0 && (src as usize) < n && prev[src as usize] == hash;
        if !unchanged {
            dirty.push(idx);
        }
    }
    dirty
}

/// Apply a `ViewportUpdate` delta onto a client's previous rows buffer.
#[must_use]
pub fn apply_delta(
    previous: &[Vec<GridRun>],
    rows_count: usize,
    styles: &[PackedStyle],
    delta: Option<&Delta>,
) -> Vec<Vec<GridRun>> {
    let unpacked_styles: Vec<TerminalStyle> = styles.iter().map(unpack_style).collect();
    let unpack_row = |packed: &PackedRow| -> Vec<GridRun> {
        packed
            .runs
            .iter()
            .map(|r| GridRun {
                col: r.col as usize,
                cells: r.cells as usize,
                text: r.text.clone(),
                style: unpacked_styles
                    .get(r.style_index as usize)
                    .copied()
                    .unwrap_or_default(),
                selected: r.selected,
                hyperlink: r.hyperlink.clone(),
            })
            .collect()
    };

    match delta {
        Some(Delta::Full(full)) => {
            let mut out: Vec<Vec<GridRun>> = full.rows.iter().map(unpack_row).collect();
            out.resize_with(rows_count, Vec::new);
            out
        }
        Some(Delta::Patch(patch)) => {
            let mut out = vec![Vec::new(); rows_count];
            let shift = patch.scroll_delta;
            for (dst, slot) in out.iter_mut().enumerate() {
                let src = dst as i64 + i64::from(shift);
                if src >= 0 && (src as usize) < previous.len() {
                    *slot = previous[src as usize].clone();
                }
            }
            for dirty in &patch.dirty {
                let idx = dirty.row as usize;
                if idx < out.len() {
                    out[idx] = dirty.content.as_ref().map(unpack_row).unwrap_or_default();
                }
            }
            out
        }
        None => {
            let mut out = previous.to_vec();
            out.resize_with(rows_count, Vec::new);
            out
        }
    }
}

/// Apply a `ViewportUpdate` delta directly into shared immutable row slices
/// (`Arc<[T]>`), reusing unchanged rows via `Arc::clone` with zero string copies.
#[must_use]
pub fn apply_delta_arc<T, F>(
    previous: &[Arc<[T]>],
    rows_count: usize,
    styles: &[PackedStyle],
    delta: Option<&Delta>,
    mut map_run: F,
) -> Vec<Arc<[T]>>
where
    F: FnMut(GridRun) -> T,
{
    let unpacked_styles: Vec<TerminalStyle> = styles.iter().map(unpack_style).collect();
    let empty_row: Arc<[T]> = Arc::from([]);
    let mut unpack_row = |packed: &PackedRow| -> Arc<[T]> {
        if packed.runs.is_empty() {
            return Arc::clone(&empty_row);
        }
        let runs: Vec<T> = packed
            .runs
            .iter()
            .map(|r| {
                map_run(GridRun {
                    col: r.col as usize,
                    cells: r.cells as usize,
                    text: r.text.clone(),
                    style: unpacked_styles
                        .get(r.style_index as usize)
                        .copied()
                        .unwrap_or_default(),
                    selected: r.selected,
                    hyperlink: r.hyperlink.clone(),
                })
            })
            .collect();
        Arc::from(runs)
    };

    match delta {
        Some(Delta::Full(full)) => {
            let mut out: Vec<Arc<[T]>> = full.rows.iter().map(&mut unpack_row).collect();
            out.resize_with(rows_count, || Arc::clone(&empty_row));
            out
        }
        Some(Delta::Patch(patch)) => {
            let mut out: Vec<Arc<[T]>> = (0..rows_count).map(|_| Arc::clone(&empty_row)).collect();
            let shift = patch.scroll_delta;
            for (dst, slot) in out.iter_mut().enumerate() {
                let src = dst as i64 + i64::from(shift);
                if src >= 0 && (src as usize) < previous.len() {
                    *slot = Arc::clone(&previous[src as usize]);
                }
            }
            for dirty in &patch.dirty {
                let idx = dirty.row as usize;
                if idx < out.len() {
                    out[idx] = dirty
                        .content
                        .as_ref()
                        .map(&mut unpack_row)
                        .unwrap_or_else(|| Arc::clone(&empty_row));
                }
            }
            out
        }
        None => {
            let mut out = previous.to_vec();
            out.resize_with(rows_count, || Arc::clone(&empty_row));
            out
        }
    }
}

/// Reconstruct accessible plain text from hydrated viewport rows (saves wire bandwidth).
pub fn build_accessible_text(rows: &[Vec<GridRun>], cols: usize) -> String {
    let mut text = String::with_capacity(rows.len() * (cols + 1));
    for (index, runs) in rows.iter().enumerate() {
        if index > 0 {
            text.push('\n');
        }
        let row_start = text.len();
        let mut col = 0;
        for span in runs {
            text.extend(std::iter::repeat_n(' ', span.col.saturating_sub(col)));
            if span.style.hidden {
                text.extend(std::iter::repeat_n(' ', span.cells));
            } else {
                text.push_str(&span.text);
            }
            col = span.col + span.cells;
        }
        let trimmed = text[row_start..].trim_end_matches(' ').len();
        text.truncate(row_start + trimmed);
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(text: &str) -> Vec<GridRun> {
        vec![GridRun {
            col: 0,
            cells: text.len(),
            text: text.to_owned(),
            style: TerminalStyle::default(),
            selected: false,
            hyperlink: None,
        }]
    }

    #[test]
    fn delta_encoder_detects_single_row_edit_and_scroll_up() {
        let mut encoder = ViewportDeltaEncoder::default();
        let frame1 = vec![row("line 0"), row("line 1"), row("line 2"), row("line 3")];
        let (styles1, delta1) = encoder.encode(80, 4, false, &frame1);
        assert!(matches!(delta1, Delta::Full(_)));
        let client1 = apply_delta(&[], 4, &styles1, Some(&delta1));
        assert_eq!(client1, frame1);

        // Single line edit sends only 1 dirty row.
        let mut frame2 = frame1.clone();
        frame2[3] = row("line 3 edited");
        let (styles2, delta2) = encoder.encode(80, 4, false, &frame2);
        match &delta2 {
            Delta::Patch(p) => {
                assert_eq!(p.scroll_delta, 0);
                assert_eq!(p.dirty.len(), 1);
                assert_eq!(p.dirty[0].row, 3);
            }
            _ => panic!("expected patch"),
        }
        let client2 = apply_delta(&client1, 4, &styles2, Some(&delta2));
        assert_eq!(client2, frame2);

        // Scroll up by 1 line sends scroll_delta=1 + only 1 bottom row.
        let frame3 = vec![
            row("line 1"),
            row("line 2"),
            row("line 3 edited"),
            row("line 4"),
        ];
        let (styles3, delta3) = encoder.encode(80, 4, false, &frame3);
        match &delta3 {
            Delta::Patch(p) => {
                assert_eq!(p.scroll_delta, 1);
                assert_eq!(p.dirty.len(), 1);
                assert_eq!(p.dirty[0].row, 3);
            }
            _ => panic!("expected scroll patch"),
        }
        let client3 = apply_delta(&client2, 4, &styles3, Some(&delta3));
        assert_eq!(client3, frame3);
        assert_eq!(
            build_accessible_text(&client3, 80),
            "line 1\nline 2\nline 3 edited\nline 4"
        );

        // Zero-copy Arc<[GridRun]> path must share pointers for unchanged and scrolled rows.
        let arc1 = apply_delta_arc(&[], 4, &styles1, Some(&delta1), |r| r);
        let arc2 = apply_delta_arc(&arc1, 4, &styles2, Some(&delta2), |r| r);
        assert!(Arc::ptr_eq(&arc1[0], &arc2[0]));
        assert!(Arc::ptr_eq(&arc1[1], &arc2[1]));
        assert!(Arc::ptr_eq(&arc1[2], &arc2[2]));
        assert!(!Arc::ptr_eq(&arc1[3], &arc2[3]));
        let arc3 = apply_delta_arc(&arc2, 4, &styles3, Some(&delta3), |r| r);
        assert!(Arc::ptr_eq(&arc2[1], &arc3[0]));
        assert!(Arc::ptr_eq(&arc2[2], &arc3[1]));
        assert!(Arc::ptr_eq(&arc2[3], &arc3[2]));
        assert!(!Arc::ptr_eq(&arc2[0], &arc3[3]));
    }
}
