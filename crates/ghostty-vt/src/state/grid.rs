use super::*;

impl Terminal {
    /// Read one row anywhere in active-screen history. For active rendering use
    /// RenderState; this path is intended for infrequent historical row access.
    pub fn screen_row(&mut self, row: usize) -> Result<Vec<Cell>> {
        let row = u32::try_from(row).map_err(|_| Error(sys::GHOSTTY_INVALID_VALUE))?;
        let (cols, _) = self.size()?;
        let mut cells = Vec::with_capacity(cols as usize);
        for column in 0..cols {
            let point = sys::GhosttyPoint {
                tag: sys::GHOSTTY_POINT_TAG_SCREEN,
                value: sys::GhosttyPointValue {
                    coordinate: sys::GhosttyPointCoordinate { x: column, y: row },
                },
            };
            let mut reference = sys::GhosttyGridRef::default();
            let mut raw_cell = 0;
            let mut wide = sys::GHOSTTY_CELL_WIDE_NARROW;
            let mut style = sys::GhosttyStyle::default();
            let mut stack = [0u32; 16];
            let mut count = 0;
            // SAFETY: ref is resolved from this live terminal and used before
            // any mutation. All keys and destination types match their headers.
            let code = unsafe {
                check(sys::ghostty_terminal_grid_ref(
                    self.handle.0,
                    point,
                    &mut reference,
                ))?;
                check(sys::ghostty_grid_ref_cell(&reference, &mut raw_cell))?;
                check(sys::ghostty_cell_get(
                    raw_cell,
                    sys::GHOSTTY_CELL_DATA_WIDE,
                    (&mut wide as *mut sys::GhosttyCellWide).cast(),
                ))?;
                check(sys::ghostty_grid_ref_style(&reference, &mut style))?;
                sys::ghostty_grid_ref_graphemes(
                    &reference,
                    stack.as_mut_ptr(),
                    stack.len(),
                    &mut count,
                )
            };
            let codepoints = if code == sys::GHOSTTY_OUT_OF_SPACE {
                let mut values = vec![0u32; count];
                // SAFETY: exact required capacity; ref remains valid.
                check(unsafe {
                    sys::ghostty_grid_ref_graphemes(
                        &reference,
                        values.as_mut_ptr(),
                        values.len(),
                        &mut count,
                    )
                })?;
                values.truncate(count);
                values
            } else {
                check(code)?;
                stack[..count].to_vec()
            };
            let text: String = codepoints
                .into_iter()
                .map(|c| char::from_u32(c).unwrap_or(char::REPLACEMENT_CHARACTER))
                .collect();
            let hyperlink = unsafe {
                crate::selection::link_at(
                    self.handle.0,
                    column,
                    row as usize,
                    sys::GHOSTTY_POINT_TAG_SCREEN,
                )
            }?;
            let selected = if let Some(selection) = self.selection()? {
                let mut value = false;
                check(unsafe {
                    sys::ghostty_terminal_selection_contains(
                        self.handle.0,
                        &selection,
                        point,
                        &mut value,
                    )
                })?;
                value
            } else {
                false
            };
            cells.push(Cell {
                column,
                text,
                wide,
                style: Style::try_from(style)?.with_cell_background(raw_cell)?,
                selected,
                hyperlink,
            });
        }
        Ok(cells)
    }
}

pub struct SearchTextRow {
    pub wrapped: bool,
    pub continued: bool,
    pub cells: Vec<(u16, u16, String)>,
}

impl Terminal {
    /// A host-owned, screen-specific anchor addressed by an opaque key.
    pub fn track_search_point(&mut self, key: u64, column: u16, row: usize) -> Result<()> {
        let point = screen_point(column, row)?;
        if let Some(reference) = self.retention.search_points.get(&key) {
            // SAFETY: this slot was allocated by this terminal.
            return check(unsafe {
                sys::ghostty_tracked_grid_ref_set(reference.0, self.handle.0, point)
            });
        }
        let mut reference = ptr::null_mut();
        // SAFETY: the owned reference is stored in this terminal's retention state.
        check(unsafe {
            sys::ghostty_terminal_grid_ref_track(self.handle.0, point, &mut reference)
        })?;
        self.retention.search_points.insert(key, Tracked(reference));
        Ok(())
    }

    pub fn search_point(&self, key: u64) -> Result<Option<(u16, usize)>> {
        let Some(reference) = self.retention.search_points.get(&key) else {
            return Ok(None);
        };
        let mut point = sys::GhosttyPointCoordinate::default();
        // SAFETY: the live tracked reference belongs to this terminal.
        let code = unsafe {
            sys::ghostty_tracked_grid_ref_point(
                reference.0,
                sys::GHOSTTY_POINT_TAG_SCREEN,
                &mut point,
            )
        };
        if code == sys::GHOSTTY_NO_VALUE {
            return Ok(None);
        }
        check(code)?;
        Ok(Some((point.x, point.y as usize)))
    }

    pub fn forget_search_point(&mut self, key: u64) {
        self.retention.search_points.remove(&key);
    }

    /// Read visible graphemes and cell positions, without style or link payloads.
    /// The wrap flags join only adjacent physical rows of the same logical line.
    pub fn screen_search_row(&self, row: usize) -> Result<SearchTextRow> {
        let (cols, _) = self.size()?;
        let mut reference = sys::GhosttyGridRef::default();
        let mut native_row = 0;
        let mut wrapped = false;
        let mut continuation = false;
        // SAFETY: a reference is used only before the next terminal mutation.
        unsafe {
            check(sys::ghostty_terminal_grid_ref(
                self.handle.0,
                screen_point(0, row)?,
                &mut reference,
            ))?;
            check(sys::ghostty_grid_ref_row(&reference, &mut native_row))?;
            check(sys::ghostty_row_get(
                native_row,
                sys::GHOSTTY_ROW_DATA_WRAP,
                (&mut wrapped as *mut bool).cast(),
            ))?;
            check(sys::ghostty_row_get(
                native_row,
                sys::GHOSTTY_ROW_DATA_WRAP_CONTINUATION,
                (&mut continuation as *mut bool).cast(),
            ))?;
        }
        let mut text = Vec::with_capacity(cols as usize);
        for column in 0..cols {
            let mut raw_cell = 0;
            let mut wide = sys::GHOSTTY_CELL_WIDE_NARROW;
            let mut style = sys::GhosttyStyle::default();
            let mut points = [0u32; 32];
            let mut count = 0;
            // SAFETY: references and all output buffers use their documented ABI types.
            let code = unsafe {
                if column != 0 {
                    check(sys::ghostty_terminal_grid_ref(
                        self.handle.0,
                        screen_point(column, row)?,
                        &mut reference,
                    ))?;
                }
                check(sys::ghostty_grid_ref_cell(&reference, &mut raw_cell))?;
                check(sys::ghostty_cell_get(
                    raw_cell,
                    sys::GHOSTTY_CELL_DATA_WIDE,
                    (&mut wide as *mut sys::GhosttyCellWide).cast(),
                ))?;
                if wide == sys::GHOSTTY_CELL_WIDE_SPACER_HEAD
                    || wide == sys::GHOSTTY_CELL_WIDE_SPACER_TAIL
                {
                    continue;
                }
                check(sys::ghostty_grid_ref_style(&reference, &mut style))?;
                sys::ghostty_grid_ref_graphemes(
                    &reference,
                    points.as_mut_ptr(),
                    points.len(),
                    &mut count,
                )
            };
            let width = if wide == sys::GHOSTTY_CELL_WIDE_WIDE {
                2
            } else {
                1
            };
            let graphemes = if style.flags & sys::GHOSTTY_STYLE_FLAG_INVISIBLE != 0 {
                String::new()
            } else if code == sys::GHOSTTY_OUT_OF_SPACE {
                // A pathological grapheme still occupies its original grid cell.
                char::REPLACEMENT_CHARACTER.to_string()
            } else {
                check(code)?;
                if count == 0 {
                    String::new()
                } else {
                    points[..count]
                        .iter()
                        .map(|&c| char::from_u32(c).unwrap_or(char::REPLACEMENT_CHARACTER))
                        .collect()
                }
            };
            text.push((column, width, graphemes));
        }
        Ok(SearchTextRow {
            wrapped,
            continued: continuation,
            cells: text,
        })
    }
}

fn screen_point(column: u16, row: usize) -> Result<sys::GhosttyPoint> {
    Ok(sys::GhosttyPoint {
        tag: sys::GHOSTTY_POINT_TAG_SCREEN,
        value: sys::GhosttyPointValue {
            coordinate: sys::GhosttyPointCoordinate {
                x: column,
                y: u32::try_from(row).map_err(|_| Error(sys::GHOSTTY_INVALID_VALUE))?,
            },
        },
    })
}
