use super::{Result, Terminal, check, ptr, sys};

pub(super) struct SearchHandle(sys::GhosttySearch);
impl Drop for SearchHandle {
    fn drop(&mut self) {
        // SAFETY: owned search handle, freed with its exclusively accessed terminal.
        unsafe { sys::ghostty_search_free(self.0) }
    }
}

pub(super) struct LiveSearch {
    handle: SearchHandle,
    needle: String,
}

/// Owned screen coordinates, including history. End column is exclusive.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Match {
    pub start_row: usize,
    pub start_column: u16,
    pub end_row: usize,
    pub end_column: u16,
}

impl Terminal {
    /// Native one-shot search, ASCII case-insensitive and otherwise byte-exact.
    /// Does not change the viewport or retain references in the returned values.
    pub fn find_all(&mut self, query: &str) -> Result<Vec<Match>> {
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let mut search = ptr::null_mut();
        // SAFETY: search is scoped to the exclusively borrowed terminal.
        check(unsafe { sys::ghostty_search_new(ptr::null(), &mut search, self.handle.0) })?;
        let search = SearchHandle(search);
        let needle = sys::GhosttyString {
            ptr: query.as_ptr(),
            len: query.len(),
        };
        // SAFETY: the needle is copied; run is the one-shot convenience.
        unsafe {
            check(sys::ghostty_search_set(
                search.0,
                sys::GHOSTTY_SEARCH_OPT_NEEDLE,
                (&needle as *const sys::GhosttyString).cast(),
            ))?;
            check(sys::ghostty_search_run(search.0))?;
        }
        self.search_matches(search.0)
    }

    /// Release the incremental search and its tracked native results.
    pub fn clear_search(&mut self) {
        self.retention.search = None;
    }

    /// Make one bounded feed and at most 32 ticks. None means more calls are
    /// needed. Handles and tracked results stay owned by this terminal.
    pub fn search_step(&mut self, query: &str) -> Result<Option<Vec<Match>>> {
        if self.retention.search.is_none() {
            let mut handle = ptr::null_mut();
            // SAFETY: search is owned and serialized with this terminal.
            check(unsafe { sys::ghostty_search_new(ptr::null(), &mut handle, self.handle.0) })?;
            self.retention.search = Some(LiveSearch {
                handle: SearchHandle(handle),
                needle: String::new(),
            });
        }
        let search = self.retention.search.as_mut().unwrap();
        if search.needle != query {
            let needle = sys::GhosttyString {
                ptr: query.as_ptr(),
                len: query.len(),
            };
            // SAFETY: native code copies needle during the call.
            check(unsafe {
                sys::ghostty_search_set(
                    search.handle.0,
                    sys::GHOSTTY_SEARCH_OPT_NEEDLE,
                    (&needle as *const sys::GhosttyString).cast(),
                )
            })?;
            search.needle = query.to_owned();
        }
        let handle = search.handle.0;
        // SAFETY: each feed copies a bounded native chunk under exclusive access.
        check(unsafe { sys::ghostty_search_feed(handle) })?;
        let mut status = sys::GHOSTTY_SEARCH_STATUS_RUNNING;
        for _ in 0..32 {
            check(unsafe { sys::ghostty_search_tick(handle, &mut status) })?;
            if status != sys::GHOSTTY_SEARCH_STATUS_RUNNING {
                break;
            }
        }
        if status == sys::GHOSTTY_SEARCH_STATUS_COMPLETE {
            self.search_matches(handle).map(Some)
        } else {
            Ok(None)
        }
    }

    fn search_matches(&self, handle: sys::GhosttySearch) -> Result<Vec<Match>> {
        let mut matches = sys::GhosttySelectionBuffer::default();
        // SAFETY: exact output struct; first query obtains required capacity.
        let code = unsafe {
            sys::ghostty_search_get(
                handle,
                sys::GHOSTTY_SEARCH_DATA_MATCHES,
                (&mut matches as *mut sys::GhosttySelectionBuffer).cast(),
            )
        };
        if code != sys::GHOSTTY_OUT_OF_SPACE {
            check(code)?;
        }
        let mut selections = vec![sys::GhosttySelection::default(); matches.len];
        matches.ptr = selections.as_mut_ptr();
        matches.cap = selections.len();
        // SAFETY: allocated exact capacity and terminal hasn't changed.
        check(unsafe {
            sys::ghostty_search_get(
                handle,
                sys::GHOSTTY_SEARCH_DATA_MATCHES,
                (&mut matches as *mut sys::GhosttySelectionBuffer).cast(),
            )
        })?;
        let mut output = Vec::with_capacity(matches.len);
        for selection in selections.into_iter().take(matches.len) {
            let (mut start, mut end) = (
                sys::GhosttyPointCoordinate::default(),
                sys::GhosttyPointCoordinate::default(),
            );
            let mut cell = 0;
            let mut wide = sys::GHOSTTY_CELL_WIDE_NARROW;
            // SAFETY: selections originate from this search/terminal, no mutation
            // occurs until all coordinates are copied and the search is dropped.
            unsafe {
                check(sys::ghostty_terminal_point_from_grid_ref(
                    self.handle.0,
                    &selection.start,
                    sys::GHOSTTY_POINT_TAG_SCREEN,
                    &mut start,
                ))?;
                check(sys::ghostty_terminal_point_from_grid_ref(
                    self.handle.0,
                    &selection.end,
                    sys::GHOSTTY_POINT_TAG_SCREEN,
                    &mut end,
                ))?;
                check(sys::ghostty_grid_ref_cell(&selection.end, &mut cell))?;
                check(sys::ghostty_cell_get(
                    cell,
                    sys::GHOSTTY_CELL_DATA_WIDE,
                    (&mut wide as *mut sys::GhosttyCellWide).cast(),
                ))?;
            }
            let width = if wide == sys::GHOSTTY_CELL_WIDE_WIDE {
                2
            } else {
                1
            };
            output.push(Match {
                start_row: start.y as usize,
                start_column: start.x,
                end_row: end.y as usize,
                end_column: end.x.saturating_add(width),
            });
        }
        Ok(output)
    }
}
