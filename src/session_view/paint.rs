//! Owned rendering inputs shared by the engine and the AppKit surface.
//! No parser, PTY, or framework drawing commands cross this boundary.
use crate::terminal::{GridRun, SearchHit, WindowSnap};
use nsh_base::{TerminalColor, TerminalStyle};
use nsh_core::prelude::*;
use std::sync::Arc;

#[derive(Clone, PartialEq)]
pub(super) struct PaintConfig {
    pub cw: f32,
    pub lh: f32,
    pub family: String,
    pub size: f32,
    pub foreground: Hsla,
    pub background: Hsla,
    pub selection: Hsla,
    pub search: Hsla,
}
impl PaintConfig {
    pub fn colors(&self, style: TerminalStyle) -> (Hsla, Option<Hsla>) {
        let fg = style.fg.map(resolve_color).unwrap_or(self.foreground);
        let bg = style.bg.map(resolve_color);
        if style.inverse {
            (bg.unwrap_or(self.background), Some(fg))
        } else {
            (fg, bg)
        }
    }
}
/// Solid fill for one grid run. `None` means the terminal default shows through.
pub(super) fn run_background(span: &GridRun, cfg: &PaintConfig) -> Option<Hsla> {
    if span.selected {
        Some(cfg.selection)
    } else {
        cfg.colors(span.run.style).1
    }
}

/// Foreground and opaque background for IME preedit rendering while composing.
/// Uses the cursor cell's resolved colors (including SGR and inverse styles),
/// falling back to high-contrast colors if the cell is hidden or nearly same-color.
pub(in crate::session_view) fn composition_colors(
    snap: &WindowSnap,
    cfg: &PaintConfig,
) -> (Hsla, Hsla) {
    let Some((col, row)) = super::window::cursor_viewport_cell(snap) else {
        return (cfg.foreground, cfg.background);
    };
    let runs = snap
        .rows
        .get(row)
        .map(std::sync::Arc::as_ref)
        .unwrap_or(&[]);
    let col_idx = col as usize;
    let found = runs
        .iter()
        .find(|run| run.col <= col_idx && col_idx < run.col + run.cells)
        .or_else(|| {
            if snap.frame.cursor.wide_tail && col > 0 {
                let head = (col - 1) as usize;
                runs.iter()
                    .find(|run| run.col <= head && head < run.col + run.cells)
            } else {
                None
            }
        });
    let Some(run) = found else {
        return (cfg.foreground, cfg.background);
    };
    if run.selected {
        return (
            ensure_contrast(cfg.foreground, cfg.selection, cfg),
            cfg.selection,
        );
    }
    let (raw_fg, raw_bg) = cfg.colors(run.run.style);
    let bg = raw_bg.unwrap_or(cfg.background);
    let fg = if run.run.style.hidden {
        cfg.foreground
    } else {
        raw_fg
    };
    (ensure_contrast(fg, bg, cfg), bg)
}

fn luma(color: Hsla) -> f32 {
    let rgba = nsh_core::Rgba::from(color);
    0.2126 * rgba.r + 0.7152 * rgba.g + 0.0722 * rgba.b
}

fn ensure_contrast(fg: Hsla, bg: Hsla, cfg: &PaintConfig) -> Hsla {
    const MIN_LUMA_DELTA: f32 = 0.22;
    let bg_l = luma(bg);
    if (luma(fg) - bg_l).abs() >= MIN_LUMA_DELTA {
        return fg;
    }
    let fg_delta = (luma(cfg.foreground) - bg_l).abs();
    let bg_delta = (luma(cfg.background) - bg_l).abs();
    if fg_delta >= MIN_LUMA_DELTA && fg_delta >= bg_delta {
        cfg.foreground
    } else if bg_delta >= MIN_LUMA_DELTA {
        cfg.background
    } else if bg_l < 0.5 {
        nsh_core::color::rgb(0xffffff).into()
    } else {
        nsh_core::color::rgb(0x111111).into()
    }
}

pub(super) fn resolve_color(color: TerminalColor) -> Hsla {
    let (r, g, b) = match color {
        TerminalColor::Rgb(r, g, b) => (r, g, b),
        TerminalColor::Indexed(n) => {
            let c = crate::terminal::indexed_color(n);
            (c.r, c.g, c.b)
        }
    };
    nsh_core::color::rgb((r as u32) << 16 | (g as u32) << 8 | b as u32).into()
}

pub(super) struct Scene {
    pub snap: Arc<WindowSnap>,
    pub config: Arc<PaintConfig>,
    pub hits: Arc<Vec<SearchHit>>,
    pub current: usize,
}

/// Placement in points; shared with clipping tests and the native renderer.
pub(super) fn image_rect(
    snap: &WindowSnap,
    cfg: &PaintConfig,
    p: &termlevel_protocol::input::ImagePlacement,
) -> Option<[f64; 4]> {
    if p.source_width == 0 || p.source_height == 0 {
        return None;
    }
    let dx = cfg.cw / cfg.cw.round().max(1.0);
    let dy = cfg.lh / cfg.lh.round().max(1.0);
    let x = p.column as f32 * cfg.cw + p.offset_x as f32 * dx;
    let y = (p.row as f32 - snap.origin as f32) * cfg.lh + p.offset_y as f32 * dy;
    let w = p.width as f32 * dx;
    let h = p.height as f32 * dy;
    (x < snap.frame.cols as f32 * cfg.cw
        && y < snap.frame.rows as f32 * cfg.lh
        && x + w > 0.0
        && y + h > 0.0)
        .then_some([x as f64, y as f64, w as f64, h as f64])
}

/// Metadata only: no glyphs or paint operations. NSH's model/test agent can
/// still target visible terminal rows although pixels belong to our NSView.
pub(super) fn semantics(snap: &WindowSnap, cw: f32, lh: f32) -> Painter {
    let mut metadata = Painter::new();
    for (row, label) in snap.text.split('\n').enumerate() {
        if label.is_empty() {
            continue;
        }
        let width = snap.rows[row]
            .iter()
            .rev()
            .find(|span| !span.run.style.hidden && !span.run.text.trim().is_empty())
            .map_or(1, |span| span.col + span.cells);
        metadata = metadata.node(nsh_core::canvas::CanvasNode::new(
            Bounds {
                origin: Point::new(Points(0.0), Points(row as f32 * lh)),
                size: Size::new(Points(width as f32 * cw), Points(lh)),
            },
            AccessibilityRole::Text,
            label,
        ));
    }
    metadata
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{session_view::window::Window, terminal::GhosttyEmulator};
    use nsh_base::{TerminalColor, TerminalRun, TerminalSize, TerminalStyle};

    fn config() -> PaintConfig {
        PaintConfig {
            cw: 8.0,
            lh: 21.0,
            family: "Menlo".into(),
            size: 13.0,
            foreground: nsh_core::color::rgb(0xeeeeee).into(),
            background: nsh_core::color::rgb(0x18191b).into(),
            selection: nsh_core::color::rgb(0x0870e4).into(),
            search: nsh_core::color::rgb(0xffffff).into(),
        }
    }

    fn run(text: &str, style: TerminalStyle, selected: bool) -> GridRun {
        GridRun {
            col: 0,
            cells: text.chars().count(),
            selected,
            hyperlink: None,
            run: TerminalRun::new(text, style),
        }
    }

    #[test]
    fn run_background_uses_the_cell_color_unless_selected() {
        let cfg = config();
        let mut gray = TerminalStyle::default();
        gray.bg = Some(TerminalColor::Rgb(40, 42, 46));
        assert_eq!(
            run_background(&run(" ", gray, false), &cfg),
            Some(resolve_color(TerminalColor::Rgb(40, 42, 46)))
        );
        assert_eq!(
            run_background(&run(" ", TerminalStyle::default(), false), &cfg),
            None
        );
        assert_eq!(
            run_background(&run(" ", gray, true), &cfg),
            Some(cfg.selection)
        );
    }

    #[test]
    fn composition_colors_follow_cursor_cell_and_inverse_contrast() {
        let cfg = config();
        let mut emulator = GhosttyEmulator::new(TerminalSize::new(12, 1), 10);
        // Gray background with explicit red foreground, then leave cursor inside that run.
        emulator.feed(b"\x1b[38;2;220;80;80;48;2;40;42;46m> prompt    \x1b[4D");
        let snap = emulator.capture_snap(&mut Window::default());
        let (fg, bg) = composition_colors(&snap, &cfg);
        assert_eq!(
            nsh_core::Rgba::from(fg),
            nsh_core::Rgba::from(resolve_color(TerminalColor::Rgb(220, 80, 80)))
        );
        assert_eq!(
            nsh_core::Rgba::from(bg),
            nsh_core::Rgba::from(resolve_color(TerminalColor::Rgb(40, 42, 46)))
        );

        // Inverse cell swaps foreground and background for preedit contrast.
        let mut inverted = GhosttyEmulator::new(TerminalSize::new(12, 1), 10);
        inverted.feed(b"\x1b[7mhi  \x1b[2D");
        let inv_snap = inverted.capture_snap(&mut Window::default());
        let (inv_fg, inv_bg) = composition_colors(&inv_snap, &cfg);
        assert_eq!(
            nsh_core::Rgba::from(inv_fg),
            nsh_core::Rgba::from(cfg.background)
        );
        assert_eq!(
            nsh_core::Rgba::from(inv_bg),
            nsh_core::Rgba::from(cfg.foreground)
        );

        let mut plain = GhosttyEmulator::new(TerminalSize::new(12, 1), 10);
        plain.feed(b"hi");
        let snap = plain.capture_snap(&mut Window::default());
        let (plain_fg, plain_bg) = composition_colors(&snap, &cfg);
        assert_eq!(
            nsh_core::Rgba::from(plain_fg),
            nsh_core::Rgba::from(cfg.foreground)
        );
        assert_eq!(
            nsh_core::Rgba::from(plain_bg),
            nsh_core::Rgba::from(cfg.background)
        );

        // Same foreground and background (or SGR hidden) must fall back to readable contrast.
        let mut same = GhosttyEmulator::new(TerminalSize::new(12, 1), 10);
        same.feed(b"\x1b[38;2;53;53;54;48;2;53;53;54m    \x1b[2D");
        let same_snap = same.capture_snap(&mut Window::default());
        let (same_fg, same_bg) = composition_colors(&same_snap, &cfg);
        assert!((luma(same_fg) - luma(same_bg)).abs() >= 0.22);

        let mut hidden = GhosttyEmulator::new(TerminalSize::new(12, 1), 10);
        hidden.feed(b"\x1b[8;38;2;40;42;46;48;2;40;42;46msecret\x1b[2D");
        let hidden_snap = hidden.capture_snap(&mut Window::default());
        let (hidden_fg, hidden_bg) = composition_colors(&hidden_snap, &cfg);
        assert!((luma(hidden_fg) - luma(hidden_bg)).abs() >= 0.22);
    }
}
