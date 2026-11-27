//! Auxiliary mouse buttons (middle / back / forward) forwarded to Ghostty.

use super::{super::appkit, keymap};
use crate::sessions::{MouseReport, SessionHandle};
use objc2::MainThreadMarker;
use objc2_app_kit::{NSEvent, NSEventModifierFlags, NSEventType};
use std::sync::{Mutex, Weak};
use termlevel_ghostty_vt::raw::*;

pub(super) fn process_mouse(
    event: &NSEvent,
    weak: &Weak<SessionHandle>,
    grid_id: &str,
    metrics: &Mutex<(f32, f32)>,
) -> bool {
    let Some(mtm) = MainThreadMarker::new() else {
        return false;
    };
    let Some(window) = event.window(mtm) else {
        return false;
    };
    let Some(root) = window.contentView() else {
        return false;
    };
    let Some(grid) = appkit::find_view_by_id(&root, grid_id) else {
        return false;
    };
    let p = grid.convertPoint_fromView(event.locationInWindow(), None);
    let bounds = grid.bounds();
    let visible = grid.visibleRect();
    let x = (p.x - bounds.origin.x) as f32;
    let mut y = (p.y - bounds.origin.y) as f32;
    if !grid.isFlipped() {
        y = bounds.size.height as f32 - y;
    }
    if x < 0.0 || y < 0.0 || x >= bounds.size.width as f32 || y >= bounds.size.height as f32 {
        return false;
    }
    if p.x < visible.origin.x
        || p.y < visible.origin.y
        || p.x >= visible.origin.x + visible.size.width
        || p.y >= visible.origin.y + visible.size.height
    {
        return false;
    }
    let flags = event.modifierFlags();
    if flags.contains(NSEventModifierFlags::Shift) {
        return false;
    }
    let Some(session) = weak.upgrade() else {
        return false;
    };
    let button = match event.buttonNumber() {
        2 => GHOSTTY_MOUSE_BUTTON_MIDDLE,
        3 => GHOSTTY_MOUSE_BUTTON_EIGHT,
        4 => GHOSTTY_MOUSE_BUTTON_NINE,
        _ => return false,
    };
    let (cw, lh) = *metrics.lock().unwrap();
    let w = cw.round().max(1.0);
    let h = lh.round().max(1.0);
    let pressed = event.r#type() == NSEventType::OtherMouseDown;
    let report = termlevel_ghostty_vt::MouseEvent {
        action: if pressed {
            GHOSTTY_MOUSE_ACTION_PRESS
        } else {
            GHOSTTY_MOUSE_ACTION_RELEASE
        },
        button: Some(button),
        modifiers: keymap::mods(flags),
        x: x / cw.max(1.0) * w,
        y: y / lh.max(1.0) * h,
        any_button_pressed: pressed,
    };
    matches!(
        session.mouse_reports(false, &[(report, 1)], w as u32, h as u32),
        MouseReport::Encoded
    )
}
