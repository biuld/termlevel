//! Encodes macOS `NSEvent` keyboard events into Ghostty protocol `KeyEvent`s.

use super::keymap;
use objc2_app_kit::{NSEvent, NSEventModifierFlags, NSEventType};
use std::collections::HashMap;
use termlevel_protocol::input::{KeyEvent, raw::*};

pub(in crate::session_view::platform::macos) fn is_printable(s: &str) -> bool {
    !s.is_empty()
        && s.chars()
            .all(|c| !c.is_control() && !(0xf700..=0xf8ff).contains(&(c as u32)))
}

/// Extracts printable layout text from `event` ignoring Control/Command modifiers.
pub(in crate::session_view::platform::macos) fn layout_text(event: &NSEvent) -> String {
    let flags = event.modifierFlags();
    let value = event
        .charactersByApplyingModifiers(
            flags & !(NSEventModifierFlags::Control | NSEventModifierFlags::Command),
        )
        .map(|s| s.to_string())
        .unwrap_or_default();
    if is_printable(&value) {
        value
    } else {
        String::new()
    }
}

/// Encodes a `KeyDown` event into a Ghostty `KeyEvent` and records it in `held`.
///
/// When `text_override` is `Some`, uses that text (for example from AppKit's
/// `insertText:`); otherwise derives printable layout text from the `NSEvent`.
pub(in crate::session_view::platform::macos) fn encode_key_down(
    event: &NSEvent,
    text_override: Option<&str>,
    held: &mut HashMap<u16, Option<char>>,
) -> (KeyEvent<'static>, String) {
    let code = event.keyCode();
    let flags = event.modifierFlags();
    let key = keymap::physical_key(code);
    let action = if event.isARepeat() {
        GHOSTTY_KEY_ACTION_REPEAT
    } else {
        GHOSTTY_KEY_ACTION_PRESS
    };
    let owned_text = match text_override {
        Some(text) => text.to_owned(),
        None => layout_text(event),
    };
    let unshifted = event
        .charactersByApplyingModifiers(NSEventModifierFlags::empty())
        .map(|s| s.to_string())
        .and_then(|s| s.chars().next())
        .filter(|c| !c.is_control());
    let modifiers = keymap::mods(flags);
    let consumed_modifiers = if !owned_text.is_empty() {
        modifiers & (GHOSTTY_MODS_SHIFT | GHOSTTY_MODS_ALT) as u16
    } else {
        0
    };
    held.insert(code, unshifted);
    let mut encoded = KeyEvent::press(key, "");
    encoded.action = action;
    encoded.unshifted_codepoint = unshifted;
    encoded.modifiers = modifiers;
    encoded.consumed_modifiers = consumed_modifiers;
    (encoded, owned_text)
}

/// Encodes a `KeyUp` event if the matching key press was encoded to the PTY.
pub(in crate::session_view::platform::macos) fn encode_key_up(
    event: &NSEvent,
    held: &mut HashMap<u16, Option<char>>,
) -> Option<KeyEvent<'static>> {
    let code = event.keyCode();
    let unshifted = held.remove(&code)?;
    let flags = event.modifierFlags();
    let mut encoded = KeyEvent::press(keymap::physical_key(code), "");
    encoded.action = GHOSTTY_KEY_ACTION_RELEASE;
    encoded.unshifted_codepoint = unshifted;
    encoded.modifiers = keymap::mods(flags);
    encoded.consumed_modifiers = 0;
    Some(encoded)
}

/// Encodes a `FlagsChanged` modifier press/release event.
pub(in crate::session_view::platform::macos) fn encode_flags_changed(
    event: &NSEvent,
    held: &mut HashMap<u16, Option<char>>,
) -> Option<KeyEvent<'static>> {
    if event.r#type() != NSEventType::FlagsChanged {
        return None;
    }
    let code = event.keyCode();
    let flags = event.modifierFlags();
    let mask = match code {
        56 | 60 => NSEventModifierFlags::Shift,
        59 | 62 => NSEventModifierFlags::Control,
        58 | 61 => NSEventModifierFlags::Option,
        54 | 55 => NSEventModifierFlags::Command,
        57 => NSEventModifierFlags::CapsLock,
        _ => return None,
    };
    let action = if !flags.contains(mask) || held.contains_key(&code) {
        GHOSTTY_KEY_ACTION_RELEASE
    } else {
        GHOSTTY_KEY_ACTION_PRESS
    };
    let unshifted = if action == GHOSTTY_KEY_ACTION_RELEASE {
        held.remove(&code)?
    } else {
        held.insert(code, None);
        None
    };
    let mut encoded = KeyEvent::press(keymap::physical_key(code), "");
    encoded.action = action;
    encoded.unshifted_codepoint = unshifted;
    encoded.modifiers = keymap::mods(flags);
    encoded.consumed_modifiers = 0;
    Some(encoded)
}

/// Whether a key-down with no active marked text should bypass `interpretKeyEvents:`
/// and be encoded directly for Ghostty.
pub(in crate::session_view::platform::macos) fn bypasses_ime(
    code: u16,
    flags: NSEventModifierFlags,
    raw_characters: &str,
) -> bool {
    if flags.intersects(NSEventModifierFlags::Control | NSEventModifierFlags::Command) {
        return true;
    }
    // Option+key navigates words in shells (ESC b / ESC f / ESC d) on both ASCII
    // and CJK input sources, except dead keys where AppKit produces empty characters.
    if flags.contains(NSEventModifierFlags::Option) {
        return !raw_characters.is_empty();
    }
    // Non-character control/navigation/function keys (except Space, which full-width
    // Chinese mode can map to U+3000) go straight to Ghostty when not composing.
    code != 49 && !keymap::character_key(code)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bypasses_ime_handles_modifiers_dead_keys_and_space() {
        assert!(!bypasses_ime(0, NSEventModifierFlags::empty(), "a"));
        assert!(!bypasses_ime(0, NSEventModifierFlags::Shift, "A"));
        assert!(!bypasses_ime(49, NSEventModifierFlags::empty(), " "));
        assert!(bypasses_ime(36, NSEventModifierFlags::empty(), "\r"));
        assert!(bypasses_ime(53, NSEventModifierFlags::empty(), "\u{1b}"));
        assert!(bypasses_ime(123, NSEventModifierFlags::empty(), ""));
        assert!(bypasses_ime(0, NSEventModifierFlags::Control, "\u{1}"));
        assert!(bypasses_ime(0, NSEventModifierFlags::Command, "a"));
        assert!(bypasses_ime(11, NSEventModifierFlags::Option, "∫"));
        // Dead key with Option held (empty characters) still enters IME.
        assert!(!bypasses_ime(14, NSEventModifierFlags::Option, ""));
    }
}
