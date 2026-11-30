//! Client-side viewport types rendered by `session_view` (zero VT/PTY deps in production).

use nsh_base::TerminalRun;
use std::sync::Arc;
pub(crate) use termlevel_protocol::{
    Rgb, SCROLLBACK_MAX, SCROLLBACK_MIN, SCROLLBACK_STEP, indexed_color,
    input::{Cursor, ImagePlacement},
};

#[derive(Clone, PartialEq)]
pub(crate) struct GridRun {
    pub col: usize,
    pub cells: usize,
    pub run: TerminalRun,
    pub selected: bool,
    pub hyperlink: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct SearchHit {
    pub line: usize,
    pub col: usize,
    pub cols: usize,
}

/// Compact frame header carried on each client `WindowSnap`.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct FrameMeta {
    pub cols: u16,
    pub rows: u16,
    pub cursor: Cursor,
    pub cursor_color: Option<Rgb>,
}

/// Complete owned viewport snapshot rendered by `session_view`.
#[derive(Clone)]
pub(crate) struct WindowSnap {
    pub frame_id: u64,
    pub frame: FrameMeta,
    pub origin: usize,
    pub count: usize,
    pub alternate: bool,
    pub rows: Vec<Arc<[GridRun]>>,
    pub images: Vec<ImagePlacement>,
    pub text: String,
}

/// Reconstructs accessible plain text directly from shared client `GridRun` rows.
pub(crate) fn build_accessible_text_rows(rows: &[Arc<[GridRun]>], cols: usize) -> String {
    let mut text = String::with_capacity(rows.len() * (cols + 1));
    for (index, runs) in rows.iter().enumerate() {
        if index > 0 {
            text.push('\n');
        }
        let row_start = text.len();
        let mut col = 0;
        for span in runs.iter() {
            text.extend(std::iter::repeat_n(' ', span.col.saturating_sub(col)));
            if span.run.style.hidden {
                text.extend(std::iter::repeat_n(' ', span.cells));
            } else {
                text.push_str(&span.run.text);
            }
            col = span.col + span.cells;
        }
        let trimmed = text[row_start..].trim_end_matches(' ').len();
        text.truncate(row_start + trimmed);
    }
    text
}

impl PartialEq for WindowSnap {
    fn eq(&self, other: &Self) -> bool {
        self.frame_id == other.frame_id
            && self.origin == other.origin
            && self.count == other.count
            && self.alternate == other.alternate
    }
}

#[cfg(test)]
pub(crate) use test_emulator::GhosttyEmulator;

#[cfg(test)]
mod test_emulator {
    use super::*;
    use crate::core_client::convert;
    use nsh_base::TerminalSize;
    use std::sync::Arc;
    use termlevel_core::{bridge::ClipboardRouter, terminal::GhosttyEmulator as CoreEmulator};
    use termlevel_protocol::input::{KeyEvent, Pixels};

    pub(crate) struct GhosttyEmulator {
        inner: CoreEmulator,
    }

    impl GhosttyEmulator {
        pub(crate) fn new(size: TerminalSize, scrollback: usize) -> Self {
            let clipboard = Arc::new(ClipboardRouter::default());
            let wire_size = termlevel_protocol::TerminalSize::new(size.cols, size.rows);
            let inner = CoreEmulator::try_new(wire_size, scrollback, clipboard)
                .expect("create Ghostty test emulator");
            Self { inner }
        }

        pub(crate) fn feed(&mut self, bytes: &[u8]) {
            self.inner.feed(bytes);
        }

        pub(crate) fn begin_window(
            &self,
            window: &mut crate::session_view::window::Window,
            _user: bool,
            _previous: Option<&Arc<WindowSnap>>,
        ) -> Result<TestCapture, String> {
            Ok(TestCapture(self.capture_snap(window)))
        }

        pub(crate) fn capture_snap(
            &self,
            window: &mut crate::session_view::window::Window,
        ) -> Arc<WindowSnap> {
            let snap = self
                .inner
                .begin_window(window, false, None)
                .unwrap()
                .finish()
                .unwrap();
            let text = snap.accessible_text();
            let rows = snap
                .rows
                .into_iter()
                .map(|row| {
                    Arc::from(
                        row.into_iter()
                            .map(convert::to_grid_run)
                            .collect::<Vec<_>>(),
                    )
                })
                .collect();
            let images = snap
                .images
                .into_iter()
                .map(|img| ImagePlacement {
                    id: img.id,
                    generation: img.generation,
                    layer: img.layer,
                    z: img.z,
                    column: img.column,
                    row: img.row,
                    columns: img.columns,
                    rows: img.rows,
                    offset_x: img.offset_x,
                    offset_y: img.offset_y,
                    width: img.width,
                    height: img.height,
                    source_x: img.source_x,
                    source_y: img.source_y,
                    source_width: img.source_width,
                    source_height: img.source_height,
                    pixels: Arc::new(Pixels {
                        width: img.pixels.width,
                        height: img.pixels.height,
                        rgba: img.pixels.rgba.clone(),
                    }),
                })
                .collect();
            Arc::new(WindowSnap {
                frame_id: snap.frame_id,
                frame: FrameMeta {
                    cols: snap.frame.cols,
                    rows: snap.frame.rows,
                    cursor: Cursor {
                        position: snap.frame.cursor.position,
                        visible: snap.frame.cursor.visible,
                        blinking: snap.frame.cursor.blinking,
                        wide_tail: snap.frame.cursor.wide_tail,
                        password_input: snap.frame.cursor.password_input,
                        style: snap.frame.cursor.style,
                    },
                    cursor_color: snap.frame.cursor_color.map(|c| Rgb {
                        r: c.r,
                        g: c.g,
                        b: c.b,
                    }),
                },
                origin: snap.origin,
                count: snap.count,
                alternate: snap.alternate,
                rows,
                images,
                text,
            })
        }

        pub(crate) fn encode_key(&mut self, event: &KeyEvent<'_>) -> Result<Vec<u8>, String> {
            let native = termlevel_ghostty_vt::KeyEvent {
                key: event.key,
                action: event.action,
                modifiers: event.modifiers,
                consumed_modifiers: event.consumed_modifiers,
                text: event.text,
                unshifted_codepoint: event.unshifted_codepoint,
                composing: event.composing,
            };
            self.inner.encode_key(&native)
        }
    }

    pub(crate) struct TestCapture(Arc<WindowSnap>);

    impl TestCapture {
        pub(crate) fn finish(self) -> Arc<WindowSnap> {
            self.0
        }
    }
}
