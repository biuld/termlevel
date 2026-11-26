//! Window-level modifier gestures.
//!
//! NSH 0.6 reports modifier transitions only when the focused responder is an
//! NSH view. The terminal's field editor is a native `NSTextView`, so
//! `onKeyDown` never sees Shift while a terminal has focus. The macOS backend
//! watches AppKit's `FlagsChanged` itself and hands a completed gesture back
//! through an atomic; this component polls it on the engine thread and emits
//! the normal TSX event. The detector stays platform-independent.

use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU8, Ordering},
    },
    time::Duration,
};

use nsh_core::prelude::*;

use crate::gestures::ModifierKey;

#[derive(Clone, Copy, PartialEq, Props)]
pub struct ModifierGesturesProps {
    /// The modifier whose two taps fire the event.
    pub modifier: Prop<SharedString>,
    /// Whether the gesture listens. Preview and dialogs can turn it off.
    #[prop(default = true)]
    pub active: Prop<bool>,
}

#[derive(Debug, Clone, PartialEq, Event)]
pub enum ModifierGesturesEvent {
    /// Two clean taps of the modifier completed.
    #[args(modifier)]
    DoubleTap(String),
}

/// Window-level modifier gesture detection. Emits `onDoubleTap` after the
/// platform monitor completes a gesture; preview and dialogs turn it off.
#[component]
pub fn ModifierGestures(
    props: ModifierGesturesProps,
    cx: Scope<ModifierGesturesEvent>,
) -> impl IntoElement {
    let fired = Arc::new(AtomicU8::new(0));
    let gate = Arc::new(AtomicBool::new(false));
    let gate_effect = gate.clone();
    effect(move || gate_effect.store(props.active.get(), Ordering::Release));
    let target = Arc::new(AtomicU8::new(ModifierKey::Shift.as_u8()));
    let target_effect = target.clone();
    effect(move || {
        let key =
            ModifierKey::from_name(props.modifier.get().as_str()).unwrap_or(ModifierKey::Shift);
        target_effect.store(key.as_u8(), Ordering::Release);
    });
    let stop = super::platform::install_modifier_gestures(fired.clone(), gate, target);
    cleanup(stop);
    // The monitor runs on the main thread; this interval is the safe handoff
    // back to the engine thread, where the component's event belongs.
    // Only run the 30ms polling task while `active` is true so dialogs and
    // preview mode incur zero timer wakeups.
    let pending = fired.clone();
    effect(move || {
        if !props.active.get() {
            pending.store(0, Ordering::Release);
            return;
        }
        let pending = pending.clone();
        set_interval(Duration::from_millis(30), move || {
            if let Some(key) = ModifierKey::from_u8(pending.swap(0, Ordering::AcqRel)) {
                cx.emit(ModifierGesturesEvent::DoubleTap(key.as_str().to_owned()));
            }
        });
    });
    view()
        .absolute()
        .w(px(0.0))
        .h(px(0.0))
        .pointer_events(PointerEvents::None)
}
