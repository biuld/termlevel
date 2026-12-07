//! Shared AppKit helpers for the macOS input, gesture and test modules.

use crate::gestures::ModifierKey;
#[cfg(debug_assertions)]
use objc2::MainThreadMarker;
use objc2::{Message, ProtocolType, msg_send, rc::Retained, runtime::AnyObject};
#[cfg(debug_assertions)]
use objc2_app_kit::NSApplication;
use objc2_app_kit::{NSAccessibility, NSEvent, NSTextInputClient, NSTextView, NSView, NSWindow};
use objc2_foundation::NSObjectProtocol;

/// Owns a local AppKit event monitor and removes it on drop.
pub(super) struct EventMonitor(Retained<AnyObject>);

impl EventMonitor {
    pub(super) fn new(monitor: Retained<AnyObject>) -> Self {
        Self(monitor)
    }
}

impl Drop for EventMonitor {
    fn drop(&mut self) {
        unsafe { NSEvent::removeMonitor(&self.0) }
    }
}

/// Depth-first search for the first descendant view matching `predicate`.
pub(super) fn find_descendant(
    view: &NSView,
    predicate: &mut impl FnMut(&NSView) -> bool,
) -> Option<Retained<NSView>> {
    if predicate(view) {
        return Some(view.retain());
    }
    let children = view.subviews();
    (0..children.count())
        .find_map(|index| find_descendant(&children.objectAtIndex(index), predicate))
}

pub(super) fn find_view_by_id(root: &NSView, id: &str) -> Option<Retained<NSView>> {
    find_descendant(root, &mut |view| {
        view.accessibilityIdentifier()
            .is_some_and(|ident| ident.to_string() == id)
    })
}

#[cfg(debug_assertions)]
pub(super) fn find_view_with_prefix(root: &NSView, prefix: &str) -> Option<Retained<NSView>> {
    find_descendant(root, &mut |view| {
        view.accessibilityIdentifier()
            .is_some_and(|ident| ident.to_string().starts_with(prefix))
    })
}

#[cfg(debug_assertions)]
pub(super) fn find_in_windows<T>(
    mtm: MainThreadMarker,
    mut f: impl FnMut(&NSWindow, &NSView) -> Option<T>,
) -> Option<T> {
    let windows = NSApplication::sharedApplication(mtm).windows();
    (0..windows.count()).find_map(|index| {
        let window = windows.objectAtIndex(index);
        let root = window.contentView()?;
        f(&window, &root)
    })
}

/// Whether the window's active first responder is an AppKit text editor
/// (FindBar, Search, Rename, Settings) rather than a terminal surface.
pub(super) fn window_has_foreign_text_focus(window: &NSWindow) -> bool {
    window
        .firstResponder()
        .is_some_and(|responder| responder.downcast_ref::<NSTextView>().is_some())
}

/// Whether the window's active first responder conforms to `NSTextInputClient`
/// (including `TermlevelTerminalSurface` and `NSTextView`) and has uncommitted
/// IME marked text.
pub(super) fn window_has_marked_text(window: &NSWindow) -> bool {
    let Some(responder) = window.firstResponder() else {
        return false;
    };
    let Some(protocol) = <dyn NSTextInputClient>::protocol() else {
        return false;
    };
    if !responder.conformsToProtocol(protocol) {
        return false;
    }
    // SAFETY: `responder` conforms to `NSTextInputClient` and runs on the main thread.
    unsafe { msg_send![&*responder, hasMarkedText] }
}

/// Maps macOS virtual key codes for modifier keys to [`ModifierKey`].
pub(super) fn modifier_key(code: u16) -> Option<ModifierKey> {
    match code {
        56 | 60 => Some(ModifierKey::Shift),
        59 | 62 => Some(ModifierKey::Control),
        58 | 61 => Some(ModifierKey::Option),
        54 | 55 => Some(ModifierKey::Command),
        _ => None,
    }
}
