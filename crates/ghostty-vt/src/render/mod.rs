use crate::{Error, Result, Terminal, check, graphics, handle, selection, sys};
use std::sync::{Arc, Weak};

mod types;
pub use types::{Cell, Color, Cursor, Frame, Row, Style, StyleColor};

handle!(
    State,
    sys::GhosttyRenderState,
    sys::ghostty_render_state_new,
    sys::ghostty_render_state_free
);
handle!(
    Rows,
    sys::GhosttyRenderStateRowIterator,
    sys::ghostty_render_state_row_iterator_new,
    sys::ghostty_render_state_row_iterator_free
);
handle!(
    Cells,
    sys::GhosttyRenderStateRowCells,
    sys::ghostty_render_state_row_cells_new,
    sys::ghostty_render_state_row_cells_free
);

/// Persistent native render snapshot. Use one per terminal. Capturing a different
/// terminal starts a fresh snapshot (including when an old address is reused).
/// Keeps reusable row/cell/image iterators to avoid per-frame native allocations.
pub struct RenderState {
    state: State,
    rows: Rows,
    cells: Cells,
    images: graphics::Images,
    owner: Weak<()>,
    hold_generation: u64,
    image_cache: std::collections::HashMap<(u32, u64), Arc<crate::Pixels>>,
}
// SAFETY: render snapshots and the default allocator have no thread affinity;
// all mutation is exclusive. No iterator or borrowed C row escapes this owner.
unsafe impl Send for RenderState {}

impl RenderState {
    pub fn new() -> Result<Self> {
        Ok(Self {
            state: State::new()?,
            rows: Rows::new()?,
            cells: Cells::new()?,
            images: graphics::Images::new()?,
            owner: Weak::new(),
            hold_generation: 0,
            image_cache: Default::default(),
        })
    }

    fn sync_owner(&mut self, terminal: &Terminal) -> Result<()> {
        let owner = Arc::downgrade(&terminal.identity);
        let generation = terminal.render_hold_generation();
        if !self.owner.ptr_eq(&owner) || self.hold_generation != generation {
            self.state = State::new()?;
            if !self.owner.ptr_eq(&owner) {
                self.image_cache.clear();
            }
            self.owner = owner;
            self.hold_generation = generation;
        }
        Ok(())
    }

    pub fn capture(&mut self, terminal: &mut Terminal) -> Result<Frame> {
        if let Some(held) = terminal.render_hold() {
            return Ok((*held.frame).clone());
        }
        self.sync_owner(terminal)?;
        // SAFETY: exclusive terminal and render state access for the snapshot.
        unsafe {
            self.capture_raw(
                terminal.handle.0,
                &mut terminal.events.get_mut().hold_generation,
            )
        }
    }

    /// Capture history images at an absolute native screen row, then restore
    /// the prior parser viewport even if rendering fails. Skips scrolling and
    /// cell reads entirely when the terminal has no Kitty graphics.
    pub fn images_at(
        &mut self,
        terminal: &mut Terminal,
        row: usize,
    ) -> Result<Vec<crate::ImagePlacement>> {
        if let Some(held) = terminal.render_hold() {
            return Ok(held.frame.images.clone());
        }
        // SAFETY: exclusive terminal borrow.
        if !unsafe { graphics::has_graphics(terminal.handle.0) }? {
            self.image_cache.clear();
            return Ok(Vec::new());
        }
        let mut scrollbar = sys::GhosttyTerminalScrollbar::default();
        check(unsafe {
            sys::ghostty_terminal_get(
                terminal.handle.0,
                sys::GHOSTTY_TERMINAL_DATA_SCROLLBAR,
                (&mut scrollbar as *mut sys::GhosttyTerminalScrollbar).cast(),
            )
        })?;
        let old = scrollbar.offset as usize;
        let scroll = |row| sys::GhosttyTerminalScrollViewport {
            tag: sys::GHOSTTY_TERMINAL_SCROLL_VIEWPORT_ROW,
            value: sys::GhosttyTerminalScrollViewportValue { row },
        };
        check(unsafe { sys::ghostty_terminal_scroll_viewport(terminal.handle.0, scroll(row)) })?;
        let result = (|| {
            self.sync_owner(terminal)?;
            check(unsafe { sys::ghostty_render_state_update(self.state.0, terminal.handle.0) })?;
            let images = unsafe {
                graphics::read_images(
                    self.state.0,
                    terminal.handle.0,
                    &mut self.images,
                    &mut self.image_cache,
                )
            }?;
            check(unsafe { sys::ghostty_render_state_clean(self.state.0) })?;
            Ok(images)
        })();
        let restore = if scrollbar.offset + scrollbar.len >= scrollbar.total {
            sys::GhosttyTerminalScrollViewport {
                tag: sys::GHOSTTY_TERMINAL_SCROLL_VIEWPORT_BOTTOM,
                value: Default::default(),
            }
        } else {
            scroll(old)
        };
        let restored =
            check(unsafe { sys::ghostty_terminal_scroll_viewport(terminal.handle.0, restore) });
        terminal.events.get_mut().hold_generation =
            terminal.events.get_mut().hold_generation.wrapping_add(1);
        restored?;
        result
    }

    /// Also used inside the synchronous render-hold callback, whose renderer
    /// is dedicated to a single terminal.
    pub(crate) unsafe fn capture_raw(
        &mut self,
        terminal: sys::GhosttyTerminal,
        generation: &mut u64,
    ) -> Result<Frame> {
        if self.hold_generation != *generation {
            self.state = State::new()?;
        }
        // SAFETY: caller owns serialized access to the live terminal.
        check(unsafe { sys::ghostty_render_state_update(self.state.0, terminal) })?;
        // Native updates consume terminal dirty flags. Other render-state
        // owners must rebuild before their next capture; this one stays warm.
        *generation = generation.wrapping_add(1);
        self.hold_generation = *generation;
        self.read_frame(terminal)
    }

    fn read_frame(&mut self, terminal: sys::GhosttyTerminal) -> Result<Frame> {
        let (mut cols, mut rows) = (0u16, 0u16);
        let mut dirty = sys::GHOSTTY_RENDER_STATE_DIRTY_FALSE;
        let mut cursor = sys::GhosttyRenderStateCursor {
            size: size_of::<sys::GhosttyRenderStateCursor>(),
            ..Default::default()
        };
        let mut colors = sys::GhosttyRenderStateColors {
            size: size_of::<sys::GhosttyRenderStateColors>(),
            ..Default::default()
        };
        // SAFETY: every key below is paired with the exact documented output type.
        unsafe {
            check(sys::ghostty_render_state_get(
                self.state.0,
                sys::GHOSTTY_RENDER_STATE_DATA_COLS,
                (&mut cols as *mut u16).cast(),
            ))?;
            check(sys::ghostty_render_state_get(
                self.state.0,
                sys::GHOSTTY_RENDER_STATE_DATA_ROWS,
                (&mut rows as *mut u16).cast(),
            ))?;
            check(sys::ghostty_render_state_get(
                self.state.0,
                sys::GHOSTTY_RENDER_STATE_DATA_DIRTY,
                (&mut dirty as *mut sys::GhosttyRenderStateDirty).cast(),
            ))?;
            check(sys::ghostty_render_state_get(
                self.state.0,
                sys::GHOSTTY_RENDER_STATE_DATA_CURSOR,
                (&mut cursor as *mut sys::GhosttyRenderStateCursor).cast(),
            ))?;
            check(sys::ghostty_render_state_get(
                self.state.0,
                sys::GHOSTTY_RENDER_STATE_DATA_COLORS,
                (&mut colors as *mut sys::GhosttyRenderStateColors).cast(),
            ))?;
            check(sys::ghostty_render_state_get(
                self.state.0,
                sys::GHOSTTY_RENDER_STATE_DATA_ROW_ITERATOR,
                (&mut self.rows.0 as *mut sys::GhosttyRenderStateRowIterator).cast(),
            ))?;
        }
        let mut lines = Vec::with_capacity(rows as usize);
        let mut stack_utf8 = [0u8; 64];
        // SAFETY: iter is bound to this state, which is not updated during traversal.
        while unsafe { sys::ghostty_render_state_row_iterator_next(self.rows.0) } {
            let mut y = 0i32;
            let mut id = sys::GhosttyRenderStateRowId::default();
            let mut row_dirty = false;
            // SAFETY: current row is selected; key/output types match headers.
            unsafe {
                check(sys::ghostty_render_state_row_get(
                    self.rows.0,
                    sys::GHOSTTY_RENDER_STATE_ROW_DATA_VIEWPORT_Y,
                    (&mut y as *mut i32).cast(),
                ))?;
                check(sys::ghostty_render_state_row_get(
                    self.rows.0,
                    sys::GHOSTTY_RENDER_STATE_ROW_DATA_ID,
                    (&mut id as *mut sys::GhosttyRenderStateRowId).cast(),
                ))?;
                check(sys::ghostty_render_state_row_get(
                    self.rows.0,
                    sys::GHOSTTY_RENDER_STATE_ROW_DATA_DIRTY,
                    (&mut row_dirty as *mut bool).cast(),
                ))?;
                check(sys::ghostty_render_state_row_get(
                    self.rows.0,
                    sys::GHOSTTY_RENDER_STATE_ROW_DATA_CELLS,
                    (&mut self.cells.0 as *mut sys::GhosttyRenderStateRowCells).cast(),
                ))?;
            }
            let mut row = Vec::with_capacity(cols as usize);
            // SAFETY: populated for the current row; no state update in this loop.
            while unsafe { sys::ghostty_render_state_row_cells_next(self.cells.0) } {
                let mut style = sys::GhosttyStyle::default();
                let mut selected = false;
                let mut raw_cell = 0;
                let mut wide = sys::GHOSTTY_CELL_WIDE_NARROW;
                // SAFETY: each typed destination matches its fixed key.
                unsafe {
                    check(sys::ghostty_render_state_row_cells_get(
                        self.cells.0,
                        sys::GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_STYLE,
                        (&mut style as *mut sys::GhosttyStyle).cast(),
                    ))?;
                    check(sys::ghostty_render_state_row_cells_get(
                        self.cells.0,
                        sys::GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_SELECTED,
                        (&mut selected as *mut bool).cast(),
                    ))?;
                    check(sys::ghostty_render_state_row_cells_get(
                        self.cells.0,
                        sys::GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_RAW,
                        (&mut raw_cell as *mut sys::GhosttyCell).cast(),
                    ))?;
                    check(sys::ghostty_cell_get(
                        raw_cell,
                        sys::GHOSTTY_CELL_DATA_WIDE,
                        (&mut wide as *mut sys::GhosttyCellWide).cast(),
                    ))?;
                }
                let text = read_cell_text(self.cells.0, &mut stack_utf8)?;
                let column =
                    u16::try_from(row.len()).map_err(|_| Error(sys::GHOSTTY_INVALID_VALUE))?;
                let mut has_link = false;
                // SAFETY: fixed bool key and a cell from this render state.
                check(unsafe {
                    sys::ghostty_cell_get(
                        raw_cell,
                        sys::GHOSTTY_CELL_DATA_HAS_HYPERLINK,
                        (&mut has_link as *mut bool).cast(),
                    )
                })?;
                let hyperlink = if has_link {
                    // SAFETY: terminal is exclusively borrowed for this frame.
                    unsafe {
                        selection::link_at(
                            terminal,
                            column,
                            y as usize,
                            sys::GHOSTTY_POINT_TAG_VIEWPORT,
                        )
                    }?
                } else {
                    None
                };
                row.push(Cell {
                    column,
                    text,
                    wide,
                    selected,
                    hyperlink,
                    style: Style::try_from(style)?.with_cell_background(raw_cell)?,
                });
            }
            lines.push(Row {
                viewport_y: y,
                id: id.bits,
                dirty: row_dirty,
                cells: row,
            });
        }
        let frame = Frame {
            cols,
            rows,
            dirty,
            cursor: Cursor {
                position: cursor
                    .viewport_has_value
                    .then_some((cursor.viewport_x, cursor.viewport_y)),
                visible: cursor.visible,
                blinking: cursor.blinking,
                wide_tail: cursor.wide_tail,
                password_input: cursor.password_input,
                style: cursor.visual_style,
            },
            foreground: colors.foreground.into(),
            background: colors.background.into(),
            cursor_color: if colors.cursor_has_value {
                Some(colors.cursor.into())
            } else {
                None
            },
            palette: colors.palette.map(Into::into),
            lines,
            // SAFETY: state and terminal are live, serialized, and not mutated
            // while image pixels and placement metadata are copied.
            images: unsafe {
                graphics::read_images(
                    self.state.0,
                    terminal,
                    &mut self.images,
                    &mut self.image_cache,
                )
            }?,
        };
        // SAFETY: all data has been copied successfully; no partial read is marked clean.
        check(unsafe { sys::ghostty_render_state_clean(self.state.0) })?;
        Ok(frame)
    }
}

/// Read cell UTF-8 graphemes in a single FFI call via a stack buffer, falling
/// back to a heap buffer only for exceptionally long grapheme clusters.
fn read_cell_text(cells: sys::GhosttyRenderStateRowCells, stack: &mut [u8; 64]) -> Result<String> {
    let mut buf = sys::GhosttyBuffer {
        ptr: stack.as_mut_ptr(),
        cap: stack.len(),
        len: 0,
    };
    // SAFETY: UTF8 key fills GhosttyBuffer synchronously without retaining it.
    let code = unsafe {
        sys::ghostty_render_state_row_cells_get(
            cells,
            sys::GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_UTF8,
            (&mut buf as *mut sys::GhosttyBuffer).cast(),
        )
    };
    if code == sys::GHOSTTY_SUCCESS {
        if buf.len == 0 {
            return Ok(String::new());
        }
        let slice = stack
            .get(..buf.len)
            .ok_or(Error(sys::GHOSTTY_INVALID_VALUE))?;
        let text = std::str::from_utf8(slice).map_err(|_| Error(sys::GHOSTTY_INVALID_VALUE))?;
        return Ok(text.to_owned());
    }
    if code != sys::GHOSTTY_OUT_OF_SPACE {
        check(code)?;
    }
    let mut bytes = vec![0u8; buf.len];
    let mut retry = sys::GhosttyBuffer {
        ptr: bytes.as_mut_ptr(),
        cap: bytes.len(),
        len: 0,
    };
    check(unsafe {
        sys::ghostty_render_state_row_cells_get(
            cells,
            sys::GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_UTF8,
            (&mut retry as *mut sys::GhosttyBuffer).cast(),
        )
    })?;
    if retry.len > bytes.len() {
        return Err(Error(sys::GHOSTTY_INVALID_VALUE));
    }
    bytes.truncate(retry.len);
    String::from_utf8(bytes).map_err(|_| Error(sys::GHOSTTY_INVALID_VALUE))
}
