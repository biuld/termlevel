//! Fixed-key state access. Grid references are resolved, read and discarded
//! under one exclusive borrow; no pointer into a native page escapes.
use super::{Cell, Color, Error, Result, Style, Terminal, callbacks, check, point, ptr, sys};

mod grid;
mod search;
pub use grid::SearchTextRow;
pub use search::Match;

pub(crate) struct Tracked(sys::GhosttyTrackedGridRef);
impl Tracked {
    pub(super) fn screen_point(&self) -> Result<Option<(u16, usize)>> {
        let mut coord = sys::GhosttyPointCoordinate::default();
        // SAFETY: owned reference; all access is serialized with the terminal.
        let code = unsafe {
            sys::ghostty_tracked_grid_ref_point(self.0, sys::GHOSTTY_POINT_TAG_SCREEN, &mut coord)
        };
        if code == sys::GHOSTTY_NO_VALUE {
            return Ok(None);
        }
        check(code)?;
        Ok(Some((coord.x, coord.y as usize)))
    }
}
impl Drop for Tracked {
    fn drop(&mut self) {
        // SAFETY: owns this tracked ref; freeing after terminal destruction is allowed.
        unsafe { sys::ghostty_tracked_grid_ref_free(self.0) }
    }
}

pub(crate) struct Retention {
    limit: usize,
    floor: [Option<Tracked>; 2],
    scroll_anchor: Option<Tracked>,
    search_points: std::collections::HashMap<u64, Tracked>,
    search: Option<search::LiveSearch>,
}
impl Default for Retention {
    fn default() -> Self {
        Self {
            limit: usize::MAX,
            floor: [None, None],
            scroll_anchor: None,
            search_points: Default::default(),
            search: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Colors {
    pub foreground: Color,
    pub background: Color,
    pub palette: [Color; 256],
}

impl From<Color> for sys::GhosttyColorRgb {
    fn from(color: Color) -> Self {
        Self {
            r: color.r,
            g: color.g,
            b: color.b,
        }
    }
}
impl TryFrom<sys::GhosttyStyle> for Style {
    type Error = Error;
    fn try_from(style: sys::GhosttyStyle) -> Result<Self> {
        Ok(Self {
            foreground: style.fg_color.try_into()?,
            background: style.bg_color.try_into()?,
            underline_color: style.underline_color.try_into()?,
            flags: style.flags,
        })
    }
}

impl Terminal {
    /// Whether the current parser screen is the alternate screen.
    pub fn alternate_screen(&self) -> Result<bool> {
        // SAFETY: serialized access to live terminal.
        unsafe { callbacks::terminal_alternate_screen(self.handle.0) }
    }

    /// One host viewport anchor, owned and accessed with the terminal. Set only
    /// on the primary screen; it survives alternate-screen use and reflow.
    pub fn set_scroll_anchor(&mut self, row: Option<usize>) -> Result<()> {
        let Some(row) = row else {
            self.retention.scroll_anchor = None;
            return Ok(());
        };
        if self.alternate_screen()? {
            return Err(Error(sys::GHOSTTY_INVALID_VALUE));
        }
        let target = point(0, row, sys::GHOSTTY_POINT_TAG_SCREEN)?;
        let mut reference = ptr::null_mut();
        // SAFETY: the new owned reference never escapes this terminal.
        check(unsafe {
            sys::ghostty_terminal_grid_ref_track(self.handle.0, target, &mut reference)
        })?;
        self.retention.scroll_anchor = Some(Tracked(reference));
        Ok(())
    }

    /// Current full-screen row of the anchor, or None after its content was lost.
    pub fn scroll_anchor_row(&self) -> Result<Option<usize>> {
        match &self.retention.scroll_anchor {
            Some(anchor) => Ok(anchor.screen_point()?.map(|(_, row)| row)),
            None => Ok(None),
        }
    }

    pub fn total_rows(&self) -> Result<usize> {
        let mut rows = 0usize;
        // SAFETY: TOTAL_ROWS writes size_t; access to this !Sync handle is serialized.
        check(unsafe {
            sys::ghostty_terminal_get(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_DATA_TOTAL_ROWS,
                (&mut rows as *mut usize).cast(),
            )
        })?;
        Ok(rows)
    }

    /// Exact logical history window over page-granular storage. Tracked floor
    /// coordinates follow resize/reflow/pruning, so increasing the limit never
    /// resurrects rows previously discarded by the application. Screens have
    /// separate floors. Callers address rows in this returned native range.
    pub fn retained_range(&mut self) -> Result<std::ops::Range<usize>> {
        let total = self.total_rows()?;
        let (_, rows) = self.size()?;
        let screen = usize::from(self.alternate_screen()?);
        let previous = match &self.retention.floor[screen] {
            Some(reference) => reference.screen_point()?.map_or(0, |(_, row)| row),
            None => 0,
        };
        let history = total.saturating_sub(rows as usize);
        let start = previous
            .max(history.saturating_sub(self.retention.limit))
            .min(history);
        if self.retention.floor[screen].is_none() || start != previous {
            let target = point(0, start, sys::GHOSTTY_POINT_TAG_SCREEN)?;
            let mut reference = ptr::null_mut();
            // SAFETY: create a tracked ref at the validated retained start row.
            check(unsafe {
                sys::ghostty_terminal_grid_ref_track(self.handle.0, target, &mut reference)
            })?;
            self.retention.floor[screen] = Some(Tracked(reference));
        }
        Ok(start..total)
    }

    /// Active grid coordinates even when the application hides the cursor.
    pub fn cursor_position(&self) -> Result<(u16, u16)> {
        let (mut x, mut y) = (0u16, 0u16);
        // SAFETY: fixed keys and exact u16 storage; native active coordinates,
        // independent of whether the application hides the output cursor.
        unsafe {
            check(sys::ghostty_terminal_get(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_DATA_CURSOR_X,
                (&mut x as *mut u16).cast(),
            ))?;
            check(sys::ghostty_terminal_get(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_DATA_CURSOR_Y,
                (&mut y as *mut u16).cast(),
            ))?;
        }
        Ok((x, y))
    }

    /// Page-granular native history bound. Embedders can expose an exact smaller
    /// logical window; native pruning may retain an additional page of old rows.
    pub fn set_scrollback(&mut self, lines: usize) -> Result<()> {
        self.set_scrollback_range(lines).map(|_| ())
    }

    /// Update scrollback limit and return the resulting retained range.
    pub fn set_scrollback_range(&mut self, lines: usize) -> Result<std::ops::Range<usize>> {
        let bytes = if lines == 0 { 0usize } else { usize::MAX };
        // SAFETY: both options take size_t. Disable the default byte cap so the
        // requested line cap, rather than the built-in 10KB limit, takes effect.
        unsafe {
            check(sys::ghostty_terminal_set(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_BYTES,
                (&bytes as *const usize).cast(),
            ))?;
            check(sys::ghostty_terminal_set(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_LINES,
                (&lines as *const usize).cast(),
            ))?;
        }
        self.retention.limit = lines;
        self.retained_range()
    }

    /// Change defaults without overwriting colors set by program OSC sequences.
    pub fn set_default_colors(&mut self, foreground: Color, background: Color) -> Result<()> {
        let foreground = sys::GhosttyColorRgb::from(foreground);
        let background = sys::GhosttyColorRgb::from(background);
        // SAFETY: COLOR defaults take pointers to these exact RGB value structs.
        unsafe {
            check(sys::ghostty_terminal_set(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_OPT_COLOR_FOREGROUND,
                (&foreground as *const sys::GhosttyColorRgb).cast(),
            ))?;
            check(sys::ghostty_terminal_set(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_OPT_COLOR_BACKGROUND,
                (&background as *const sys::GhosttyColorRgb).cast(),
            ))?;
        }
        Ok(())
    }

    pub fn set_default_palette(&mut self, palette: [Color; 256]) -> Result<()> {
        let palette = palette.map(sys::GhosttyColorRgb::from);
        // SAFETY: exactly 256 RGB entries; native code copies them immediately.
        check(unsafe {
            sys::ghostty_terminal_set(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_OPT_COLOR_PALETTE,
                palette.as_ptr().cast(),
            )
        })
    }

    pub fn colors(&self) -> Result<Colors> {
        let mut foreground = sys::GhosttyColorRgb::default();
        let mut background = sys::GhosttyColorRgb::default();
        let mut palette = [sys::GhosttyColorRgb::default(); 256];
        // SAFETY: keys have the exact fixed RGB/RGB[256] output types below.
        unsafe {
            check(sys::ghostty_terminal_get(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_DATA_COLOR_FOREGROUND,
                (&mut foreground as *mut sys::GhosttyColorRgb).cast(),
            ))?;
            check(sys::ghostty_terminal_get(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_DATA_COLOR_BACKGROUND,
                (&mut background as *mut sys::GhosttyColorRgb).cast(),
            ))?;
            check(sys::ghostty_terminal_get(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_DATA_COLOR_PALETTE,
                palette.as_mut_ptr().cast(),
            ))?;
        }
        Ok(Colors {
            foreground: foreground.into(),
            background: background.into(),
            palette: palette.map(Into::into),
        })
    }
}
