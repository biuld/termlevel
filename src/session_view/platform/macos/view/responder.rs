//! Keyboard and Edit-menu responder actions on `TermlevelTerminalSurface`.

use super::Surface;
use crate::session_view::platform::macos::keyboard::{encode, keymap, physical_keys};
use objc2::{
    DefinedClass,
    runtime::{Bool, ProtocolObject},
    sel,
};
use objc2_app_kit::{NSEvent, NSPasteboard, NSPasteboardTypeString, NSValidatedUserInterfaceItem};
use objc2_foundation::{NSArray, NSString};
use termlevel_protocol::input::raw::GHOSTTY_KEY_UNIDENTIFIED;

use super::text_input::KeyDispatch;

impl Surface {
    pub(super) fn handle_key_down(&self, event: &NSEvent) {
        let had_marked = self.has_marked_text();
        let code = event.keyCode();
        let flags = event.modifierFlags();
        let key = keymap::physical_key(code);

        if code == 53 {
            crate::session_view::platform::macos::note_escape_key_down(had_marked);
        }
        if !had_marked && keymap::reserved(key, flags) {
            return;
        }

        let Some(binding) = self.ivars().binding.borrow().clone() else {
            return;
        };
        let Some(session) = binding.session() else {
            return;
        };

        let raw_chars = event
            .characters()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let direct_bypass =
            !had_marked && (physical_keys() || encode::bypasses_ime(code, flags, &raw_chars));
        if direct_bypass {
            let mut input = self.ivars().input.borrow_mut();
            let (mut encoded, text) = encode::encode_key_down(event, None, &mut input.held);
            encoded.text = &text;
            session.key_input(&encoded);
            binding.note_follow();
            return;
        }

        {
            let mut input = self.ivars().input.borrow_mut();
            input.dispatch = KeyDispatch {
                in_key_down: true,
                inserted: Vec::new(),
                did_command: false,
            };
        }

        let events = NSArray::from_slice(&[event]);
        self.interpretKeyEvents(&events);

        let (inserted, has_marked) = {
            let mut input = self.ivars().input.borrow_mut();
            input.dispatch.in_key_down = false;
            (
                std::mem::take(&mut input.dispatch.inserted),
                input.preedit.is_some(),
            )
        };

        // Active IME composition owns the keystroke.
        if has_marked {
            self.ivars().input.borrow_mut().held.clear();
            return;
        }

        // Keystroke just ended composition (commit or cancel): emit committed text only.
        if had_marked {
            self.ivars().input.borrow_mut().held.clear();
            if !inserted.is_empty() {
                let committed = inserted.concat();
                if !committed.is_empty() {
                    session.text_input(&committed);
                    binding.note_follow();
                }
            }
            return;
        }

        // Direct text insertion outside composition (e.g. English letter, CJK punctuation,
        // full-width space, or third-party IME in English mode).
        if !inserted.is_empty() {
            let committed = inserted.concat();
            if committed.is_empty() {
                return;
            }
            if committed.chars().count() == 1 && key != GHOSTTY_KEY_UNIDENTIFIED {
                let mut input = self.ivars().input.borrow_mut();
                let (mut encoded, text) =
                    encode::encode_key_down(event, Some(&committed), &mut input.held);
                encoded.text = &text;
                session.key_input(&encoded);
            } else {
                session.text_input(&committed);
            }
            binding.note_follow();
            return;
        }

        // Unhandled command / dead key cancelled: encode physical key for Ghostty.
        let mut input = self.ivars().input.borrow_mut();
        let (mut encoded, text) = encode::encode_key_down(event, None, &mut input.held);
        encoded.text = &text;
        session.key_input(&encoded);
        binding.note_follow();
    }

    pub(super) fn handle_key_up(&self, event: &NSEvent) {
        if self.has_marked_text() {
            self.ivars().input.borrow_mut().held.clear();
            return;
        }
        let Some(binding) = self.ivars().binding.borrow().clone() else {
            return;
        };
        let Some(session) = binding.session() else {
            return;
        };
        let mut input = self.ivars().input.borrow_mut();
        if let Some(encoded) = encode::encode_key_up(event, &mut input.held) {
            session.key_input(&encoded);
        }
    }

    pub(super) fn handle_flags_changed(&self, event: &NSEvent) {
        if self.has_marked_text() {
            self.ivars().input.borrow_mut().held.clear();
            return;
        }
        let Some(binding) = self.ivars().binding.borrow().clone() else {
            return;
        };
        let Some(session) = binding.session() else {
            return;
        };
        let mut input = self.ivars().input.borrow_mut();
        if let Some(encoded) = encode::encode_flags_changed(event, &mut input.held) {
            session.key_input(&encoded);
        }
    }

    pub(super) fn handle_paste(&self) {
        self.discard_marked_text();
        let Some(binding) = self.ivars().binding.borrow().clone() else {
            return;
        };
        let Some(session) = binding.session() else {
            return;
        };
        let pb = NSPasteboard::generalPasteboard();
        // SAFETY: immutable AppKit pasteboard type constant on main thread.
        let text = pb
            .stringForType(unsafe { NSPasteboardTypeString })
            .map(|s| s.to_string());
        if let Some(text) = text
            && !text.is_empty()
        {
            session.paste(&text);
            binding.note_follow();
        }
    }

    pub(super) fn handle_copy(&self) {
        let Some(binding) = self.ivars().binding.borrow().clone() else {
            return;
        };
        let Some(session) = binding.session() else {
            return;
        };
        if session.render_held() {
            return;
        }
        if let Some(text) = session.selection_text() {
            let pb = NSPasteboard::generalPasteboard();
            pb.clearContents();
            // SAFETY: immutable AppKit pasteboard type constant on main thread.
            let _ = pb.setString_forType(&NSString::from_str(&text), unsafe {
                NSPasteboardTypeString
            });
        }
    }

    pub(super) fn handle_select_all(&self) {
        let Some(binding) = self.ivars().binding.borrow().clone() else {
            return;
        };
        let Some(session) = binding.session() else {
            return;
        };
        if session.render_held() {
            return;
        }
        session.select_all();
        binding.note_capture();
    }

    pub(super) fn validate_ui_item(
        &self,
        item: &ProtocolObject<dyn NSValidatedUserInterfaceItem>,
    ) -> Bool {
        match item.action() {
            Some(action)
                if action == sel!(paste:)
                    || action == sel!(pasteAsPlainText:)
                    || action == sel!(copy:)
                    || action == sel!(selectAll:) =>
            {
                Bool::YES
            }
            _ => Bool::NO,
        }
    }
}
