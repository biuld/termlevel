//! Portable fallback for non-macOS and headless environments.

use crate::pet_stage::presentation::PetFrame;
use nsh_core::prelude::*;

pub(in crate::pet_stage) fn surface(
    _frame: impl Fn() -> PetFrame + 'static,
    _visible: impl Fn() -> bool + 'static,
    label: impl Fn() -> SharedString + 'static,
) -> impl IntoElement {
    view()
        .absolute()
        .inset_0()
        .role(AccessibilityRole::Image)
        .label(label)
        .pointer_events(PointerEvents::None)
        .into_element()
}
