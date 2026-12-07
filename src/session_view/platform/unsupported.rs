//! Explicit extension point for a future native terminal backend. This is a
//! placeholder, not a renderer or a claim of working non-macOS PTY support.
use crate::{session_view::paint::Scene, sessions::SessionHandle};
use nsh_core::prelude::*;
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicU8},
};

pub(in crate::session_view) struct SurfaceBinding;

impl SurfaceBinding {
    pub(in crate::session_view) fn new(
        _session: &Arc<SessionHandle>,
        _wake: Arc<tokio::sync::Notify>,
    ) -> Arc<Self> {
        Arc::new(Self)
    }
    pub(in crate::session_view) fn id(&self) -> u64 {
        0
    }
    pub(in crate::session_view) fn set_active(&self, _active: bool) {}
    pub(in crate::session_view) fn set_visible(&self, _visible: bool) {}
    pub(in crate::session_view) fn set_input_blocked(&self, _blocked: bool) {}
    pub(in crate::session_view) fn is_focused(&self) -> bool {
        false
    }
    pub(in crate::session_view) fn is_composing(&self) -> bool {
        false
    }
    pub(in crate::session_view) fn follow_epoch(&self) -> u64 {
        0
    }
    pub(in crate::session_view) fn capture_epoch(&self) -> u64 {
        0
    }
    pub(in crate::session_view) fn focus_request_epoch(&self) -> u64 {
        0
    }
}

pub(in crate::session_view) fn focus_surface(_id: u64) {}
pub(in crate::session_view) fn blur_surface(_id: u64) {}

pub(in crate::session_view) fn surface(
    _scene: impl Fn() -> Scene + 'static,
    _visible: impl Fn() -> bool + 'static,
    label: impl Fn() -> SharedString + 'static,
    _binding_id: u64,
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
