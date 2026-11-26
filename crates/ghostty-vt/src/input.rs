use super::{
    Error, Event, PasteOutcome, PasteSource, Result, Terminal, buffer, check, handle, sys,
};
use std::{ffi::c_void, mem::size_of};

handle!(
    KeyEncoder,
    sys::GhosttyKeyEncoder,
    sys::ghostty_key_encoder_new,
    sys::ghostty_key_encoder_free
);
handle!(
    MouseEncoder,
    sys::GhosttyMouseEncoder,
    sys::ghostty_mouse_encoder_new,
    sys::ghostty_mouse_encoder_free
);
handle!(
    KeyHandle,
    sys::GhosttyKeyEvent,
    sys::ghostty_key_event_new,
    sys::ghostty_key_event_free
);
handle!(
    MouseHandle,
    sys::GhosttyMouseEvent,
    sys::ghostty_mouse_event_new,
    sys::ghostty_mouse_event_free
);

/// An input event. Numeric key/action/modifier values are the `GHOSTTY_KEY_*`,
/// `GHOSTTY_KEY_ACTION_*` and `GHOSTTY_MODS_*` constants from [`crate::raw`].
/// Unknown keys/actions return an error, never become unchecked Rust enums.
#[derive(Debug, Clone)]
pub struct KeyEvent<'a> {
    pub key: sys::GhosttyKey,
    pub action: sys::GhosttyKeyAction,
    pub modifiers: u16,
    pub consumed_modifiers: u16,
    /// Layout-produced text before Ctrl/Meta transforms. Empty for function keys.
    pub text: &'a str,
    /// The platform's base character for this key, needed for Kitty encoding.
    /// Supply it for character keys; shifted text alone cannot reconstruct it.
    pub unshifted_codepoint: Option<char>,
    pub composing: bool,
}
impl<'a> KeyEvent<'a> {
    pub fn press(key: sys::GhosttyKey, text: &'a str) -> Self {
        Self {
            key,
            action: sys::GHOSTTY_KEY_ACTION_PRESS,
            modifiers: 0,
            consumed_modifiers: 0,
            text,
            unshifted_codepoint: None,
            composing: false,
        }
    }
}

/// Coordinates are pixels relative to the unpadded terminal content origin.
#[derive(Debug, Clone, Copy)]
pub struct MouseEvent {
    pub action: sys::GhosttyMouseAction,
    pub button: Option<sys::GhosttyMouseButton>,
    pub modifiers: u16,
    pub x: f32,
    pub y: f32,
    pub any_button_pressed: bool,
}

impl Terminal {
    fn sync_key_encoder(&mut self, option_as_alt: bool) -> Result<()> {
        // SAFETY: live owned handles and matching option type.
        unsafe {
            check(sys::ghostty_key_encoder_set_from_terminal(
                self.key_encoder.0,
                self.handle.0,
            ))?;
            let option = if option_as_alt {
                sys::GHOSTTY_OPTION_AS_ALT_TRUE
            } else {
                sys::GHOSTTY_OPTION_AS_ALT_FALSE
            };
            check(sys::ghostty_key_encoder_set(
                self.key_encoder.0,
                sys::GHOSTTY_KEY_ENCODER_OPT_MACOS_OPTION_AS_ALT,
                (&option as *const sys::GhosttyOptionAsAlt).cast(),
            ))
        }
    }

    fn encode_key_into(&mut self, event: &KeyEvent<'_>, out: &mut Vec<u8>) -> Result<()> {
        if event
            .text
            .chars()
            .any(|c| c <= '\u{1f}' || c == '\u{7f}' || ('\u{f700}'..='\u{f8ff}').contains(&c))
        {
            return Err(Error(sys::GHOSTTY_INVALID_VALUE));
        }
        let native = self.key_handle.0;
        // SAFETY: live owned handles; event.text is borrowed only during this call.
        // Clear utf8 pointer before returning so no dangling pointer persists in the handle.
        let encode_result = unsafe {
            check(sys::ghostty_key_event_set_key(native, event.key))?;
            check(sys::ghostty_key_event_set_action(native, event.action))?;
            check(sys::ghostty_key_event_set_mods(native, event.modifiers))?;
            check(sys::ghostty_key_event_set_consumed_mods(
                native,
                event.consumed_modifiers,
            ))?;
            check(sys::ghostty_key_event_set_composing(
                native,
                event.composing,
            ))?;
            check(sys::ghostty_key_event_set_unshifted_codepoint(
                native,
                event.unshifted_codepoint.map_or(0, |c| c as u32),
            ))?;
            check(sys::ghostty_key_event_set_utf8(
                native,
                sys::GhosttyString {
                    ptr: event.text.as_ptr(),
                    len: event.text.len(),
                },
            ))?;
            let mut stack = [0u8; 64];
            let mut written = 0;
            let code = sys::ghostty_key_encoder_encode(
                self.key_encoder.0,
                native,
                stack.as_mut_ptr(),
                stack.len(),
                &mut written,
            );
            if code == sys::GHOSTTY_SUCCESS {
                if let Some(slice) = stack.get(..written) {
                    out.extend_from_slice(slice);
                    Ok(())
                } else {
                    Err(Error(sys::GHOSTTY_INVALID_VALUE))
                }
            } else if code == sys::GHOSTTY_OUT_OF_SPACE {
                let mut extra = vec![0u8; written];
                let mut retry_written = 0;
                check(sys::ghostty_key_encoder_encode(
                    self.key_encoder.0,
                    native,
                    extra.as_mut_ptr(),
                    extra.len(),
                    &mut retry_written,
                ))?;
                if retry_written > extra.len() {
                    Err(Error(sys::GHOSTTY_INVALID_VALUE))
                } else {
                    out.extend_from_slice(&extra[..retry_written]);
                    Ok(())
                }
            } else {
                Err(Error(code))
            }
        };
        let _ = unsafe {
            sys::ghostty_key_event_set_utf8(
                native,
                sys::GhosttyString {
                    ptr: std::ptr::null(),
                    len: 0,
                },
            )
        };
        encode_result
    }

    /// Encode for the terminal's current legacy/Kitty mode without sending it.
    /// `option_as_alt` is an explicit host preference, not terminal state.
    pub fn encode_key(&mut self, event: &KeyEvent<'_>, option_as_alt: bool) -> Result<Vec<u8>> {
        self.sync_key_encoder(option_as_alt)?;
        let mut out = Vec::new();
        self.encode_key_into(event, &mut out)?;
        Ok(out)
    }

    /// Encode committed text in one pass, synchronizing the key encoder once.
    pub fn encode_text(&mut self, text: &str, option_as_alt: bool) -> Result<Vec<u8>> {
        self.sync_key_encoder(option_as_alt)?;
        let mut out = Vec::with_capacity(text.len());
        for ch in text.chars() {
            if ch.is_ascii_control() {
                out.push(ch as u8);
                continue;
            }
            let mut bytes = [0; 4];
            let mut event =
                KeyEvent::press(sys::GHOSTTY_KEY_UNIDENTIFIED, ch.encode_utf8(&mut bytes));
            event.unshifted_codepoint = Some(ch);
            self.encode_key_into(&event, &mut out)?;
        }
        Ok(out)
    }

    /// Encode a mouse event for the currently negotiated protocol. The caller
    /// supplies actual cell pixel dimensions; unknown dimensions are rejected.
    /// Motion deduplication is disabled in this first wrapper.
    pub fn encode_mouse(
        &mut self,
        event: MouseEvent,
        cell_width: u32,
        cell_height: u32,
    ) -> Result<Vec<u8>> {
        if !event.x.is_finite()
            || !event.y.is_finite()
            || event.x < 0.0
            || event.y < 0.0
            || cell_width == 0
            || cell_height == 0
        {
            return Err(Error(sys::GHOSTTY_INVALID_VALUE));
        }
        let (cols, rows) = self.size()?;
        let size = sys::GhosttyMouseEncoderSize {
            size: size_of::<sys::GhosttyMouseEncoderSize>(),
            screen_width: u32::from(cols)
                .checked_mul(cell_width)
                .ok_or(Error(sys::GHOSTTY_INVALID_VALUE))?,
            screen_height: u32::from(rows)
                .checked_mul(cell_height)
                .ok_or(Error(sys::GHOSTTY_INVALID_VALUE))?,
            cell_width,
            cell_height,
            ..Default::default()
        };
        let native = self.mouse_handle.0;
        // SAFETY: matching option types and valid owned handles. C validates enum values.
        unsafe {
            check(sys::ghostty_mouse_event_set_action(native, event.action))?;
            if let Some(button) = event.button {
                check(sys::ghostty_mouse_event_set_button(native, button))?;
            } else {
                check(sys::ghostty_mouse_event_clear_button(native))?;
            }
            check(sys::ghostty_mouse_event_set_mods(native, event.modifiers))?;
            check(sys::ghostty_mouse_event_set_position(
                native,
                sys::GhosttyMousePosition {
                    x: event.x,
                    y: event.y,
                },
            ))?;
            check(sys::ghostty_mouse_encoder_set_from_terminal(
                self.mouse_encoder.0,
                self.handle.0,
            ))?;
            check(sys::ghostty_mouse_encoder_set(
                self.mouse_encoder.0,
                sys::GHOSTTY_MOUSE_ENCODER_OPT_SIZE,
                (&size as *const sys::GhosttyMouseEncoderSize).cast(),
            ))?;
            check(sys::ghostty_mouse_encoder_set(
                self.mouse_encoder.0,
                sys::GHOSTTY_MOUSE_ENCODER_OPT_ANY_BUTTON_PRESSED,
                (&event.any_button_pressed as *const bool).cast(),
            ))?;
        }
        // Encode once: no size-query call that could consume motion state.
        let mut output = [0u8; 128];
        let mut written = 0;
        // SAFETY: output is a writable buffer of the advertised capacity.
        check(unsafe {
            sys::ghostty_mouse_encoder_encode(
                self.mouse_encoder.0,
                native,
                output.as_mut_ptr(),
                output.len(),
                &mut written,
            )
        })?;
        output
            .get(..written)
            .map(<[u8]>::to_vec)
            .ok_or(Error(sys::GHOSTTY_INVALID_VALUE))
    }

    /// Check a DEC private mode by number, e.g. 1004 (focus), 2004 (paste).
    pub fn dec_mode(&self, number: u16) -> Result<bool> {
        if number > 32767 {
            return Err(Error(sys::GHOSTTY_INVALID_VALUE));
        }
        let mut config = sys::GhosttyTerminalModeConfig {
            mode: sys::ghostty_mode_new(number, false),
            value: false,
        };
        // SAFETY: MODE uses this exact initialized in/out struct.
        check(unsafe {
            sys::ghostty_terminal_get(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_DATA_MODE,
                (&mut config as *mut sys::GhosttyTerminalModeConfig).cast(),
            )
        })?;
        Ok(config.value)
    }

    /// Return nothing unless the program requested focus reports (mode 1004).
    pub fn encode_focus(&self, focused: bool) -> Result<Vec<u8>> {
        if !self.dec_mode(1004)? {
            return Ok(Vec::new());
        }
        let event = if focused {
            sys::GHOSTTY_FOCUS_GAINED
        } else {
            sys::GHOSTTY_FOCUS_LOST
        };
        // SAFETY: valid event and buffer storage supplied by buffer().
        buffer(|data, len, written| unsafe { sys::ghostty_focus_encode(event, data, len, written) })
    }

    /// Paste text through the terminal's state-aware path.
    ///
    /// A `Clipboard` source becomes a Kitty paste event when mode 5522 is
    /// enabled and a clipboard read callback is installed; otherwise it is
    /// framed per mode 2004. `Text` never becomes a paste event. Unsafe text
    /// is refused unless `allow_unsafe` is set.
    pub fn paste(
        &mut self,
        text: &str,
        source: PasteSource,
        allow_unsafe: bool,
    ) -> Result<PasteOutcome> {
        #[repr(C)]
        struct MimeData {
            ptr: *const u8,
            len: usize,
        }
        unsafe extern "C" fn read_mime(
            userdata: *mut c_void,
            _: sys::GhosttyString,
            writer: sys::GhosttyWriter,
        ) -> bool {
            // SAFETY: userdata points at the MimeData alive for this call.
            let data = unsafe { &*userdata.cast::<MimeData>() };
            match writer.write {
                // SAFETY: the writer borrows its output for the call only.
                Some(write) => unsafe { write(writer.userdata, data.ptr, data.len) },
                None => false,
            }
        }
        let mut data = MimeData {
            ptr: text.as_ptr(),
            len: text.len(),
        };
        let mimes = [sys::GhosttyString {
            ptr: b"text/plain".as_ptr(),
            len: 10,
        }];
        let paste = sys::GhosttyPaste {
            size: size_of::<sys::GhosttyPaste>(),
            location: sys::GHOSTTY_CLIPBOARD_LOCATION_STANDARD,
            source: match source {
                PasteSource::Clipboard => sys::GHOSTTY_PASTE_SOURCE_CLIPBOARD,
                PasteSource::Text => sys::GHOSTTY_PASTE_SOURCE_TEXT,
            },
            mimes: mimes.as_ptr(),
            mimes_len: mimes.len(),
            reader: sys::GhosttyMimeReader {
                read: Some(read_mime),
                userdata: (&mut data as *mut MimeData).cast(),
            },
            allow_unsafe,
        };
        let before = self.events.get_mut().queue.len();
        let mut pasted = false;
        // SAFETY: a live terminal; the request and reader outlive the call.
        check(unsafe { sys::ghostty_terminal_paste(self.handle.0, &paste, &mut pasted) })?;
        let queue = &mut self.events.get_mut().queue;
        let mut bytes = Vec::new();
        for event in queue.split_off(before) {
            match event {
                Event::WritePty(written) => bytes.extend(written),
                other => queue.push(other),
            }
        }
        Ok(PasteOutcome { pasted, bytes })
    }

    /// Sanitize and frame a plain-text paste according to mode 2004. This does
    /// not access the system clipboard or implement Kitty clipboard events.
    pub fn encode_paste(&self, text: &str) -> Result<Vec<u8>> {
        let bracketed = self.dec_mode(2004)?;
        let mut input = text.as_bytes().to_vec();
        // SAFETY: upstream documents in-place sanitization as idempotent, so
        // repeating it after the size query is valid. No pointers are retained.
        buffer(|data, len, written| unsafe {
            sys::ghostty_paste_encode(
                input.as_mut_ptr().cast(),
                input.len(),
                bracketed,
                data,
                len,
                written,
            )
        })
    }
}
