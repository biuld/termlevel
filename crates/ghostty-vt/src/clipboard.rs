//! Synchronous clipboard effects. Hosts provide a thread-safe, bounded adapter;
//! the C request and its reply never escape the callback lifetime.
use super::{CLIPBOARD_LIMIT, Result, Terminal, check, sys};
use std::{ffi::c_void, sync::Arc};

/// Synchronous host adapter. Implementations must be bounded and must not
/// reenter the terminal or wait for a thread that may be locking it.
pub trait Clipboard: Send + Sync {
    fn read(&self) -> Result<String>;
    fn write(&self, text: &str) -> Result<()>;

    /// Read for a request that already carries a session grant, such as the
    /// follow-up read after the user pasted in Kitty clipboard mode. The
    /// default keeps the host's normal read policy.
    fn read_granted(&self) -> Result<String> {
        self.read()
    }

    /// MIME types the host can provide. Terminals list these for Kitty
    /// clipboard requests without reading clipboard contents.
    fn mimes(&self) -> Vec<String> {
        vec!["text/plain".into()]
    }
}

const TEXT_MIMES: [&[u8]; 5] = [
    b"text/plain",
    b"text/plain;charset=utf-8",
    b"text/plain;charset=UTF-8",
    b"text/plain; charset=utf-8",
    b"text/plain; charset=UTF-8",
];

fn is_text_mime(mime: &[u8]) -> bool {
    TEXT_MIMES.contains(&mime)
}

impl Terminal {
    pub fn set_clipboard(&mut self, clipboard: Arc<dyn Clipboard>) -> Result<()> {
        self.events.get_mut().clipboard = Some(clipboard);
        unsafe {
            // SAFETY: exact callback function signatures; userdata lives with self.
            check(sys::ghostty_terminal_set(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_OPT_CLIPBOARD_WRITE,
                on_write as *const () as *const c_void,
            ))?;
            check(sys::ghostty_terminal_set(
                self.handle.0,
                sys::GHOSTTY_TERMINAL_OPT_CLIPBOARD_READ,
                on_read as *const () as *const c_void,
            ))
        }
    }
}
unsafe fn bytes<'a>(s: sys::GhosttyString) -> &'a [u8] {
    if s.len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(s.ptr, s.len) }
    }
}
unsafe extern "C" fn on_write(
    _: sys::GhosttyTerminal,
    userdata: *mut c_void,
    request: *const sys::GhosttyClipboardWrite,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| unsafe {
        let request = &*request;
        let Some(reply) = request.reply else { return };
        let mut result = sys::GHOSTTY_CLIPBOARD_WRITE_RESULT_DENIED;
        if request.location == sys::GHOSTTY_CLIPBOARD_LOCATION_STANDARD
            && let Some(host) = (&*userdata.cast::<super::callbacks::Events>())
                .clipboard
                .clone()
        {
            let contents = if request.contents_len == 0 {
                &[]
            } else {
                std::slice::from_raw_parts(request.contents, request.contents_len)
            };
            let text = contents.iter().find(|item| is_text_mime(bytes(item.mime)));
            result = if contents.is_empty() {
                match host.write("") {
                    Ok(()) => sys::GHOSTTY_CLIPBOARD_WRITE_RESULT_SUCCESS,
                    Err(_) => sys::GHOSTTY_CLIPBOARD_WRITE_RESULT_DENIED,
                }
            } else if let Some(text) = text {
                if text.data.len > CLIPBOARD_LIMIT {
                    sys::GHOSTTY_CLIPBOARD_WRITE_RESULT_UNSUPPORTED
                } else {
                    match std::str::from_utf8(bytes(text.data)) {
                        Ok(text) => match host.write(text) {
                            Ok(()) => sys::GHOSTTY_CLIPBOARD_WRITE_RESULT_SUCCESS,
                            Err(_) => sys::GHOSTTY_CLIPBOARD_WRITE_RESULT_DENIED,
                        },
                        Err(_) => sys::GHOSTTY_CLIPBOARD_WRITE_RESULT_INVALID_DATA,
                    }
                }
            } else {
                // The host adapter can only commit text atomically. Refusing
                // the whole write is safer than silently dropping a format.
                sys::GHOSTTY_CLIPBOARD_WRITE_RESULT_UNSUPPORTED
            };
        }
        let answer = sys::GhosttyClipboardWriteReply {
            size: size_of::<sys::GhosttyClipboardWriteReply>(),
            result,
            remember: false,
        };
        reply(request, &answer);
    }));
}
unsafe extern "C" fn on_read(
    _: sys::GhosttyTerminal,
    userdata: *mut c_void,
    request: *const sys::GhosttyClipboardRead,
) {
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| unsafe {
        let request = &*request;
        let Some(reply) = request.reply else { return };
        let host = (&*userdata.cast::<super::callbacks::Events>())
            .clipboard
            .clone();
        let mimes = if request.mimes_len == 0 {
            &[]
        } else {
            std::slice::from_raw_parts(request.mimes, request.mimes_len)
        };
        // A Kitty listing or OSC 52 query listing sends no MIME list. It is
        // answered without reading the clipboard so it cannot consume a
        // one-time grant or prompt for data the program did not request.
        let text_index = mimes.iter().position(|mime| is_text_mime(bytes(*mime)));
        let listing = mimes.is_empty();
        let supported = request.location == sys::GHOSTTY_CLIPBOARD_LOCATION_STANDARD
            && (listing || text_index.is_some());
        let available: Vec<String> = host
            .as_ref()
            .map(|host| host.mimes())
            .unwrap_or_else(|| vec!["text/plain".into()]);
        let available_strings: Vec<_> = available
            .iter()
            .map(|mime| sys::GhosttyString {
                ptr: mime.as_ptr(),
                len: mime.len(),
            })
            .collect();
        let mut result = sys::GHOSTTY_CLIPBOARD_READ_RESULT_UNSUPPORTED;
        let mut mime_bytes: Vec<u8> = Vec::new();
        let mut text = String::new();
        let mut has_contents = false;
        if supported {
            if let Some(host) = host {
                let read = if listing {
                    // The available list is the whole answer.
                    Ok(String::new())
                } else if request.granted {
                    host.read_granted()
                } else {
                    host.read()
                };
                match read {
                    Ok(value) if value.len() <= CLIPBOARD_LIMIT => {
                        mime_bytes = text_index
                            .map(|index| bytes(mimes[index]).to_vec())
                            .unwrap_or_else(|| b"text/plain".to_vec());
                        text = value;
                        has_contents = !listing;
                        result = sys::GHOSTTY_CLIPBOARD_READ_RESULT_SUCCESS;
                    }
                    _ => result = sys::GHOSTTY_CLIPBOARD_READ_RESULT_DENIED,
                }
            } else {
                result = sys::GHOSTTY_CLIPBOARD_READ_RESULT_DENIED;
            }
        }
        let contents = sys::GhosttyClipboardContent {
            mime: sys::GhosttyString {
                ptr: mime_bytes.as_ptr(),
                len: mime_bytes.len(),
            },
            data: sys::GhosttyString {
                ptr: text.as_ptr(),
                len: text.len(),
            },
        };
        let answer = sys::GhosttyClipboardReadReply {
            size: size_of::<sys::GhosttyClipboardReadReply>(),
            result,
            contents: &contents,
            contents_len: usize::from(
                result == sys::GHOSTTY_CLIPBOARD_READ_RESULT_SUCCESS && has_contents,
            ),
            available: available_strings.as_ptr(),
            available_len: available_strings.len(),
            // The host setting is the authorization policy. A session grant
            // is only recorded by an explicit future permission UI.
            remember: false,
        };
        reply(request, &answer);
    }));
}
