//! Native CoreText preedit layout, candidate-rect calculation, and drawing.
//!
//! Renders IME marked text directly on `TermlevelTerminalSurface` at exact grid
//! coordinates with guaranteed foreground/background contrast, multi-line
//! wrapping, underline decoration, and caret placement.

use super::{FLIPPED_TEXT_MATRIX, Renderer, fill, pixel_rect, rect, set_color};
use crate::session_view::{
    paint::{self, Scene},
    window,
};
use objc2_core_foundation::CGRect;
use objc2_core_graphics::CGContext;
use unicode_width::UnicodeWidthChar;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::session_view::platform::macos) struct Preedit {
    pub text: String,
    /// Selection range `(location, length)` in UTF-16 code units.
    pub selected_utf16: (usize, usize),
    /// Viewport `(col, row)` captured when the hardware cursor was visible.
    pub anchor: Option<(u16, usize)>,
}

impl Preedit {
    pub(in crate::session_view::platform::macos) fn utf16_len(&self) -> usize {
        self.text.encode_utf16().count()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct LineSpec {
    row: usize,
    col: usize,
    text: String,
    utf16_start: usize,
    utf16_end: usize,
}

/// Resolves the viewport `(col, row)` anchor for IME preedit and candidate placement.
pub(in crate::session_view::platform::macos) fn anchor_cell(
    snap: &crate::terminal::WindowSnap,
    preedit: Option<&Preedit>,
) -> (u16, usize) {
    let cols = snap.frame.cols.max(1);
    let rows = snap.frame.rows.max(1) as usize;
    let (raw_col, raw_row) = snap.frame.cursor.position.unwrap_or_default();
    let logical = window::pinned_origin(snap.count, rows) + raw_row as usize;
    let live_row = logical.saturating_sub(snap.origin).min(rows - 1);
    let live_col = raw_col.min(cols - 1);
    if snap.frame.cursor.visible {
        return (live_col, live_row);
    }
    if let Some((ac, ar)) = preedit.and_then(|p| p.anchor)
        && ac < cols
        && ar < rows
    {
        return (ac, ar);
    }
    (live_col, live_row)
}

fn split_lines(
    text: &str,
    start_col: u16,
    start_row: usize,
    cols: u16,
    rows: u16,
) -> Vec<LineSpec> {
    if text.is_empty() {
        return Vec::new();
    }
    let grid_cols = cols.max(1) as usize;
    let grid_rows = rows.max(1) as usize;
    let start_col = (start_col as usize).min(grid_cols - 1);
    let start_row = start_row.min(grid_rows - 1);

    // Bottom row cannot wrap downward: keep a single line and shift left if needed.
    if start_row + 1 >= grid_rows {
        let cells: usize = text
            .chars()
            .map(|c| UnicodeWidthChar::width(c).unwrap_or(1).max(1))
            .sum::<usize>()
            .saturating_add(1);
        let col = if start_col + cells <= grid_cols {
            start_col
        } else {
            grid_cols.saturating_sub(cells)
        };
        return vec![LineSpec {
            row: start_row,
            col,
            text: text.to_owned(),
            utf16_start: 0,
            utf16_end: text.encode_utf16().count(),
        }];
    }

    let mut out = Vec::new();
    let mut row = start_row;
    let mut col = start_col;
    let mut used = 0usize;
    let mut seg_byte = 0usize;
    let mut seg_utf16 = 0usize;
    let mut utf16 = 0usize;

    for (byte_idx, ch) in text.char_indices() {
        let w = UnicodeWidthChar::width(ch).unwrap_or(1).max(1);
        let avail = grid_cols.saturating_sub(col);
        if used > 0 && used + w > avail && row + 1 < grid_rows {
            out.push(LineSpec {
                row,
                col,
                text: text[seg_byte..byte_idx].to_owned(),
                utf16_start: seg_utf16,
                utf16_end: utf16,
            });
            row += 1;
            col = 0;
            used = 0;
            seg_byte = byte_idx;
            seg_utf16 = utf16;
        }
        used += w;
        utf16 += ch.len_utf16();
    }

    out.push(LineSpec {
        row,
        col,
        text: text[seg_byte..].to_owned(),
        utf16_start: seg_utf16,
        utf16_end: utf16,
    });
    out
}

fn line_frame(
    col: usize,
    row: usize,
    advance: f64,
    cw: f64,
    lh: f64,
    grid_w: f64,
) -> (f64, f64, f64) {
    let raw_x = col as f64 * cw;
    let y = row as f64 * lh;
    let needed = (advance.ceil() + 3.0).max(cw);
    let (x, w) = if raw_x + needed <= grid_w {
        (raw_x, needed)
    } else {
        let shifted = (grid_w - needed).max(0.0);
        (shifted, needed.min(grid_w))
    };
    (x, y, w.max(1.0))
}

impl Renderer {
    pub(super) fn draw_preedit(&mut self, context: &CGContext, scene: &Scene, preedit: &Preedit) {
        if preedit.text.is_empty() {
            return;
        }
        let cfg = &*scene.config;
        let snap = &scene.snap;
        let cw = cfg.cw as f64;
        let lh = cfg.lh as f64;
        let grid_w = snap.frame.cols as f64 * cw;
        if cw <= 0.0 || lh <= 0.0 || grid_w <= 0.0 {
            return;
        }

        let (anchor_col, anchor_row) = anchor_cell(snap, Some(preedit));
        let lines = split_lines(
            &preedit.text,
            anchor_col,
            anchor_row,
            snap.frame.cols,
            snap.frame.rows,
        );
        if lines.is_empty() {
            return;
        }

        let (fg, bg) = paint::composition_colors(snap, cfg);
        let underline_color = cfg.selection;
        let sel_start = preedit.selected_utf16.0;
        let sel_end = sel_start.saturating_add(preedit.selected_utf16.1);
        let caret_utf16 = sel_end.min(preedit.utf16_len());
        let c = Some(context);

        let mut cache = self.cache.borrow_mut();
        cache.sync_font(cfg);
        CGContext::set_text_matrix(c, FLIPPED_TEXT_MATRIX);

        for (idx, line) in lines.iter().enumerate() {
            let shaped = cache.shape(cfg, &line.text, false, false);
            let (x, y, w) = line_frame(line.col, line.row, shaped.advance, cw, lh, grid_w);
            let box_rect = rect(x, y, w, lh);

            // Solid opaque background so underlying terminal cells never bleed through.
            CGContext::save_g_state(c);
            CGContext::set_should_antialias(c, false);
            fill(context, bg, 1.0, pixel_rect(context, box_rect));
            CGContext::restore_g_state(c);

            // Highlight active clause selection when selection length > 0.
            if sel_end > sel_start && sel_start < line.utf16_end && sel_end > line.utf16_start {
                let local_a = sel_start.saturating_sub(line.utf16_start) as isize;
                let local_b = (sel_end.min(line.utf16_end) - line.utf16_start) as isize;
                // SAFETY: immutable CTLine and valid local UTF-16 indices.
                let xa = unsafe {
                    shaped
                        .line
                        .offset_for_string_index(local_a, std::ptr::null_mut())
                };
                let xb = unsafe {
                    shaped
                        .line
                        .offset_for_string_index(local_b, std::ptr::null_mut())
                };
                let (lo, hi) = if xa <= xb { (xa, xb) } else { (xb, xa) };
                let hl_x = (x + lo).clamp(x, x + w);
                let hl_w = (hi - lo).clamp(0.0, (x + w) - hl_x);
                if hl_w > 0.5 {
                    fill(context, underline_color, 0.24, rect(hl_x, y, hl_w, lh));
                }
            }

            // Draw CoreText preedit glyphs on the terminal's shared baseline.
            CGContext::save_g_state(c);
            CGContext::clip_to_rect(c, box_rect);
            set_color(context, fg, 1.0);
            CGContext::set_text_position(c, x, y + lh / 2.0 + shaped.baseline);
            // SAFETY: immutable CTLine and live AppKit CGContext.
            unsafe {
                shaped.line.draw(context);
            }
            CGContext::restore_g_state(c);

            // Crisp preedit underline along the bottom of the line.
            let ul_h = 2.0_f64.min(lh);
            fill(
                context,
                underline_color,
                0.95,
                rect(x, y + lh - ul_h, w, ul_h),
            );

            // Caret bar on the line containing the selection end.
            let is_last = idx + 1 == lines.len();
            let caret_in_line = (caret_utf16 >= line.utf16_start && caret_utf16 < line.utf16_end)
                || (is_last && caret_utf16 == line.utf16_end);
            if caret_in_line {
                let local = (caret_utf16 - line.utf16_start) as isize;
                // SAFETY: immutable CTLine and valid UTF-16 index within line.
                let dx = unsafe {
                    shaped
                        .line
                        .offset_for_string_index(local, std::ptr::null_mut())
                };
                let caret_x = (x + dx).clamp(x, (x + w - 2.0).max(x));
                fill(
                    context,
                    fg,
                    0.95,
                    rect(caret_x, y + 1.0, 2.0, (lh - 2.0).max(1.0)),
                );
            }
        }
    }

    /// Returns the character or cursor rectangle in flipped surface coordinates
    /// for `NSTextInputClient::firstRectForCharacterRange:actualRange:`.
    pub(in crate::session_view::platform::macos) fn preedit_character_rect(
        &mut self,
        scene: &Scene,
        preedit: Option<&Preedit>,
        char_index_utf16: usize,
    ) -> CGRect {
        let cfg = &*scene.config;
        let snap = &scene.snap;
        let cw = (cfg.cw as f64).max(1.0);
        let lh = (cfg.lh as f64).max(1.0);
        let grid_w = (snap.frame.cols.max(1) as f64) * cw;
        let (anchor_col, anchor_row) = anchor_cell(snap, preedit);

        let Some(preedit) = preedit.filter(|p| !p.text.is_empty()) else {
            return rect(anchor_col as f64 * cw, anchor_row as f64 * lh, cw, lh);
        };
        let lines = split_lines(
            &preedit.text,
            anchor_col,
            anchor_row,
            snap.frame.cols,
            snap.frame.rows,
        );
        let clamped_idx = char_index_utf16.min(preedit.utf16_len());
        let line = lines
            .iter()
            .find(|l| clamped_idx >= l.utf16_start && clamped_idx < l.utf16_end)
            .or_else(|| lines.last());
        let Some(line) = line else {
            return rect(anchor_col as f64 * cw, anchor_row as f64 * lh, cw, lh);
        };

        let mut cache = self.cache.borrow_mut();
        cache.sync_font(cfg);
        let shaped = cache.shape(cfg, &line.text, false, false);
        let (x, y, w) = line_frame(line.col, line.row, shaped.advance, cw, lh, grid_w);
        let local = clamped_idx.saturating_sub(line.utf16_start) as isize;
        // SAFETY: immutable CTLine and clamped UTF-16 index.
        let dx = unsafe {
            shaped
                .line
                .offset_for_string_index(local, std::ptr::null_mut())
        };
        let cx = (x + dx).clamp(x, (x + w - 1.0).max(x));
        rect(cx, y, (x + w - cx).max(cw).min(grid_w), lh)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{session_view::window::Window, terminal::GhosttyEmulator};
    use nsh_base::TerminalSize;

    #[test]
    fn split_lines_wraps_across_rows_and_shifts_on_bottom_row() {
        let single = split_lines("g g g", 2, 3, 80, 24);
        assert_eq!(single.len(), 1);
        assert_eq!((single[0].row, single[0].col), (3, 2));

        // Near right margin on non-bottom row wraps to next row col 0.
        let wrapped = split_lines("zhongwen", 76, 5, 80, 24);
        assert_eq!(wrapped.len(), 2);
        assert_eq!(
            (wrapped[0].row, wrapped[0].col, wrapped[0].text.as_str()),
            (5, 76, "zhon")
        );
        assert_eq!(
            (wrapped[1].row, wrapped[1].col, wrapped[1].text.as_str()),
            (6, 0, "gwen")
        );
        assert_eq!((wrapped[0].utf16_start, wrapped[0].utf16_end), (0, 4));
        assert_eq!((wrapped[1].utf16_start, wrapped[1].utf16_end), (4, 8));

        // On bottom row, shifts left instead of overflowing off-screen.
        let bottom = split_lines("zhongwen", 76, 23, 80, 24);
        assert_eq!(bottom.len(), 1);
        assert_eq!((bottom[0].row, bottom[0].col), (23, 71));
    }

    #[test]
    fn anchor_cell_holds_visible_anchor_when_tui_hides_cursor_mid_redraw() {
        let mut emu = GhosttyEmulator::new(TerminalSize::new(20, 5), 0);
        // Move to bottom-left and hide cursor (DECTCEM off).
        emu.feed(b"\x1b[5;1H\x1b[?25l");
        let snap = emu.capture_snap(&mut Window::default());
        assert!(!snap.frame.cursor.visible);

        let preedit = Preedit {
            text: "ggg".into(),
            selected_utf16: (3, 0),
            anchor: Some((2, 1)),
        };
        assert_eq!(anchor_cell(&snap, Some(&preedit)), (2, 1));

        // Without prior anchor, falls back to the terminal cursor position.
        let no_anchor = Preedit {
            text: "ggg".into(),
            selected_utf16: (3, 0),
            anchor: None,
        };
        assert_eq!(anchor_cell(&snap, Some(&no_anchor)), (0, 4));
    }
}
