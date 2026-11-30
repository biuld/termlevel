//! Explicit extension point for a future native terminal backend. This is a
//! placeholder, not a renderer or a claim of working non-macOS PTY support.
use crate::{session_view::paint::Scene, sessions::SessionHandle};
use nsh_core::prelude::*;
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicU8},
};

pub(in crate::session_view) fn surface(
    _scene: impl Fn() -> Scene + 'static,
    _visible: impl Fn() -> bool + 'static,
    label: impl Fn() -> SharedString + 'static,
) -> impl IntoElement {
    view()
        .absolute()
        .inset_0()
        .role(AccessibilityRole::Text)
        .label(label)
        .pointer_events(PointerEvents::None)
        .child(text(
            "Terminal rendering is not available on this platform yet.",
        ))
        .into_element()
}

pub(in crate::session_view) fn install_input(
    _session: Arc<SessionHandle>,
    _active: Prop<bool>,
    _cw: Memo<Points>,
    _lh: Prop<Points>,
) {
    // NSH shortcut and field-editor input remains the portable fallback.
}

pub(in crate::session_view) fn install_modifier_gestures(
    _fired: Arc<AtomicU8>,
    _gate: Arc<AtomicBool>,
    _target: Arc<AtomicU8>,
) -> Box<dyn FnOnce()> {
    Box::new(|| {})
}

pub(in crate::session_view) fn synthetic_keys() -> bool {
    true
}

pub(in crate::session_view) fn command_down() -> bool {
    false
}

pub(crate) fn take_ime_escape_suppressed() -> bool {
    false
}

#[cfg(debug_assertions)]
pub(in crate::session_view) fn track(_id: String, _input: ElementRef, _cursor: ElementRef) {}
