//! Ghostty C ABI behind both the real Rust session surface and explicit preview.
//! SessionManager owns the PTY; this adapter only owns terminal emulation state.
use nsh_base::{
    TerminalColor, TerminalCursor, TerminalEmulator, TerminalEmulatorEvent,
    TerminalEmulatorFactory, TerminalLine, TerminalModes, TerminalRun, TerminalSize, TerminalStyle,
};
use nsh_core::prelude::*;
use std::{
    cell::RefCell,
    ops::Range,
    sync::Arc,
    time::{Duration, Instant},
};
pub(crate) use termlevel_ghostty_vt::Color as Rgb;
use termlevel_ghostty_vt::{
    Cell as GridCell, Colors, Frame, MouseShape, PasteSource, ProgramStatusReport, ProgressReport,
    RenderState, SemanticPromptReport, StyleColor, Terminal, raw,
};

#[derive(Debug, Clone, PartialEq, Props)]
pub struct TerminalEngineProps {
    /// Workspace content using the Ghostty preview adapter.
    pub children: Prop<Children>,
}
/// Preview provider; creating a view never creates a process.
#[component]
pub fn TerminalEngine(props: TerminalEngineProps, _cx: Scope<NoEvent>) -> impl IntoElement {
    provide_context(TerminalEmulatorFactory::new(|size, scrollback| {
        Box::new(GhosttyEmulator::new(size, scrollback))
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
#[derive(Debug)]
pub(crate) enum BackendEvent {
    Title(String),
    Bell,
    Notification { title: String, body: String },
    Progress(ProgressReport),
    ProgramStatus(ProgramStatusReport),
    SemanticPrompt(SemanticPromptReport),
    WorkingDirectoryChanged(String),
    MouseShape(MouseShape),
    Reset,
    Reply(Vec<u8>),
    Error(String),
}
/// A complete display window. All native data is owned before the lock is released.
#[derive(Clone)]
pub(crate) struct WindowSnap {
    pub frame: Arc<Frame>,
    pub origin: usize,
    pub count: usize,
    pub alternate: bool,
    pub rows: Vec<Vec<GridRun>>,
    pub images: Vec<termlevel_ghostty_vt::ImagePlacement>,
    pub text: String,
}
impl PartialEq for WindowSnap {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.frame, &other.frame)
            && self.origin == other.origin
            && self.count == other.count
            && self.alternate == other.alternate
    }
}

/// Host-side second phase: only owned memory, no terminal or lock access.
pub(crate) enum WindowCapture {
    Cached(Arc<WindowSnap>),
    Fresh(Box<WindowData>),
}
pub(crate) struct WindowData {
    frame: Arc<Frame>,
    origin: usize,
    count: usize,
    alternate: bool,
    history: Vec<Vec<GridCell>>,
    images: Vec<termlevel_ghostty_vt::ImagePlacement>,
    colors: Colors,
    foreground: Rgb,
    background: Rgb,
}
impl WindowCapture {
    pub(crate) fn finish(self) -> Arc<WindowSnap> {
        let data = match self {
            Self::Cached(previous) => return previous,
            Self::Fresh(data) => data,
        };
        let WindowData {
            frame,
            origin,
            count,
            alternate,
            history,
            images,
            colors,
            foreground,
            background,
        } = *data;
        let active = count.saturating_sub(frame.rows as usize);
        let row_count = frame.rows as usize;
        let rows: Vec<_> = (origin..origin + row_count)
            .map(|row| {
                let cells = if row >= active {
                    frame
                        .lines
                        .get(row - active)
                        .map(|line| line.cells.as_slice())
                } else {
                    history.get(row - origin).map(Vec::as_slice)
                };
                cells
                    .map(|cells| grid_runs_from(cells, &colors, foreground, background))
                    .unwrap_or_default()
            })
            .collect();
        let mut text = String::with_capacity(row_count * (frame.cols as usize + 1));
        for (index, runs) in rows.iter().enumerate() {
            if index > 0 {
                text.push('\n');
            }
            let row_start = text.len();
            let mut col = 0;
            for span in runs {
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
        Arc::new(WindowSnap {
            frame,
            origin,
            count,
            alternate,
            rows,
            images,
            text,
        })
    }
}

struct State {
    terminal: Terminal,
    output: output::OutputState,
    renderer: RenderState,
    image_renderer: RenderState,
    frame: Option<Arc<Frame>>,
    colors: Colors,
    colors_dirty: bool,
    range: Range<usize>,
    size: TerminalSize,
    foreground: Rgb,
    background: Rgb,
    /// When the playing Kitty animation next needs a frame. `None` if idle.
    next_image_frame: Option<u64>,
    /// Last PTY activity, used by the render-hold watchdog. Active chunked
    /// transfers must not be committed just because their first byte is old.
    last_output: Instant,
    /// Last OSC 22 shape, used to publish only changes.
    mouse_shape: MouseShape,
    errors: Vec<String>,
}
impl State {
    fn update(&mut self) -> Result<(), String> {
        let actual = self.terminal.retained_range().map_err(|e| e.to_string())?;
        self.apply_range(actual);
        Ok(())
    }

    fn apply_range(&mut self, actual: Range<usize>) {
        if let Some(held) = self.terminal.render_hold() {
            let history = held.total_rows.saturating_sub(held.frame.rows as usize);
            // Output before the hold boundary may already have filled history
            // in this same chunk. Keep the frozen screen's logical window capped.
            self.range = self
                .range
                .start
                .max(held.total_rows.saturating_sub(actual.len()))
                .min(history)..held.total_rows;
            self.colors = Colors {
                foreground: held.frame.foreground,
                background: held.frame.background,
                palette: held.frame.palette,
            };
            self.colors_dirty = false;
        } else {
            self.range = actual;
            self.frame = None;
            self.colors_dirty = true;
        }
    }

    fn ensure_colors(&mut self) -> Result<(), String> {
        if self.colors_dirty {
            self.colors = self.terminal.colors().map_err(|e| e.to_string())?;
            self.colors_dirty = false;
        }
        Ok(())
    }

    fn frame(&mut self) -> Result<Arc<Frame>, String> {
        if let Some(held) = self.terminal.render_hold() {
            return Ok(held.frame.clone());
        }
        if self.frame.is_none() {
            let frame = Arc::new(
                self.renderer
                    .capture(&mut self.terminal)
                    .map_err(|e| e.to_string())?,
            );
            self.colors = Colors {
                foreground: frame.foreground,
                background: frame.background,
                palette: frame.palette,
            };
            self.colors_dirty = false;
            self.frame = Some(frame);
        }
        Ok(self.frame.as_ref().unwrap().clone())
    }
}
/// All native state is serialized by Session.emulator. RefCell only supports
/// NSH's immutable line()/cursor() trait while filling the Rust frame cache.
pub(crate) struct GhosttyEmulator {
    state: RefCell<State>,
}

const DEFAULT_PALETTE: [Rgb; 256] = {
    let mut table = [Rgb { r: 0, g: 0, b: 0 }; 256];
    let base: [u32; 16] = [
        0x000000, 0xcd3131, 0x0dbc79, 0xe5e510, 0x2472c8, 0xbc3fbc, 0x11a8cd, 0xe5e5e5, 0x666666,
        0xf14c4c, 0x23d18b, 0xf5f543, 0x3b8eea, 0xd670d6, 0x29b8db, 0xffffff,
    ];
    let mut i = 0;
    while i < 256 {
        let hex = if i < 16 {
            base[i]
        } else if i < 232 {
            let n = (i - 16) as u32;
            let r = n / 36;
            let g = n / 6 % 6;
            let b = n % 6;
            let lr = if r == 0 { 0 } else { 55 + r * 40 };
            let lg = if g == 0 { 0 } else { 55 + g * 40 };
            let lb = if b == 0 { 0 } else { 55 + b * 40 };
            (lr << 16) | (lg << 8) | lb
        } else {
            let v = 8 + (i as u32 - 232) * 10;
            (v << 16) | (v << 8) | v
        };
        table[i] = Rgb {
            r: (hex >> 16) as u8,
            g: (hex >> 8) as u8,
            b: hex as u8,
        };
        i += 1;
    }
    table
};

pub(crate) const fn indexed_color(index: u8) -> Rgb {
    DEFAULT_PALETTE[index as usize]
}

/// Default lines kept above the screen. Older lines drop off the top.
pub(crate) const SCROLLBACK_LIMIT: usize = 10_000;
/// Smallest scrollback the settings control can apply.
pub(crate) const SCROLLBACK_MIN: usize = 1_000;
/// Largest scrollback the settings control can apply.
pub(crate) const SCROLLBACK_MAX: usize = 100_000;
/// Settings changes the limit by this many lines.
pub(crate) const SCROLLBACK_STEP: usize = 1_000;

pub(crate) fn clamp_scrollback(lines: usize) -> usize {
    lines.clamp(SCROLLBACK_MIN, SCROLLBACK_MAX)
}

mod emulator;
mod grid;
use grid::grid_runs_from;
pub(crate) mod output;
mod search;
mod window;

#[cfg(test)]
mod palette_tests;
#[cfg(test)]
mod tests;
