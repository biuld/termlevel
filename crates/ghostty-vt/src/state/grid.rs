use super::*;

fn codepoints_to_string(codepoints: &[u32]) -> String {
    if codepoints.is_empty() {
        return String::new();
    }
    codepoints
        .iter()
        .map(|&c| char::from_u32(c).unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect()
}

impl Terminal {
    /// Read one row anywhere in active-screen history. For active rendering use
    /// RenderState; this path is intended for infrequent historical row access.
    pub fn screen_row(&mut self, row: usize) -> Result<Vec<Cell>> {
        let row_u32 = u32::try_from(row).map_err(|_| Error(sys::GHOSTTY_INVALID_VALUE))?;
        let (cols, _) = self.size()?;
        let selection = self.selection()?;
        let mut cells = Vec::with_capacity(cols as usize);
        let mut stack = [0u32; 16];
        for column in 0..cols {
            let target = sys::GhosttyPoint {
                tag: sys::GHOSTTY_POINT_TAG_SCREEN,
                value: sys::GhosttyPointValue {
                    coordinate: sys::GhosttyPointCoordinate {
                        x: column,
                        y: row_u32,
                    },
                },
            };
            let mut reference = sys::GhosttyGridRef::default();
            let mut raw_cell = 0;
            let mut wide = sys::GHOSTTY_CELL_WIDE_NARROW;
            let mut has_link = false;
            let mut style = sys::GhosttyStyle::default();
            let mut count = 0;
            // SAFETY: ref is resolved from this live terminal and used before
            // any mutation. All keys and destination types match their headers.
            let code = unsafe {
                check(sys::ghostty_terminal_grid_ref(
                    self.handle.0,
                    target,
                    &mut reference,
                ))?;
                check(sys::ghostty_grid_ref_cell(&reference, &mut raw_cell))?;
                check(sys::ghostty_cell_get(
                    raw_cell,
                    sys::GHOSTTY_CELL_DATA_WIDE,
                    (&mut wide as *mut sys::GhosttyCellWide).cast(),
                ))?;
                check(sys::ghostty_cell_get(
                    raw_cell,
                    sys::GHOSTTY_CELL_DATA_HAS_HYPERLINK,
                    (&mut has_link as *mut bool).cast(),
                ))?;
                check(sys::ghostty_grid_ref_style(&reference, &mut style))?;
                sys::ghostty_grid_ref_graphemes(
                    &reference,
                    stack.as_mut_ptr(),
                    stack.len(),
                    &mut count,
                )
            };
            let text = if code == sys::GHOSTTY_OUT_OF_SPACE {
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
                codepoints_to_string(&values[..count])
            } else {
                check(code)?;
                codepoints_to_string(&stack[..count])
            };
            let hyperlink = if has_link {
                // SAFETY: reference belongs to this terminal with no intervening mutation.
                unsafe { crate::selection::link_from_ref(&reference) }?
            } else {
                None
            };
            let selected = if let Some(selection) = selection.as_ref() {
                let mut value = false;
                check(unsafe {
                    sys::ghostty_terminal_selection_contains(
                        self.handle.0,
                        selection,
                        target,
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

/// Compact row text for workspace output search: one concatenated `String` plus
/// per-cell `(byte_offset, column, width)` spans without per-cell `String` heap allocations.
pub struct SearchTextRow {
    pub wrapped: bool,
    pub continued: bool,
    pub text: String,
    pub spans: Vec<(usize, u16, u16)>,
}

impl Terminal {
    /// A host-owned, screen-specific anchor addressed by an opaque key.
    pub fn track_search_point(&mut self, key: u64, column: u16, row: usize) -> Result<()> {
        let target = point(column, row, sys::GHOSTTY_POINT_TAG_SCREEN)?;
        if let Some(reference) = self.retention.search_points.get(&key) {
            // SAFETY: this slot was allocated by this terminal.
            return check(unsafe {
                sys::ghostty_tracked_grid_ref_set(reference.0, self.handle.0, target)
            });
        }
        let mut reference = ptr::null_mut();
        // SAFETY: the owned reference is stored in this terminal's retention state.
        check(unsafe {
            sys::ghostty_terminal_grid_ref_track(self.handle.0, target, &mut reference)
        })?;
        self.retention.search_points.insert(key, Tracked(reference));
        Ok(())
    }

    pub fn search_point(&self, key: u64) -> Result<Option<(u16, usize)>> {
        match self.retention.search_points.get(&key) {
            Some(reference) => reference.screen_point(),
            None => Ok(None),
        }
    }

    pub fn forget_search_point(&mut self, key: u64) {
        self.retention.search_points.remove(&key);
    }

    /// Read visible graphemes and cell positions into one compact row buffer,
    /// without style or link payloads. Non-wrapped rows trim trailing empty cells.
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
                point(0, row, sys::GHOSTTY_POINT_TAG_SCREEN)?,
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
        let mut text = String::with_capacity(cols as usize);
        let mut spans = Vec::with_capacity(cols as usize);
        let mut points = [0u32; 32];
        let mut last_content = (0usize, 0usize);
        for column in 0..cols {
            let mut raw_cell = 0;
            let mut wide = sys::GHOSTTY_CELL_WIDE_NARROW;
            let mut style = sys::GhosttyStyle::default();
            let mut count = 0;
            // SAFETY: references and all output buffers use their documented ABI types.
            let code = unsafe {
                if column != 0 {
                    check(sys::ghostty_terminal_grid_ref(
                        self.handle.0,
                        point(column, row, sys::GHOSTTY_POINT_TAG_SCREEN)?,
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
            let byte = text.len();
            let has_text = if style.flags & sys::GHOSTTY_STYLE_FLAG_INVISIBLE != 0 {
                text.extend(std::iter::repeat_n(' ', width.into()));
                false
            } else if code == sys::GHOSTTY_OUT_OF_SPACE {
                // A pathological grapheme still occupies its original grid cell.
                text.push(char::REPLACEMENT_CHARACTER);
                true
            } else {
                check(code)?;
                if count == 0 {
                    text.extend(std::iter::repeat_n(' ', width.into()));
                    false
                } else {
                    for &c in &points[..count] {
                        text.push(char::from_u32(c).unwrap_or(char::REPLACEMENT_CHARACTER));
                    }
                    true
                }
            };
            spans.push((byte, column, width));
            if has_text {
                last_content = (text.len(), spans.len());
            }
        }
        if !wrapped {
            text.truncate(last_content.0);
            spans.truncate(last_content.1);
        }
        Ok(SearchTextRow {
            wrapped,
            continued: continuation,
            text,
            spans,
        })
    }
}
