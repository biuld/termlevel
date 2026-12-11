//! Session-independent terminal emulation using the official libghostty-vt 1.1.0.
//!
//! This crate owns no PTY, process or UI. Native handles stay on the thread that
//! accesses them exclusively (`Send`, not `Sync`); copied frames contain no borrowed
//! C memory. The full C API remains available through [`raw`].
//!
//! ```
//! use termlevel_ghostty_vt::Terminal;
//! let mut terminal = Terminal::new(80, 24)?;
//! terminal.write(b"hello\r\n")?;
//! assert!(terminal.text()?.contains("hello"));
//! # Ok::<(), termlevel_ghostty_vt::Error>(())
//! ```

use raw as sys;
use std::{
    cell::UnsafeCell,
    ffi::{CStr, c_void},
    ops::Range,
    ptr,
};
pub use termlevel_ghostty_vt_sys as raw;

mod callbacks;
mod clipboard;
mod graphics;
mod input;
mod protocol;
mod render;
mod selection;
mod state;

pub use callbacks::RenderHold;
pub use clipboard::Clipboard;
pub use graphics::{ImagePlacement, Pixels};
pub use input::{KeyEvent, MouseEvent};
pub use protocol::{
    Event, MouseShape, PasteOutcome, PasteSource, ProgramStatusKind, ProgramStatusReport,
    ProgramStatusState, ProgressReport, ProgressState, SemanticPromptKind,
    SemanticPromptPromptKind, SemanticPromptReport,
};
pub use render::{Cell, Color, Cursor, Frame, RenderState, Row, Style, StyleColor};
pub use state::{Colors, Match, SearchTextRow};

/// Maximum UTF-8 clipboard payload accepted by the terminal wrapper (1 MiB).
pub const CLIPBOARD_LIMIT: usize = 1024 * 1024;

/// A native error code. Preserved as an integer to allow future ABI additions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Error(pub sys::GhosttyResult);
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "libghostty-vt error {}", self.0)
    }
}
impl std::error::Error for Error {}
pub type Result<T> = std::result::Result<T, Error>;

pub(crate) fn check(code: sys::GhosttyResult) -> Result<()> {
    if code == sys::GHOSTTY_SUCCESS {
        Ok(())
    } else {
        Err(Error(code))
    }
}

pub(crate) fn point(
    column: u16,
    row: usize,
    tag: sys::GhosttyPointTag,
) -> Result<sys::GhosttyPoint> {
    Ok(sys::GhosttyPoint {
        tag,
        value: sys::GhosttyPointValue {
            coordinate: sys::GhosttyPointCoordinate {
                x: column,
                y: u32::try_from(row).map_err(|_| Error(sys::GHOSTTY_INVALID_VALUE))?,
            },
        },
    })
}

pub(crate) struct Formatter(pub(crate) sys::GhosttyFormatter);
impl Formatter {
    pub(crate) fn new(terminal: sys::GhosttyTerminal) -> Result<Self> {
        let mut raw = ptr::null_mut();
        // SAFETY: default allocator; live borrowed terminal for the formatter's lifetime.
        check(unsafe { sys::ghostty_formatter_terminal_new(ptr::null(), &mut raw, terminal) })?;
        Ok(Self(raw))
    }
}
impl Drop for Formatter {
    fn drop(&mut self) {
        // SAFETY: owns the formatter; the borrowed terminal is still alive.
        unsafe { sys::ghostty_formatter_free(self.0) }
    }
}

// Internal owners never escape. Every fallible constructor installs a Drop
// guard before configuring the handle, so errors cannot leak partial objects.
macro_rules! handle {
    ($name:ident, $raw:ty, $new:path, $free:path) => {
        pub(crate) struct $name(pub(crate) $raw);
        impl $name {
            pub(crate) fn new() -> Result<Self> {
                let mut raw = std::ptr::null_mut();
                // SAFETY: default allocator; valid out pointer for this handle.
                check(unsafe { $new(std::ptr::null(), &mut raw) })?;
                if raw.is_null() {
                    return Err(Error(sys::GHOSTTY_INVALID_VALUE));
                }
                Ok(Self(raw))
            }
        }
        impl Drop for $name {
            fn drop(&mut self) {
                // SAFETY: exclusively owns a live handle of the corresponding kind.
                unsafe { $free(self.0) }
            }
        }
    };
}
pub(crate) use handle;

/// Version reported by the linked library, rather than the binding headers.
pub fn library_version() -> &'static str {
    // SAFETY: upstream returns a process-lifetime NUL-terminated static string.
    unsafe { CStr::from_ptr(sys::ghostty_version()) }
        .to_str()
        .unwrap_or("invalid UTF-8 version")
}

struct TerminalHandle(sys::GhosttyTerminal);
impl Drop for TerminalHandle {
    fn drop(&mut self) {
        // SAFETY: owns this terminal; callback storage is still alive here.
        unsafe { sys::ghostty_terminal_free(self.0) }
    }
}

/// An emulation state, independent of process and view lifetime.
///
/// Handles can move between threads, but every operation on a terminal must be
/// serialized, e.g. by a `Mutex`. No safe raw-handle access is exposed.
///
/// ```
/// use termlevel_ghostty_vt::Terminal;
/// fn requires_send<T: Send>() {}
/// requires_send::<Terminal>();
/// ```
/// ```compile_fail
/// use termlevel_ghostty_vt::Terminal;
/// fn requires_sync<T: Sync>() {}
/// requires_sync::<Terminal>();
/// ```
pub struct Terminal {
    // Field order matters: free the terminal before its callback storage.
    handle: TerminalHandle,
    events: Box<UnsafeCell<callbacks::Events>>,
    key_encoder: input::KeyEncoder,
    key_handle: input::KeyHandle,
    mouse_encoder: input::MouseEncoder,
    mouse_handle: input::MouseHandle,
    identity: std::sync::Arc<()>,
    retention: state::Retention,
}

// SAFETY: libghostty-vt terminals have no thread affinity. All access, including
// rendering/search/compression, must be serialized (terminal.h and the official
// rendering guide). The wrapper owns the default allocator, native encoders and
// heap-stable callback storage; no user callbacks/allocators or borrowed handles
// escape. All mutations require &mut self, and !Sync prevents concurrent reads
// of native caches. Process-global hooks can only be changed through unsafe raw
// APIs. Arc identity is thread-safe; callbacks execute synchronously on the caller.
unsafe impl Send for Terminal {}

impl Terminal {
    pub fn new(cols: u16, rows: u16) -> Result<Self> {
        graphics::initialize();
        if cols == 0 || rows == 0 {
            return Err(Error(sys::GHOSTTY_INVALID_VALUE));
        }
        let key_encoder = input::KeyEncoder::new()?;
        let key_handle = input::KeyHandle::new()?;
        let mouse_encoder = input::MouseEncoder::new()?;
        let mouse_handle = input::MouseHandle::new()?;
        let mut raw = ptr::null_mut();
        // SAFETY: nonzero dimensions and correctly typed output storage.
        check(unsafe { sys::ghostty_terminal_new(ptr::null(), &mut raw, cols, rows) })?;
        if raw.is_null() {
            return Err(Error(sys::GHOSTTY_INVALID_VALUE));
        }
        let this = Self {
            handle: TerminalHandle(raw),
            events: Box::new(UnsafeCell::new(callbacks::Events::default())),
            key_encoder,
            key_handle,
            mouse_encoder,
            mouse_handle,
            identity: std::sync::Arc::new(()),
            retention: state::Retention::default(),
        };
        // SAFETY: each key has its exact documented pointer/function type.
        // The Box allocation outlives the terminal and doesn't move with Self.
        unsafe {
            check(sys::ghostty_terminal_set(
                raw,
                sys::GHOSTTY_TERMINAL_OPT_USERDATA,
                this.events.get().cast(),
            ))?;
            for (key, callback) in [
                (
                    sys::GHOSTTY_TERMINAL_OPT_WRITE_PTY,
                    callbacks::on_write as *const () as *const c_void,
                ),
                (
                    sys::GHOSTTY_TERMINAL_OPT_DESKTOP_NOTIFICATION,
                    callbacks::on_notification as *const () as *const c_void,
                ),
                (
                    sys::GHOSTTY_TERMINAL_OPT_BELL,
                    callbacks::on_bell as *const () as *const c_void,
                ),
                (
                    sys::GHOSTTY_TERMINAL_OPT_PROGRESS_REPORT,
                    callbacks::on_progress as *const () as *const c_void,
                ),
                (
                    sys::GHOSTTY_TERMINAL_OPT_PROGRAM_STATUS,
                    callbacks::on_program_status as *const () as *const c_void,
                ),
                (
                    sys::GHOSTTY_TERMINAL_OPT_SEMANTIC_PROMPT,
                    callbacks::on_semantic_prompt as *const () as *const c_void,
                ),
                (
                    sys::GHOSTTY_TERMINAL_OPT_TITLE_CHANGED,
                    callbacks::on_title as *const () as *const c_void,
                ),
                (
                    sys::GHOSTTY_TERMINAL_OPT_PWD_CHANGED,
                    callbacks::on_pwd as *const () as *const c_void,
                ),
                (
                    sys::GHOSTTY_TERMINAL_OPT_RESET,
                    callbacks::on_reset as *const () as *const c_void,
                ),
                (
                    sys::GHOSTTY_TERMINAL_OPT_SIZE,
                    callbacks::on_size as *const () as *const c_void,
                ),
                (
                    sys::GHOSTTY_TERMINAL_OPT_RENDER_HOLD,
                    callbacks::on_hold as *const () as *const c_void,
                ),
            ] {
                check(sys::ghostty_terminal_set(raw, key, callback))?;
            }
        }
        Ok(this)
    }

    /// Feed raw output bytes. Parser state survives split UTF-8 and escapes.
    /// Drain [`Self::take_events`] regularly to deliver protocol replies.
    pub fn write(&mut self, bytes: &[u8]) -> Result<()> {
        self.write_and_range(bytes).map(|_| ())
    }

    /// Feed raw output bytes and return the updated retained range without a
    /// second retention query.
    pub fn write_and_range(&mut self, bytes: &[u8]) -> Result<Range<usize>> {
        // SAFETY: exclusive access to the terminal; callbacks only enqueue data.
        unsafe { sys::ghostty_terminal_vt_write(self.handle.0, bytes.as_ptr(), bytes.len()) }
        let range = self.retained_range()?;
        self.callback_result()?;
        Ok(range)
    }

    /// Update the grid and physical cell dimensions. Zero pixel dimensions mean
    /// unknown. The caller must also resize its PTY under its own synchronization.
    pub fn resize(
        &mut self,
        cols: u16,
        rows: u16,
        cell_width_px: u32,
        cell_height_px: u32,
    ) -> Result<()> {
        if cols == 0 || rows == 0 {
            return Err(Error(sys::GHOSTTY_INVALID_VALUE));
        }
        // SAFETY: valid terminal and nonzero grid dimensions.
        check(unsafe {
            sys::ghostty_terminal_resize(self.handle.0, cols, rows, cell_width_px, cell_height_px)
        })?;
        self.callback_result()
    }

    /// Reset locally. [`Event::Reset`] reports a reset requested by VT output;
    /// this explicit host operation does not synthesize an additional event.
    pub fn reset(&mut self) -> Result<()> {
        // SAFETY: exclusive access to a live terminal.
        unsafe { sys::ghostty_terminal_reset(self.handle.0) }
        self.callback_result()
    }

    pub fn size(&self) -> Result<(u16, u16)> {
        // SAFETY: serialized access to live terminal handle.
        unsafe { callbacks::terminal_size(self.handle.0) }
    }

    /// The pointer shape requested by OSC 22. Initial value is text.
    pub fn mouse_shape(&self) -> Result<MouseShape> {
        let mut raw: sys::GhosttyMouseShape = 0;
        // SAFETY: the data key writes the matching C enum to valid storage.
        check(unsafe {
            sys::ghostty_terminal_get(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_DATA_MOUSE_SHAPE,
                (&mut raw as *mut sys::GhosttyMouseShape).cast(),
            )
        })?;
        Ok(MouseShape::from_raw(raw))
    }

    /// Whether the program requested Shift+mouse capture via XTSHIFTESCAPE (`CSI > Ps s`).
    /// Returns `Ok(None)` when the program has not set a preference.
    pub fn mouse_shift_capture(&self) -> Result<Option<bool>> {
        let mut value = false;
        // SAFETY: GHOSTTY_TERMINAL_DATA_MOUSE_SHIFT_CAPTURE writes a bool when set.
        let code = unsafe {
            sys::ghostty_terminal_get(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_DATA_MOUSE_SHIFT_CAPTURE,
                (&mut value as *mut bool).cast(),
            )
        };
        if code == sys::GHOSTTY_NO_VALUE {
            Ok(None)
        } else {
            check(code)?;
            Ok(Some(value))
        }
    }

    /// Whether the cursor is on a semantic shell prompt (OSC 133).
    pub fn cursor_at_prompt(&self) -> Result<bool> {
        // SAFETY: the data key writes a bool to valid storage.
        unsafe {
            callbacks::terminal_bool(self.handle.0, sys::GHOSTTY_TERMINAL_DATA_CURSOR_AT_PROMPT)
        }
    }

    /// Copy the active screen and its scrollback as trimmed plain UTF-8 text.
    /// No pointer into the terminal escapes this call.
    pub fn text(&self) -> Result<String> {
        let formatter = Formatter::new(self.handle.0)?;
        // SAFETY: the formatter does not outlive this terminal and cannot mutate it.
        let bytes = buffer(|data, len, written| unsafe {
            sys::ghostty_formatter_format_buf(formatter.0, data, len, written)
        })?;
        String::from_utf8(bytes).map_err(|_| Error(sys::GHOSTTY_INVALID_VALUE))
    }

    pub fn take_events(&mut self) -> Vec<Event> {
        std::mem::take(&mut self.events.get_mut().queue)
    }

    pub fn render_hold(&self) -> Option<&RenderHold> {
        // SAFETY: synchronous callbacks cannot overlap this !Sync shared borrow.
        unsafe { &*self.events.get() }.held.as_ref()
    }

    /// Changes when a native render update consumes dirty state. A separate
    /// incremental renderer must rebuild after this counter changes.
    pub fn render_hold_generation(&self) -> u64 {
        // SAFETY: callbacks are synchronous; this !Sync borrow cannot overlap one.
        unsafe { &*self.events.get() }.hold_generation
    }

    /// Commit a timed-out hold or the last output before EOF. Setting the mode
    /// directly does not invoke the native callback, so clear our snapshot too.
    pub fn release_render_hold(&mut self) -> Result<()> {
        let config = sys::GhosttyTerminalModeConfig {
            mode: sys::GHOSTTY_MODE_SYNCHRONIZED_OUTPUT,
            value: false,
        };
        // SAFETY: exact MODE input type, exclusively owned terminal.
        check(unsafe {
            sys::ghostty_terminal_set(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_OPT_MODE,
                (&config as *const sys::GhosttyTerminalModeConfig).cast(),
            )
        })?;
        self.events.get_mut().held = None;
        Ok(())
    }

    fn callback_result(&self) -> Result<()> {
        // SAFETY: callbacks are synchronous and have finished; no concurrent access.
        if unsafe { &*self.events.get() }.failed {
            Err(Error(sys::GHOSTTY_IO_ERROR))
        } else {
            Ok(())
        }
    }
}

/// Internal two-pass buffer protocol. Only use for APIs whose size query and
/// retry are documented to be side-effect free (not the stateful mouse encoder).
pub(crate) fn buffer(
    mut call: impl FnMut(*mut u8, usize, *mut usize) -> sys::GhosttyResult,
) -> Result<Vec<u8>> {
    let mut needed = 0;
    let code = call(ptr::null_mut(), 0, &mut needed);
    if code != sys::GHOSTTY_OUT_OF_SPACE {
        check(code)?;
    }
    let mut bytes = vec![0; needed];
    let mut written = 0;
    check(call(bytes.as_mut_ptr(), bytes.len(), &mut written))?;
    if written > bytes.len() {
        return Err(Error(sys::GHOSTTY_INVALID_VALUE));
    }
    bytes.truncate(written);
    Ok(bytes)
}
