use super::{
    Clipboard, Error, Event, Frame, ProgramStatusReport, ProgressReport, Result,
    SemanticPromptReport, check, protocol, render, sys,
};
use std::ffi::c_void;

#[derive(Default)]
pub(crate) struct Events {
    pub(crate) queue: Vec<Event>,
    pub(crate) failed: bool,
    pub(crate) held: Option<RenderHold>,
    pub(crate) hold_generation: u64,
    pub(crate) hold_renderer: Option<render::RenderState>,
    pub(crate) clipboard: Option<std::sync::Arc<dyn Clipboard>>,
}

/// The active viewport at the exact point where mode 2026 was enabled.
#[derive(Debug, Clone)]
pub struct RenderHold {
    pub frame: std::sync::Arc<Frame>,
    pub total_rows: usize,
    pub alternate_screen: bool,
    pub since: std::time::Instant,
}

// Private fixed-key getter. Never expose an arbitrary (key, T) pair as safe API.
pub(crate) unsafe fn terminal_string(
    terminal: sys::GhosttyTerminal,
    key: sys::GhosttyTerminalData,
) -> Result<String> {
    let mut value = sys::GhosttyString::default();
    // SAFETY: callers only pass TITLE or PWD, whose output is GhosttyString.
    check(unsafe {
        sys::ghostty_terminal_get(
            terminal,
            key,
            (&mut value as *mut sys::GhosttyString).cast(),
        )
    })?;
    if value.len == 0 {
        return Ok(String::new());
    }
    // SAFETY: upstream guarantees valid bytes until the next terminal mutation.
    let bytes = unsafe { std::slice::from_raw_parts(value.ptr, value.len) };
    Ok(String::from_utf8_lossy(bytes).into_owned())
}

pub(crate) unsafe fn terminal_bool(
    terminal: sys::GhosttyTerminal,
    key: sys::GhosttyTerminalData,
) -> Result<bool> {
    let mut value = false;
    // SAFETY: callers only pass bool data keys; the out pointer matches.
    check(unsafe { sys::ghostty_terminal_get(terminal, key, (&mut value as *mut bool).cast()) })?;
    Ok(value)
}

pub(crate) unsafe fn terminal_size(terminal: sys::GhosttyTerminal) -> Result<(u16, u16)> {
    let (mut cols, mut rows) = (0u16, 0u16);
    // SAFETY: each data key writes a u16 to valid matching storage.
    unsafe {
        check(sys::ghostty_terminal_get(
            terminal,
            sys::GHOSTTY_TERMINAL_DATA_COLS,
            (&mut cols as *mut u16).cast(),
        ))?;
        check(sys::ghostty_terminal_get(
            terminal,
            sys::GHOSTTY_TERMINAL_DATA_ROWS,
            (&mut rows as *mut u16).cast(),
        ))?;
    }
    Ok((cols, rows))
}

pub(crate) unsafe fn terminal_alternate_screen(terminal: sys::GhosttyTerminal) -> Result<bool> {
    let mut screen = sys::GHOSTTY_TERMINAL_SCREEN_PRIMARY;
    // SAFETY: ACTIVE_SCREEN writes its documented enum.
    check(unsafe {
        sys::ghostty_terminal_get(
            terminal,
            sys::GHOSTTY_TERMINAL_DATA_ACTIVE_SCREEN,
            (&mut screen as *mut sys::GhosttyTerminalScreen).cast(),
        )
    })?;
    Ok(screen == sys::GHOSTTY_TERMINAL_SCREEN_ALTERNATE)
}

// Copy callback-lifetime text before returning; the native pointer never
// crosses the ABI. Empty and null strings both read as an empty string.
unsafe fn copy_string(value: sys::GhosttyString, limit: usize) -> String {
    if value.len == 0 || value.ptr.is_null() {
        return String::new();
    }
    // SAFETY: the library borrows valid bytes for the callback's duration.
    let bytes = unsafe { std::slice::from_raw_parts(value.ptr.cast::<u8>(), value.len.min(limit)) };
    String::from_utf8_lossy(bytes).into_owned()
}

// No user closures run across the ABI. Catch even unexpected Rust panics before
// they reach C; report failure on the initiating Rust operation.
unsafe fn enqueue(userdata: *mut c_void, event: impl FnOnce() -> Result<Event>) {
    // SAFETY: all installed callbacks receive the stable Events allocation.
    let events = unsafe { &mut *userdata.cast::<Events>() };
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let value = event()?;
        // Progress is a snapshot, not an incremental event. Replace a pending
        // value instead of growing the queue when a program reports rapidly.
        if let Event::Progress(report) = value {
            if let Some(Event::Progress(previous)) = events.queue.last_mut() {
                *previous = report;
                return Ok::<(), Error>(());
            }
            events
                .queue
                .try_reserve(1)
                .map_err(|_| Error(sys::GHOSTTY_OUT_OF_MEMORY))?;
            events.queue.push(Event::Progress(report));
        } else {
            events
                .queue
                .try_reserve(1)
                .map_err(|_| Error(sys::GHOSTTY_OUT_OF_MEMORY))?;
            events.queue.push(value);
        }
        Ok::<(), Error>(())
    }));
    if !matches!(result, Ok(Ok(()))) {
        events.failed = true;
    }
}

pub(crate) unsafe extern "C" fn on_write(
    _: sys::GhosttyTerminal,
    userdata: *mut c_void,
    data: *const u8,
    len: usize,
) {
    // SAFETY: C lends this buffer for the callback only; copy it before returning.
    unsafe {
        enqueue(userdata, || {
            let mut bytes = Vec::new();
            bytes
                .try_reserve_exact(len)
                .map_err(|_| Error(sys::GHOSTTY_OUT_OF_MEMORY))?;
            if len != 0 {
                bytes.extend_from_slice(std::slice::from_raw_parts(data, len));
            }
            Ok(Event::WritePty(bytes))
        })
    }
}

pub(crate) unsafe extern "C" fn on_notification(
    _: sys::GhosttyTerminal,
    userdata: *mut c_void,
    notification: *const sys::GhosttyTerminalDesktopNotification,
) {
    // SAFETY: native callback strings are valid only until return. Copy bounded
    // UTF-8 owned text synchronously; no native pointer crosses the callback.
    unsafe {
        enqueue(userdata, || {
            let notification = notification
                .as_ref()
                .ok_or(Error(sys::GHOSTTY_INVALID_VALUE))?;
            Ok(Event::Notification {
                title: copy_string(notification.title, 640),
                body: copy_string(notification.body, 16384),
            })
        });
    }
}

pub(crate) unsafe extern "C" fn on_progress(
    _: sys::GhosttyTerminal,
    userdata: *mut c_void,
    report: *const sys::GhosttyTerminalProgressReport,
) {
    // SAFETY: the report is callback-lifetime only; copy the scalar fields and
    // ignore an unknown future state instead of poisoning the terminal.
    let Some(report) = (unsafe { report.as_ref() }) else {
        return;
    };
    let Some(state) = protocol::progress_state(report.state) else {
        return;
    };
    let report = ProgressReport {
        state,
        percent: protocol::percent(report.progress),
    };
    // SAFETY: registered with the stable Events allocation.
    unsafe { enqueue(userdata, || Ok(Event::Progress(report))) }
}

pub(crate) unsafe extern "C" fn on_program_status(
    _: sys::GhosttyTerminal,
    userdata: *mut c_void,
    report: *const sys::GhosttyTerminalProgramStatus,
) {
    // SAFETY: strings are copied synchronously inside the callback; unknown
    // future enum values are skipped rather than treated as a report.
    let Some(report) = (unsafe { report.as_ref() }) else {
        return;
    };
    let Some(state) = protocol::program_status_state(report.state) else {
        return;
    };
    let value = ProgramStatusReport {
        state,
        kind: protocol::program_status_kind(report.kind),
        percent: protocol::percent(report.progress),
        id: unsafe { copy_string(report.id, 512) },
        app: unsafe { copy_string(report.app, 128) },
        title: unsafe { copy_string(report.title, 640) },
        message: unsafe { copy_string(report.message, 4096) },
    };
    // SAFETY: registered with the stable Events allocation.
    unsafe { enqueue(userdata, || Ok(Event::ProgramStatus(value))) }
}

pub(crate) unsafe extern "C" fn on_semantic_prompt(
    terminal: sys::GhosttyTerminal,
    userdata: *mut c_void,
    event: *const sys::GhosttyTerminalSemanticPrompt,
) {
    // SAFETY: the event and its strings are callback-lifetime only.
    let Some(event) = (unsafe { event.as_ref() }) else {
        return;
    };
    let Some(kind) = protocol::semantic_prompt_kind(event.kind) else {
        return;
    };
    let cursor_at_prompt = unsafe {
        terminal_bool(terminal, sys::GHOSTTY_TERMINAL_DATA_CURSOR_AT_PROMPT).unwrap_or(false)
    };
    let value = SemanticPromptReport {
        kind,
        prompt_kind: protocol::semantic_prompt_prompt_kind(event.prompt_kind),
        has_exit_code: event.has_exit_code,
        exit_code: event.exit_code,
        command: unsafe { copy_string(event.command, 4096) },
        error: unsafe { copy_string(event.error, 1024) },
        cursor_at_prompt,
    };
    // SAFETY: registered with the stable Events allocation.
    unsafe { enqueue(userdata, || Ok(Event::SemanticPrompt(value))) }
}

pub(crate) unsafe extern "C" fn on_bell(_: sys::GhosttyTerminal, userdata: *mut c_void) {
    // SAFETY: registered with the stable Events allocation.
    unsafe { enqueue(userdata, || Ok(Event::Bell)) }
}

pub(crate) unsafe extern "C" fn on_title(terminal: sys::GhosttyTerminal, userdata: *mut c_void) {
    // SAFETY: title reads are allowed inside this callback; copy before returning.
    unsafe {
        enqueue(userdata, || {
            terminal_string(terminal, sys::GHOSTTY_TERMINAL_DATA_TITLE).map(Event::TitleChanged)
        })
    }
}

pub(crate) unsafe extern "C" fn on_pwd(terminal: sys::GhosttyTerminal, userdata: *mut c_void) {
    // SAFETY: PWD reads are allowed inside this callback; copy before returning.
    unsafe {
        enqueue(userdata, || {
            terminal_string(terminal, sys::GHOSTTY_TERMINAL_DATA_PWD)
                .map(Event::WorkingDirectoryChanged)
        })
    }
}

pub(crate) unsafe extern "C" fn on_reset(_: sys::GhosttyTerminal, userdata: *mut c_void) {
    // SAFETY: registered with the stable Events allocation.
    unsafe { enqueue(userdata, || Ok(Event::Reset)) }
}

pub(crate) unsafe extern "C" fn on_hold(
    terminal: sys::GhosttyTerminal,
    userdata: *mut c_void,
    held: bool,
) {
    // SAFETY: this callback is synchronous. It only reads native state and owns
    // the resulting snapshot; it never re-enters the parser or retains C refs.
    let events = unsafe { &mut *userdata.cast::<Events>() };
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<()> {
        events.held = if held {
            events.hold_generation = events.hold_generation.wrapping_add(1);
            let mut total_rows = 0usize;
            check(unsafe {
                sys::ghostty_terminal_get(
                    terminal,
                    sys::GHOSTTY_TERMINAL_DATA_TOTAL_ROWS,
                    (&mut total_rows as *mut usize).cast(),
                )
            })?;
            // SAFETY: freeze screen identity at the same boundary as the frame.
            let alternate_screen = unsafe { terminal_alternate_screen(terminal) }?;
            let renderer = match events.hold_renderer.as_mut() {
                Some(renderer) => renderer,
                None => events.hold_renderer.insert(render::RenderState::new()?),
            };
            let frame = unsafe { renderer.capture_raw(terminal) }?;
            Some(RenderHold {
                frame: std::sync::Arc::new(frame),
                total_rows,
                alternate_screen,
                since: std::time::Instant::now(),
            })
        } else {
            None
        };
        Ok(())
    }));
    if !matches!(result, Ok(Ok(()))) {
        events.failed = true;
    }
}

pub(crate) unsafe extern "C" fn on_size(
    terminal: sys::GhosttyTerminal,
    _: *mut c_void,
    size: *mut sys::GhosttySizeReportSize,
) -> bool {
    // SAFETY: callback supplies writable output; each key has the matching type.
    unsafe {
        if size.is_null() {
            return false;
        }
        let Ok((cols, rows)) = terminal_size(terminal) else {
            return false;
        };
        // NSH currently measures points, not device pixels: report unknown.
        *size = sys::GhosttySizeReportSize {
            columns: cols,
            rows,
            cell_width: 0,
            cell_height: 0,
        };
    }
    true
}
