//! AppKit backend. All terminal NSView, CoreText and local-event-monitor code
//! lives here; none of these objects may cross the scene channel or own a PTY.

mod appkit;
mod gestures;
mod keyboard;
#[cfg(debug_assertions)]
pub(super) mod probe;
mod renderer;
mod view;

use crate::{
    session_view::{paint::Scene, presentation},
    sessions::SessionHandle,
};
use nsh_core::prelude::*;
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicU8, Ordering},
};

static IME_ESCAPE_SUPPRESSED: AtomicBool = AtomicBool::new(false);

pub(super) fn note_escape_key_down(has_marked_text: bool) {
    IME_ESCAPE_SUPPRESSED.store(has_marked_text, Ordering::Release);
}

pub(crate) fn take_ime_escape_suppressed() -> bool {
    IME_ESCAPE_SUPPRESSED.swap(false, Ordering::AcqRel)
}

pub(crate) fn register_components(components: &nsh_platform_macos::Components) {
    view::register(components);
}

pub(in crate::session_view) use view::binding::{SurfaceBinding, blur_surface, focus_surface};

pub(in crate::session_view) fn surface(
    scene: impl Fn() -> Scene + 'static,
    visible: impl Fn() -> bool + 'static,
    label: impl Fn() -> SharedString + 'static,
    binding_id: u64,
) -> impl IntoElement {
    presentation::element(scene, visible, label, binding_id)
}

pub(in crate::session_view) fn install_input(
    session: Arc<SessionHandle>,
    active: Prop<bool>,
    cw: Memo<Points>,
    lh: Prop<Points>,
) {
    keyboard::install(session, active, cw, lh);
}

pub(in crate::session_view) fn install_modifier_gestures(
    fired: Arc<AtomicU8>,
    gate: Arc<AtomicBool>,
    target: Arc<AtomicU8>,
) -> Box<dyn FnOnce()> {
    gestures::install(fired, gate, target)
}

pub(in crate::session_view) fn synthetic_keys() -> bool {
    keyboard::synthetic_keys()
}

pub(in crate::session_view) fn command_down() -> bool {
    keyboard::command_down()
}

#[cfg(debug_assertions)]
pub(in crate::session_view) fn track(id: String, input: ElementRef, cursor: ElementRef) {
    probe::track(id, input, cursor);
}
