//! Differential ANSI/VT100 renderer for `ViewportUpdate` frames.
//!
//! Tracks the last rendered `Arc<[GridRun]>` rows so unchanged rows are skipped
//! via O(1) `Arc::ptr_eq`, wraps updates in DEC mode 2026 synchronized output
//! to avoid flicker, and restores SGR styles, truecolor/256-color palettes,
//! OSC 8 hyperlinks, and DECSCUSR cursor shape/visibility.

use std::{fmt::Write as _, sync::Arc};
use termlevel_protocol::{
    GridRun, TerminalColor, TerminalStyle,
    delta::apply_delta_arc,
    input::raw::{
        GHOSTTY_CURSOR_STYLE_BAR, GHOSTTY_CURSOR_STYLE_BLOCK, GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW,
        GHOSTTY_CURSOR_STYLE_UNDERLINE,
    },
    pb::{CursorSnapshot, ViewportUpdate},
};

pub struct AnsiRenderer {
    rows: Vec<Arc<[GridRun]>>,
    last_rendered_rows: Vec<Arc<[GridRun]>>,
    last_tty_cols: u16,
    last_tty_rows: u16,
    last_cursor_shape: Option<u8>,
    last_cursor_visible: Option<bool>,
    last_title: String,
    initialized: bool,
}

impl AnsiRenderer {
    pub fn new() -> Self {
        Self {
            rows: Vec::new(),
            last_rendered_rows: Vec::new(),
            last_tty_cols: 0,
            last_tty_rows: 0,
            last_cursor_shape: None,
            last_cursor_visible: None,
            last_title: String::new(),
            initialized: false,
        }
    }

    /// Forces a full redraw on the next `render` call (e.g., after host resize).
    pub fn invalidate(&mut self) {
        self.last_rendered_rows.clear();
        self.initialized = false;
    }

    /// Emits an OSC 2 terminal title update if `title` changed.
    pub fn render_title(&mut self, title: &str, out: &mut String) {
        let clean: String = title
            .chars()
            .filter(|c| !c.is_control())
            .take(128)
            .collect();
        if clean.is_empty() || clean == self.last_title {
            return;
        }
        self.last_title = clean;
        let _ = write!(out, "\x1b]2;{}\x1b\\", self.last_title);
    }

    /// Applies `update` to the cached grid and writes the minimal ANSI diff
    /// into `out`. Returns `true` if any bytes were emitted.
    pub fn render(
        &mut self,
        update: &ViewportUpdate,
        tty_cols: u16,
        tty_rows: u16,
        out: &mut String,
    ) -> bool {
        let frame_rows = update.rows as usize;
        let next_rows = apply_delta_arc(
            &self.rows,
            frame_rows,
            &update.styles,
            update.delta.as_ref(),
            |r| r,
        );
        self.rows = next_rows;

        if update.render_held {
            return false;
        }

        let size_changed =
            !self.initialized || self.last_tty_cols != tty_cols || self.last_tty_rows != tty_rows;
        self.last_tty_cols = tty_cols;
        self.last_tty_rows = tty_rows;
        self.initialized = true;

        let visible_rows = frame_rows.min(tty_rows as usize);
        let max_cols = tty_cols as usize;

        let start_len = out.len();
        // Begin synchronized output (DEC mode 2026) and temporarily hide cursor while painting.
        out.push_str("\x1b[?2026h\x1b[?25l");

        if size_changed {
            out.push_str("\x1b[0m\x1b[2J");
        }

        let mut active_style: Option<TerminalStyle> = None;
        let mut active_link: Option<&str> = None;

        for row_idx in 0..visible_rows {
            let row = &self.rows[row_idx];
            let unchanged = !size_changed
                && self
                    .last_rendered_rows
                    .get(row_idx)
                    .is_some_and(|prev| Arc::ptr_eq(prev, row));
            if unchanged {
                continue;
            }
            render_row(
                row_idx,
                row,
                max_cols,
                &mut active_style,
                &mut active_link,
                out,
            );
        }

        // Clear any trailing host rows below a smaller session viewport on resize/shrink.
        if size_changed && visible_rows < tty_rows as usize {
            reset_link_and_style(&mut active_style, &mut active_link, out);
            for row_idx in visible_rows..(tty_rows as usize) {
                let _ = write!(out, "\x1b[{};1H\x1b[K", row_idx + 1);
            }
        }

        reset_link_and_style(&mut active_style, &mut active_link, out);

        // Apply cursor position, shape, and visibility.
        render_cursor(
            update.cursor.as_ref(),
            max_cols,
            visible_rows,
            &mut self.last_cursor_shape,
            &mut self.last_cursor_visible,
            out,
        );

        // End synchronized output.
        out.push_str("\x1b[?2026l");

        self.last_rendered_rows = self.rows[..visible_rows].to_vec();
        out.len() > start_len
    }
}

fn reset_link_and_style(
    active_style: &mut Option<TerminalStyle>,
    active_link: &mut Option<&str>,
    out: &mut String,
) {
    if active_link.is_some() {
        out.push_str("\x1b]8;;\x1b\\");
        *active_link = None;
    }
    if active_style.is_some() {
        out.push_str("\x1b[0m");
        *active_style = None;
    }
}

fn render_row<'a>(
    row_idx: usize,
    runs: &'a [GridRun],
    max_cols: usize,
    active_style: &mut Option<TerminalStyle>,
    active_link: &mut Option<&'a str>,
    out: &mut String,
) {
    // Move to start of row and clear it with default style.
    reset_link_and_style(active_style, active_link, out);
    let _ = write!(out, "\x1b[{};1H\x1b[K", row_idx + 1);

    let mut cur_col = 0usize;
    for run in runs {
        if run.col >= max_cols || run.cells == 0 {
            continue;
        }
        if run.col > cur_col {
            reset_link_and_style(active_style, active_link, out);
            let _ = write!(out, "\x1b[{};{}H", row_idx + 1, run.col + 1);
            cur_col = run.col;
        }
        // Skip runs that would overflow the host terminal width.
        if cur_col.saturating_add(run.cells) > max_cols {
            break;
        }

        let effective_style = if run.selected {
            TerminalStyle {
                inverse: !run.style.inverse,
                ..run.style
            }
        } else {
            run.style
        };

        if *active_style != Some(effective_style) {
            write_sgr(effective_style, out);
            *active_style = Some(effective_style);
        }

        let target_link = run.hyperlink.as_deref();
        if *active_link != target_link {
            match target_link {
                Some(url) if !url.chars().any(char::is_control) => {
                    let _ = write!(out, "\x1b]8;;{url}\x1b\\");
                    *active_link = Some(url);
                }
                _ => {
                    if active_link.is_some() {
                        out.push_str("\x1b]8;;\x1b\\");
                        *active_link = None;
                    }
                }
            }
        }

        out.push_str(&run.text);
        cur_col = run.col.saturating_add(run.cells);
    }
}

fn write_sgr(style: TerminalStyle, out: &mut String) {
    out.push_str("\x1b[0");
    if style.bold {
        out.push_str(";1");
    }
    if style.dim {
        out.push_str(";2");
    }
    if style.italic {
        out.push_str(";3");
    }
    if style.underline {
        out.push_str(";4");
    }
    if style.inverse {
        out.push_str(";7");
    }
    if style.hidden {
        out.push_str(";8");
    }
    if style.strikethrough {
        out.push_str(";9");
    }
    if let Some(fg) = style.fg {
        match fg {
            TerminalColor::Indexed(n) => {
                let _ = write!(out, ";38;5;{n}");
            }
            TerminalColor::Rgb(r, g, b) => {
                let _ = write!(out, ";38;2;{r};{g};{b}");
            }
        }
    }
    if let Some(bg) = style.bg {
        match bg {
            TerminalColor::Indexed(n) => {
                let _ = write!(out, ";48;5;{n}");
            }
            TerminalColor::Rgb(r, g, b) => {
                let _ = write!(out, ";48;2;{r};{g};{b}");
            }
        }
    }
    out.push('m');
}

fn render_cursor(
    cursor: Option<&CursorSnapshot>,
    max_cols: usize,
    visible_rows: usize,
    last_shape: &mut Option<u8>,
    last_visible: &mut Option<bool>,
    out: &mut String,
) {
    let Some(c) = cursor else {
        *last_visible = Some(false);
        return;
    };
    let show = c.visible
        && c.has_position
        && (c.row as usize) < visible_rows
        && (c.col as usize) < max_cols;
    if show {
        let shape = decscusr_code(c.style, c.blinking);
        if *last_shape != Some(shape) {
            let _ = write!(out, "\x1b[{shape} q");
            *last_shape = Some(shape);
        }
        let _ = write!(out, "\x1b[{};{}H\x1b[?25h", c.row + 1, c.col + 1);
    }
    *last_visible = Some(show);
}

fn decscusr_code(style: u32, blinking: bool) -> u8 {
    match style {
        GHOSTTY_CURSOR_STYLE_BAR => {
            if blinking {
                5
            } else {
                6
            }
        }
        GHOSTTY_CURSOR_STYLE_UNDERLINE => {
            if blinking {
                3
            } else {
                4
            }
        }
        GHOSTTY_CURSOR_STYLE_BLOCK | GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW => {
            if blinking {
                1
            } else {
                2
            }
        }
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use termlevel_protocol::{
        delta::pack_style,
        pb::{DirtyRow, FullRows, PackedRow, PackedRun, PatchRows, viewport_update::Delta},
    };

    #[test]
    fn renders_full_frame_with_styles_hyperlinks_and_cursor_then_skips_unchanged_rows() {
        let mut renderer = AnsiRenderer::new();
        let style = TerminalStyle {
            fg: Some(TerminalColor::Rgb(255, 128, 0)),
            bg: Some(TerminalColor::Indexed(236)),
            bold: true,
            underline: true,
            ..Default::default()
        };
        let update1 = ViewportUpdate {
            seq: 1,
            cols: 40,
            rows: 2,
            cursor: Some(CursorSnapshot {
                visible: true,
                blinking: false,
                style: GHOSTTY_CURSOR_STYLE_BAR,
                has_position: true,
                col: 5,
                row: 0,
                ..Default::default()
            }),
            styles: vec![pack_style(style)],
            delta: Some(Delta::Full(FullRows {
                rows: vec![
                    PackedRow {
                        runs: vec![PackedRun {
                            col: 0,
                            cells: 5,
                            text: "hello".into(),
                            style_index: 0,
                            selected: false,
                            hyperlink: Some("https://example.com".into()),
                        }],
                    },
                    PackedRow {
                        runs: vec![PackedRun {
                            col: 2,
                            cells: 5,
                            text: "world".into(),
                            style_index: 0,
                            selected: false,
                            hyperlink: None,
                        }],
                    },
                ],
            })),
            ..Default::default()
        };

        let mut out1 = String::new();
        assert!(renderer.render(&update1, 40, 2, &mut out1));
        assert!(out1.contains("\x1b[?2026h"));
        assert!(out1.contains("\x1b[0;1;4;38;2;255;128;0;48;5;236m"));
        assert!(out1.contains("\x1b]8;;https://example.com\x1b\\hello"));
        assert!(out1.contains("\x1b[2;3H"));
        assert!(out1.contains("world"));
        assert!(out1.contains("\x1b[6 q"));
        assert!(out1.contains("\x1b[1;6H\x1b[?25h"));
        assert!(out1.ends_with("\x1b[?2026l"));

        // Patch only row 1; row 0 must NOT be redrawn because its Arc is unchanged.
        let update2 = ViewportUpdate {
            seq: 2,
            cols: 40,
            rows: 2,
            cursor: Some(CursorSnapshot {
                visible: true,
                blinking: false,
                style: GHOSTTY_CURSOR_STYLE_BAR,
                has_position: true,
                col: 7,
                row: 1,
                ..Default::default()
            }),
            styles: vec![pack_style(TerminalStyle::default())],
            delta: Some(Delta::Patch(PatchRows {
                scroll_delta: 0,
                dirty: vec![DirtyRow {
                    row: 1,
                    content: Some(PackedRow {
                        runs: vec![PackedRun {
                            col: 0,
                            cells: 7,
                            text: "updated".into(),
                            style_index: 0,
                            selected: false,
                            hyperlink: None,
                        }],
                    }),
                }],
            })),
            ..Default::default()
        };

        let mut out2 = String::new();
        assert!(renderer.render(&update2, 40, 2, &mut out2));
        assert!(!out2.contains("hello"), "unchanged row 0 should be skipped");
        assert!(out2.contains("updated"));
        assert!(out2.contains("\x1b[2;8H\x1b[?25h"));
    }

    #[test]
    fn skips_painting_while_render_held() {
        let mut renderer = AnsiRenderer::new();
        let update = ViewportUpdate {
            seq: 1,
            cols: 20,
            rows: 1,
            render_held: true,
            ..Default::default()
        };
        let mut out = String::new();
        assert!(!renderer.render(&update, 20, 1, &mut out));
        assert!(out.is_empty());
    }
}
