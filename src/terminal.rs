//! Client-side viewport types and the deterministic preview `TerminalEngine`.

use crate::core_client::convert;
use nsh_base::{
    TerminalCursor, TerminalEmulator, TerminalEmulatorEvent, TerminalEmulatorFactory, TerminalLine,
    TerminalModes, TerminalRun, TerminalSize,
};
use nsh_core::prelude::*;
use std::sync::Arc;
use termlevel_core::{
    bridge::ClipboardRouter,
    terminal::{BackendEvent, GhosttyEmulator as CoreEmulator},
};
pub(crate) use termlevel_ghostty_vt::{Color as Rgb, Cursor, ImagePlacement};
pub(crate) use termlevel_protocol::{
    SCROLLBACK_MAX, SCROLLBACK_MIN, SCROLLBACK_STEP, indexed_color,
};

#[derive(Debug, Clone, PartialEq, Props)]
pub struct TerminalEngineProps {
    /// Workspace content using the Ghostty preview adapter.
    pub children: Prop<Children>,
}

/// Preview provider (`TERMLEVEL_PREVIEW=1`); creating a view never creates a process.
#[component]
pub fn TerminalEngine(props: TerminalEngineProps, _cx: Scope<NoEvent>) -> impl IntoElement {
    provide_context(TerminalEmulatorFactory::new(|size, scrollback| {
        Box::new(PreviewEmulator::new(size, scrollback))
    }));
    view().flex_1().child(props.children)
}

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
    pub rows: Vec<Vec<GridRun>>,
    pub images: Vec<ImagePlacement>,
    pub text: String,
}

impl PartialEq for WindowSnap {
    fn eq(&self, other: &Self) -> bool {
        self.frame_id == other.frame_id
            && self.origin == other.origin
            && self.count == other.count
            && self.alternate == other.alternate
    }
}

/// Thin adapter exposing `termlevel-core`'s `GhosttyEmulator` to NSH's preview trait
/// and local rendering/link unit tests.
pub(crate) struct PreviewEmulator {
    inner: CoreEmulator,
}

impl PreviewEmulator {
    pub(crate) fn new(size: TerminalSize, scrollback: usize) -> Self {
        let clipboard = Arc::new(ClipboardRouter::default());
        let wire_size = termlevel_protocol::TerminalSize::new(size.cols, size.rows);
        let inner = CoreEmulator::try_new(wire_size, scrollback, clipboard)
            .expect("create Ghostty preview emulator");
        Self { inner }
    }

    #[cfg(test)]
    pub(crate) fn begin_window(
        &self,
        window: &mut crate::session_view::window::Window,
        _user: bool,
        _previous: Option<&Arc<WindowSnap>>,
    ) -> Result<PreviewCapture, String> {
        Ok(PreviewCapture(self.capture_snap(window)))
    }

    #[cfg(test)]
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
        let rows = snap
            .rows
            .into_iter()
            .map(|row| row.into_iter().map(convert::to_grid_run).collect())
            .collect();
        Arc::new(WindowSnap {
            frame_id: snap.frame_id,
            frame: FrameMeta {
                cols: snap.frame.cols,
                rows: snap.frame.rows,
                cursor: snap.frame.cursor,
                cursor_color: snap.frame.cursor_color,
            },
            origin: snap.origin,
            count: snap.count,
            alternate: snap.alternate,
            rows,
            images: snap.images,
            text: snap.text,
        })
    }

    #[cfg(test)]
    pub(crate) fn encode_key(
        &mut self,
        event: &termlevel_ghostty_vt::KeyEvent<'_>,
    ) -> Result<Vec<u8>, String> {
        self.inner.encode_key(event)
    }
}

impl TerminalEmulator for PreviewEmulator {
    fn feed(&mut self, bytes: &[u8]) {
        self.inner.feed(bytes);
    }

    fn resize(&mut self, size: TerminalSize) {
        self.inner.resize_cells(
            termlevel_protocol::TerminalSize::new(size.cols, size.rows),
            0,
            0,
        );
    }

    fn line_count(&self) -> usize {
        self.inner.line_count()
    }

    fn line(&self, index: usize) -> TerminalLine {
        let mut runs: Vec<TerminalRun> = Vec::new();
        for wire in self.inner.grid_runs(index) {
            let span = convert::to_grid_run(wire);
            if let Some(last) = runs.last_mut()
                && last.style == span.run.style
            {
                last.text.push_str(&span.run.text);
            } else {
                runs.push(span.run);
            }
        }
        TerminalLine::new(runs)
    }

    fn cursor(&self) -> Option<TerminalCursor> {
        let mut window = crate::session_view::window::Window::default();
        let snap = self
            .inner
            .begin_window(&mut window, false, None)
            .ok()?
            .finish()?;
        if !snap.frame.cursor.visible {
            return None;
        }
        let (col, row) = snap.frame.cursor.position.unwrap_or_default();
        let mut cursor = TerminalCursor::default();
        cursor.col = col;
        cursor.row = row;
        Some(cursor)
    }

    fn take_events(&mut self) -> Vec<TerminalEmulatorEvent> {
        self.inner
            .backend_events()
            .into_iter()
            .filter_map(|event| match event {
                BackendEvent::Title(title) => Some(TerminalEmulatorEvent::Title(title)),
                BackendEvent::Bell => Some(TerminalEmulatorEvent::Bell),
                BackendEvent::Reset => Some(TerminalEmulatorEvent::Title(String::new())),
                BackendEvent::Reply(bytes) => Some(TerminalEmulatorEvent::Reply(bytes)),
                BackendEvent::Error(error) => {
                    eprintln!("Ghostty preview: {error}");
                    None
                }
                _ => None,
            })
            .collect()
    }

    fn modes(&self) -> TerminalModes {
        let mut modes = TerminalModes::default();
        modes.application_cursor = self.inner.dec_mode(1);
        modes.bracketed_paste = self.inner.dec_mode(2004);
        modes
    }
}

#[cfg(test)]
pub(crate) struct PreviewCapture(Arc<WindowSnap>);

#[cfg(test)]
impl PreviewCapture {
    pub(crate) fn finish(self) -> Arc<WindowSnap> {
        self.0
    }
}

#[cfg(test)]
pub(crate) type GhosttyEmulator = PreviewEmulator;
