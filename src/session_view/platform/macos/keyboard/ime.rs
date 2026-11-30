//! Carbon Text Input Source (TIS) ASCII-capability detection for IME handoff.
//!
//! Queries `TISCopyCurrentKeyboardInputSource` lazily on the main thread and
//! caches the boolean until macOS posts `kTISNotifySelectedKeyboardInputSourceChanged`.

use objc2_app_kit::NSEventModifierFlags;
use std::{cell::Cell, ffi::c_void};

#[link(name = "Carbon", kind = "framework")]
unsafe extern "C" {
    fn TISCopyCurrentKeyboardInputSource() -> *const c_void;
    fn TISGetInputSourceProperty(source: *const c_void, key: *const c_void) -> *const c_void;
    static kTISPropertyInputSourceIsASCIICapable: *const c_void;
    static kTISNotifySelectedKeyboardInputSourceChanged: *const c_void;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFBooleanGetValue(value: *const c_void) -> u8;
    fn CFRelease(value: *const c_void);
    fn CFNotificationCenterGetDistributedCenter() -> *const c_void;
    fn CFNotificationCenterAddObserver(
        center: *const c_void,
        observer: *const c_void,
        callback: extern "C" fn(
            *const c_void,
            *mut c_void,
            *const c_void,
            *const c_void,
            *const c_void,
        ),
        name: *const c_void,
        object: *const c_void,
        suspension_behavior: isize,
    );
}

const CF_NOTIFICATION_SUSPENSION_BEHAVIOR_DELIVER_IMMEDIATELY: isize = 4;

thread_local! {
    static OBSERVER_INSTALLED: Cell<bool> = const { Cell::new(false) };
    static ASCII_CAPABLE: Cell<Option<bool>> = const { Cell::new(None) };
}

extern "C" fn on_input_source_changed(
    _center: *const c_void,
    _observer: *mut c_void,
    _name: *const c_void,
    _object: *const c_void,
    _user_info: *const c_void,
) {
    ASCII_CAPABLE.with(|cached| cached.set(None));
}

fn ensure_observer() {
    OBSERVER_INSTALLED.with(|installed| {
        if installed.replace(true) {
            return;
        }
        // SAFETY: Called on the main thread; the observer token is a static address
        // valid for the lifetime of the process.
        unsafe {
            let center = CFNotificationCenterGetDistributedCenter();
            if !center.is_null() {
                CFNotificationCenterAddObserver(
                    center,
                    on_input_source_changed as *const c_void,
                    on_input_source_changed,
                    kTISNotifySelectedKeyboardInputSourceChanged,
                    std::ptr::null(),
                    CF_NOTIFICATION_SUSPENSION_BEHAVIOR_DELIVER_IMMEDIATELY,
                );
            }
        }
    });
}

fn query_ascii_input_source() -> bool {
    // SAFETY: Main thread only; copy is released, property is a borrowed CFBoolean.
    unsafe {
        let source = TISCopyCurrentKeyboardInputSource();
        if source.is_null() {
            return true;
        }
        let value = TISGetInputSourceProperty(source, kTISPropertyInputSourceIsASCIICapable);
        let result = !value.is_null() && CFBooleanGetValue(value) != 0;
        CFRelease(source);
        result
    }
}

pub(super) fn ascii_input_source() -> bool {
    ensure_observer();
    ASCII_CAPABLE.with(|cached| {
        if let Some(value) = cached.get() {
            return value;
        }
        let value = query_ascii_input_source();
        cached.set(Some(value));
        value
    })
}

/// Returns true when a character key event should pass through to AppKit's IME
/// field editor instead of being encoded directly by Ghostty.
pub(super) fn defer_character_to_ime(flags: NSEventModifierFlags) -> bool {
    if super::physical_keys() {
        return false;
    }
    defer_flags_to_ime(flags, ascii_input_source())
}

fn defer_flags_to_ime(flags: NSEventModifierFlags, ascii_source: bool) -> bool {
    !flags.intersects(
        NSEventModifierFlags::Control
            | NSEventModifierFlags::Option
            | NSEventModifierFlags::Command,
    ) && !ascii_source
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn option_control_and_command_bypass_ime_on_cjk_input_sources() {
        assert!(defer_flags_to_ime(NSEventModifierFlags::empty(), false));
        assert!(defer_flags_to_ime(NSEventModifierFlags::Shift, false));
        assert!(!defer_flags_to_ime(NSEventModifierFlags::Option, false));
        assert!(!defer_flags_to_ime(
            NSEventModifierFlags::Option | NSEventModifierFlags::Shift,
            false
        ));
        assert!(!defer_flags_to_ime(NSEventModifierFlags::Control, false));
        assert!(!defer_flags_to_ime(NSEventModifierFlags::Command, false));
        assert!(!defer_flags_to_ime(NSEventModifierFlags::empty(), true));
    }
}
