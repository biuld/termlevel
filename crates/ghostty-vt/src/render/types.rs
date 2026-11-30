use crate::{Error, Result, check, sys};
use std::sync::Arc;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Color {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}
impl From<sys::GhosttyColorRgb> for Color {
    fn from(rgb: sys::GhosttyColorRgb) -> Self {
        Self {
            r: rgb.r,
            g: rgb.g,
            b: rgb.b,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StyleColor {
    Default,
    Palette(u8),
    Rgb(Color),
}
impl TryFrom<sys::GhosttyStyleColor> for StyleColor {
    type Error = Error;
    fn try_from(color: sys::GhosttyStyleColor) -> Result<Self> {
        // SAFETY: read the C union only through its documented active tag.
        unsafe {
            match color.tag as u32 {
                sys::GHOSTTY_STYLE_COLOR_NONE => Ok(Self::Default),
                sys::GHOSTTY_STYLE_COLOR_PALETTE => Ok(Self::Palette(color.value.palette)),
                sys::GHOSTTY_STYLE_COLOR_RGB => Ok(Self::Rgb(color.value.rgb.into())),
                _ => Err(Error(sys::GHOSTTY_UNSUPPORTED)),
            }
        }
    }
}

/// Original colors and every style bit are preserved, including underline kind.
/// Cell snapshots fold background-only content tags into `background` as well.
/// Flags use the `GHOSTTY_STYLE_FLAG_*` masks in [`crate::raw`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Style {
    pub foreground: StyleColor,
    pub background: StyleColor,
    pub underline_color: StyleColor,
    pub flags: u16,
}

impl Style {
    /// Empty cells can store their background in the packed content instead
    /// of the style table (notably BCE/erase operations). Preserve palette
    /// indices so later palette changes still apply to historical cells.
    pub(crate) fn with_cell_background(mut self, cell: sys::GhosttyCell) -> Result<Self> {
        let mut tag = sys::GHOSTTY_CELL_CONTENT_CODEPOINT;
        // SAFETY: the packed cell is copied from a serialized native snapshot;
        // every key below writes its documented fixed type.
        check(unsafe {
            sys::ghostty_cell_get(
                cell,
                sys::GHOSTTY_CELL_DATA_CONTENT_TAG,
                (&mut tag as *mut sys::GhosttyCellContentTag).cast(),
            )
        })?;
        match tag {
            sys::GHOSTTY_CELL_CONTENT_BG_COLOR_PALETTE => {
                let mut index: sys::GhosttyColorPaletteIndex = 0;
                check(unsafe {
                    sys::ghostty_cell_get(
                        cell,
                        sys::GHOSTTY_CELL_DATA_COLOR_PALETTE,
                        (&mut index as *mut sys::GhosttyColorPaletteIndex).cast(),
                    )
                })?;
                self.background = StyleColor::Palette(index);
            }
            sys::GHOSTTY_CELL_CONTENT_BG_COLOR_RGB => {
                let mut rgb = sys::GhosttyColorRgb::default();
                check(unsafe {
                    sys::ghostty_cell_get(
                        cell,
                        sys::GHOSTTY_CELL_DATA_COLOR_RGB,
                        (&mut rgb as *mut sys::GhosttyColorRgb).cast(),
                    )
                })?;
                self.background = StyleColor::Rgb(rgb.into());
            }
            _ => {}
        }
        Ok(self)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cell {
    /// Exactly one grid column, including wide-character spacer columns.
    pub column: u16,
    /// Full grapheme cluster; empty for cells without text.
    pub text: String,
    /// `GHOSTTY_CELL_WIDE_*` classification; never infer width from UTF-8 length.
    pub wide: sys::GhosttyCellWide,
    pub style: Style,
    pub selected: bool,
    pub hyperlink: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub viewport_y: i32,
    pub id: [u64; 2],
    pub dirty: bool,
    pub cells: Arc<[Cell]>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cursor {
    pub position: Option<(u16, u16)>,
    pub visible: bool,
    pub blinking: bool,
    pub wide_tail: bool,
    pub password_input: bool,
    /// `GHOSTTY_CURSOR_STYLE_*` value.
    pub style: sys::GhosttyCursorStyle,
}

/// A fully owned viewport copy; survives writes, resize and terminal destruction.
/// Includes owned image pixels, hyperlink targets and selection flags.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub cols: u16,
    pub rows: u16,
    pub dirty: sys::GhosttyRenderStateDirty,
    pub cursor: Cursor,
    pub foreground: Color,
    pub background: Color,
    pub cursor_color: Option<Color>,
    pub palette: [Color; 256],
    pub lines: Vec<Row>,
    pub images: Vec<crate::ImagePlacement>,
}
