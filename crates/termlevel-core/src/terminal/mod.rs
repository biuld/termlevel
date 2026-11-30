//! Ghostty C ABI adapter inside `termlevel-core`.
//! SessionManager owns the PTY; this adapter only owns terminal emulation state.

use crate::bridge::{ClipboardAdapter, ClipboardRouter};
use std::{
    cell::RefCell,
    collections::HashMap,
    ops::Range,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
pub use termlevel_ghostty_vt::Color as Rgb;
use termlevel_ghostty_vt::{
    Cell as GridCell, Colors, Frame, ImagePlacement, MouseShape, PasteSource, Pixels,
    ProgramStatusReport, ProgressReport, RenderState, SemanticPromptReport, StyleColor, Terminal,
    raw,
};
use termlevel_protocol::{
    DEFAULT_PALETTE, GridRun, ImageKey, TerminalColor, TerminalSize, TerminalStyle,
    delta::build_accessible_text,
    indexed_color,
    pb::{self, ImageData, SearchHit},
};

pub mod emulator;
pub mod grid;
pub mod output;
pub mod search;
pub mod window;

use grid::grid_runs_from;

static NEXT_FRAME_ID: AtomicU64 = AtomicU64::new(1);

fn next_frame_id() -> u64 {
    NEXT_FRAME_ID.fetch_add(1, Ordering::Relaxed)
}

#[derive(Debug)]
pub enum BackendEvent {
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

/// A complete display window with owned native data.
#[derive(Clone)]
pub struct WindowSnap {
    pub frame_id: u64,
    pub frame: Arc<Frame>,
    pub origin: usize,
    pub count: usize,
    pub alternate: bool,
    pub rows: Vec<Vec<GridRun>>,
    pub images: Vec<ImagePlacement>,
}

impl WindowSnap {
    pub fn accessible_text(&self) -> String {
        build_accessible_text(&self.rows, self.frame.cols as usize)
    }

    pub fn pb_cursor(&self) -> pb::CursorSnapshot {
        let c = self.frame.cursor;
        pb::CursorSnapshot {
            visible: c.visible,
            blinking: c.blinking,
            style: c.style,
            has_position: c.position.is_some(),
            col: c.position.map_or(0, |(col, _)| u32::from(col)),
            row: c.position.map_or(0, |(_, row)| u32::from(row)),
            color: self.frame.cursor_color.map(|rgb| pb::Rgb {
                r: u32::from(rgb.r),
                g: u32::from(rgb.g),
                b: u32::from(rgb.b),
            }),
            wide_tail: c.wide_tail,
            password_input: c.password_input,
        }
    }

    pub fn pb_images(&self) -> Vec<pb::ImagePlacement> {
        self.images
            .iter()
            .map(|p| pb::ImagePlacement {
                id: p.id,
                generation: p.generation,
                layer: p.layer,
                z: p.z,
                column: p.column,
                row: p.row,
                columns: p.columns,
                rows: p.rows,
                offset_x: p.offset_x,
                offset_y: p.offset_y,
                width: p.width,
                height: p.height,
                source_x: p.source_x,
                source_y: p.source_y,
                source_width: p.source_width,
                source_height: p.source_height,
            })
            .collect()
    }
}

/// Two-phase snapshot capture: owned memory without holding the emulator lock.
pub enum WindowCapture {
    Cached,
    Fresh(Box<WindowData>),
}

pub struct WindowData {
    frame_id: u64,
    frame: Arc<Frame>,
    origin: usize,
    count: usize,
    alternate: bool,
    history: Vec<Vec<GridCell>>,
    images: Vec<ImagePlacement>,
    colors: Colors,
    foreground: Rgb,
    background: Rgb,
}

impl WindowCapture {
    pub fn finish(self) -> Option<WindowSnap> {
        let data = match self {
            Self::Cached => return None,
            Self::Fresh(data) => data,
        };
        let WindowData {
            frame_id,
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
                        .map(|line| line.cells.as_ref())
                } else {
                    history.get(row - origin).map(Vec::as_slice)
                };
                cells
                    .map(|cells| grid_runs_from(cells, &colors, foreground, background))
                    .unwrap_or_default()
            })
            .collect();
        Some(WindowSnap {
            frame_id,
            frame,
            origin,
            count,
            alternate,
            rows,
            images,
        })
    }
}

pub(crate) struct State {
    pub(crate) terminal: Terminal,
    pub(crate) output: output::OutputState,
    pub(crate) renderer: RenderState,
    pub(crate) image_renderer: RenderState,
    pub(crate) frame: Option<(u64, Arc<Frame>)>,
    pub(crate) held_frame: Option<(usize, u64)>,
    pub(crate) image_store: HashMap<ImageKey, Arc<Pixels>>,
    pub(crate) colors: Colors,
    pub(crate) colors_dirty: bool,
    pub(crate) range: Range<usize>,
    pub(crate) size: TerminalSize,
    pub(crate) foreground: Rgb,
    pub(crate) background: Rgb,
    pub(crate) next_image_frame: Option<u64>,
    pub(crate) last_output: Instant,
    pub(crate) mouse_shape: MouseShape,
    pub(crate) errors: Vec<String>,
}

impl State {
    pub(crate) fn update(&mut self) -> Result<(), String> {
        let actual = self.terminal.retained_range().map_err(|e| e.to_string())?;
        self.apply_range(actual);
        Ok(())
    }

    pub(crate) fn apply_range(&mut self, actual: Range<usize>) {
        if let Some(held) = self.terminal.render_hold() {
            let history = held.total_rows.saturating_sub(held.frame.rows as usize);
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
            self.held_frame = None;
            self.colors_dirty = true;
        }
    }

    pub(crate) fn ensure_colors(&mut self) -> Result<(), String> {
        if self.colors_dirty {
            self.colors = self.terminal.colors().map_err(|e| e.to_string())?;
            self.colors_dirty = false;
        }
        Ok(())
    }

    pub(crate) fn held_frame_id(&mut self, frame: &Arc<Frame>) -> u64 {
        let ptr = Arc::as_ptr(frame) as usize;
        if let Some((prev_ptr, id)) = self.held_frame
            && prev_ptr == ptr
        {
            return id;
        }
        let id = next_frame_id();
        self.held_frame = Some((ptr, id));
        id
    }

    pub(crate) fn frame(&mut self) -> Result<(u64, Arc<Frame>), String> {
        if let Some(held) = self.terminal.render_hold() {
            let frame = held.frame.clone();
            let id = self.held_frame_id(&frame);
            return Ok((id, frame));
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
            self.frame = Some((next_frame_id(), frame));
        }
        let (id, frame) = self.frame.as_ref().unwrap();
        Ok((*id, frame.clone()))
    }

    pub(crate) fn cache_images(&mut self, images: &[ImagePlacement]) {
        if images.is_empty() {
            return;
        }
        if self.image_store.len() > 256 {
            self.image_store.clear();
        }
        for placement in images {
            let key = ImageKey {
                id: placement.id,
                generation: placement.generation,
            };
            self.image_store
                .entry(key)
                .or_insert_with(|| placement.pixels.clone());
        }
    }
}

/// All native state is serialized by `Session.emulator`.
pub struct GhosttyEmulator {
    pub(crate) state: RefCell<State>,
}

pub(crate) fn default_ghostty_palette() -> [Rgb; 256] {
    let mut table = [Rgb { r: 0, g: 0, b: 0 }; 256];
    for (dst, src) in table.iter_mut().zip(DEFAULT_PALETTE.iter()) {
        *dst = Rgb {
            r: src.r,
            g: src.g,
            b: src.b,
        };
    }
    table
}
