//! Terminal cursor geometry and style resolution, including double-width cells,
//! `wide_tail` alignment, and Block / Hollow / Underline / Bar presentation.

use super::{default_color, paint, window};
use crate::{
    session_view::SessionTerminalProps,
    terminal::{GridRun, Rgb, WindowSnap},
};
use nsh_base::{TerminalColor, theme};
use nsh_core::prelude::*;
use termlevel_protocol::input::raw::{
    GHOSTTY_CURSOR_STYLE_BAR, GHOSTTY_CURSOR_STYLE_BLOCK, GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW,
    GHOSTTY_CURSOR_STYLE_UNDERLINE, GhosttyCursorStyle,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum CursorShape {
    Block,
    Hollow,
    Underline,
    Bar,
}

impl CursorShape {
    pub(super) fn parse(name: Option<&str>) -> Option<Self> {
        match name?.trim().to_ascii_lowercase().as_str() {
            "block" => Some(Self::Block),
            "hollow" | "block-hollow" | "block_hollow" => Some(Self::Hollow),
            "underline" => Some(Self::Underline),
            "bar" => Some(Self::Bar),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct CursorLayout {
    pub col: u16,
    pub row: usize,
    pub cells: u16,
    pub shape: CursorShape,
    pub blinking: bool,
    pub color: Option<Rgb>,
}

/// Resolves the leftmost grid column and cell span covered by a cursor at `col`.
/// Merged ASCII runs remain 1 cell per character; non-ASCII wide graphemes keep
/// their full cell width whether the cursor rests on the head or the wide tail.
pub(super) fn cell_span(runs: &[GridRun], col: u16, wide_tail: bool) -> (u16, u16) {
    let target = col as usize;
    if let Some(run) = runs
        .iter()
        .find(|run| run.col <= target && target < run.col + run.cells)
    {
        if !run.run.text.is_ascii() && run.cells > 1 {
            return (run.col as u16, run.cells.min(u16::MAX as usize) as u16);
        }
        return (col, 1);
    }
    if wide_tail && col > 0 {
        let head = (col - 1) as usize;
        if let Some(run) = runs
            .iter()
            .find(|run| run.col <= head && head < run.col + run.cells)
            && !run.run.text.is_ascii()
            && run.cells > 1
        {
            return (run.col as u16, run.cells.min(u16::MAX as usize) as u16);
        }
        return (col - 1, 2);
    }
    (col, 1)
}

pub(super) fn resolve_shape(
    terminal_style: GhosttyCursorStyle,
    preferred: Option<CursorShape>,
    focused: bool,
) -> CursorShape {
    let base = match terminal_style {
        GHOSTTY_CURSOR_STYLE_BAR => CursorShape::Bar,
        GHOSTTY_CURSOR_STYLE_UNDERLINE => CursorShape::Underline,
        GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW => CursorShape::Hollow,
        GHOSTTY_CURSOR_STYLE_BLOCK => preferred.unwrap_or(CursorShape::Block),
        _ => preferred.unwrap_or(CursorShape::Block),
    };
    if !focused && base == CursorShape::Block {
        CursorShape::Hollow
    } else {
        base
    }
}

pub(super) fn resolve(
    snap: &WindowSnap,
    focused: bool,
    preferred: Option<CursorShape>,
) -> Option<CursorLayout> {
    let c = snap.frame.cursor;
    if !c.visible {
        return None;
    }
    let (col, row) = window::cursor_viewport_cell(snap)?;
    let runs = snap
        .rows
        .get(row)
        .map(std::sync::Arc::as_ref)
        .unwrap_or(&[]);
    let (start_col, cells) = cell_span(runs, col, c.wide_tail);
    let shape = resolve_shape(c.style, preferred, focused);
    Some(CursorLayout {
        col: start_col,
        row,
        cells,
        shape,
        blinking: c.blinking,
        color: snap.frame.cursor_color,
    })
}

pub(super) fn cursor_element(
    cursor: Memo<Option<CursorLayout>>,
    cursor_ref: ElementRef,
    cw: Memo<Points>,
    props: SessionTerminalProps,
    focus: Signal<bool>,
    blink: Signal<bool>,
) -> impl IntoElement + use<> {
    let color = move || {
        cursor
            .get()
            .and_then(|c| c.color)
            .map(|c| AdaptiveColor::from(paint::resolve_color(TerminalColor::Rgb(c.r, c.g, c.b))))
            .unwrap_or_else(|| default_color(props.default_foreground, theme().foreground))
    };
    when(
        move || cursor.get().is_some(),
        move || {
            let view = view()
                .element_ref(&cursor_ref)
                .absolute()
                .left(move || px(cursor.get().map_or(0.0, |c| c.col as f32 * cw.get().0)))
                .top(move || {
                    px(cursor.get().map_or(0.0, |c| {
                        let lh = props.line_height.get().0;
                        let base = c.row as f32 * lh;
                        if c.shape == CursorShape::Underline {
                            base + (lh - 2.0).max(0.0)
                        } else {
                            base
                        }
                    }))
                })
                .w(move || {
                    px(cursor.get().map_or(0.0, |c| match c.shape {
                        CursorShape::Bar => 2.0,
                        CursorShape::Block | CursorShape::Hollow | CursorShape::Underline => {
                            c.cells.max(1) as f32 * cw.get().0
                        }
                    }))
                })
                .h(move || {
                    px(cursor.get().map_or(0.0, |c| match c.shape {
                        CursorShape::Underline => 2.0,
                        CursorShape::Block | CursorShape::Hollow | CursorShape::Bar => {
                            props.line_height.get().0
                        }
                    }))
                })
                .bg(move || match cursor.get().map(|c| c.shape) {
                    Some(CursorShape::Hollow) | None => AdaptiveColor::TRANSPARENT,
                    Some(CursorShape::Block | CursorShape::Underline | CursorShape::Bar) => color(),
                })
                .border(move || match cursor.get().map(|c| c.shape) {
                    Some(CursorShape::Hollow) => px(1.5),
                    _ => px(0.0),
                })
                .border_color(move || match cursor.get().map(|c| c.shape) {
                    Some(CursorShape::Hollow) => color(),
                    _ => AdaptiveColor::TRANSPARENT,
                })
                .opacity(move || {
                    let Some(c) = cursor.get() else {
                        return 0.0_f32;
                    };
                    let focused = focus.get();
                    if c.blinking && focused && !blink.get() {
                        return 0.0_f32;
                    }
                    match c.shape {
                        CursorShape::Block => 0.45_f32,
                        CursorShape::Hollow => {
                            if focused {
                                0.9_f32
                            } else {
                                0.65_f32
                            }
                        }
                        CursorShape::Underline | CursorShape::Bar => {
                            if focused {
                                0.95_f32
                            } else {
                                0.55_f32
                            }
                        }
                    }
                })
                .pointer_events(PointerEvents::None);
            view.app_class(props.cursor_class)
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{session_view::window::Window, terminal::GhosttyEmulator};
    use nsh_base::TerminalSize;

    #[test]
    fn wide_character_cursor_spans_two_columns_for_head_and_tail() {
        let mut emulator = GhosttyEmulator::new(TerminalSize::new(20, 2), 0);
        // Write "hi中文" then move cursor back onto "文" (head at col 4, tail at col 5).
        emulator.feed("hi中文\x1b[1;5H".as_bytes());
        let snap = emulator.capture_snap(&mut Window::default());
        let head = resolve(&snap, true, None).expect("visible cursor on wide head");
        assert_eq!((head.col, head.row, head.cells), (4, 0, 2));
        assert_eq!(head.shape, CursorShape::Block);

        // Move cursor explicitly to the tail column (1-based col 6 -> 0-based col 5).
        emulator.feed(b"\x1b[1;6H");
        let tail_snap = emulator.capture_snap(&mut Window::default());
        let tail = resolve(&tail_snap, true, None).expect("visible cursor on wide tail");
        assert_eq!((tail.col, tail.row, tail.cells), (4, 0, 2));

        // Cursor inside a merged ASCII run stays 1 column wide.
        emulator.feed(b"\x1b[1;2H");
        let ascii_snap = emulator.capture_snap(&mut Window::default());
        let ascii = resolve(&ascii_snap, true, None).expect("visible cursor on ascii");
        assert_eq!((ascii.col, ascii.row, ascii.cells), (1, 0, 1));
    }

    #[test]
    fn block_hollow_underline_and_bar_styles_resolve_with_focus_and_preference() {
        assert_eq!(
            resolve_shape(GHOSTTY_CURSOR_STYLE_BLOCK, None, true),
            CursorShape::Block
        );
        // Unfocused block degrades to hollow so active pane stands out.
        assert_eq!(
            resolve_shape(GHOSTTY_CURSOR_STYLE_BLOCK, None, false),
            CursorShape::Hollow
        );
        assert_eq!(
            resolve_shape(GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW, None, true),
            CursorShape::Hollow
        );
        assert_eq!(
            resolve_shape(
                GHOSTTY_CURSOR_STYLE_BLOCK,
                Some(CursorShape::Underline),
                true
            ),
            CursorShape::Underline
        );
        assert_eq!(
            resolve_shape(GHOSTTY_CURSOR_STYLE_BLOCK, Some(CursorShape::Hollow), true),
            CursorShape::Hollow
        );
        // Explicit program DECSCUSR overrides default preference.
        assert_eq!(
            resolve_shape(GHOSTTY_CURSOR_STYLE_BAR, Some(CursorShape::Underline), true),
            CursorShape::Bar
        );
        assert_eq!(
            resolve_shape(
                GHOSTTY_CURSOR_STYLE_UNDERLINE,
                Some(CursorShape::Block),
                false
            ),
            CursorShape::Underline
        );
    }

    #[test]
    fn underline_cursor_on_wide_char_also_spans_two_columns() {
        let mut emulator = GhosttyEmulator::new(TerminalSize::new(20, 2), 0);
        // DECSCUSR 4 = steady underline, then place cursor on "好".
        emulator.feed("你好\x1b[4 q\x1b[1;3H".as_bytes());
        let snap = emulator.capture_snap(&mut Window::default());
        let layout = resolve(&snap, true, None).expect("underline cursor");
        assert_eq!(layout.shape, CursorShape::Underline);
        assert_eq!((layout.col, layout.row, layout.cells), (2, 0, 2));
    }
}
