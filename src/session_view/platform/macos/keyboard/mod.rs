//! AppKit shared local event monitor for Command hover state, auxiliary mouse
//! buttons, dialog Escape coordination, and focus recovery.
//!
//! Normal keyboard input and IME composition are handled directly by
//! `TermlevelTerminalSurface` via `NSResponder::keyDown:` and `NSTextInputClient`.

pub(super) mod encode;
pub(super) mod keymap;
mod mouse;

use super::{
    appkit::{self, EventMonitor},
    view::{Surface, binding},
};
use crate::sessions::SessionHandle;
use nsh_core::prelude::*;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags, NSEventType};
use std::{
    cell::RefCell,
    ptr::NonNull,
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, Ordering},
    },
};

static COMMAND_DOWN: AtomicBool = AtomicBool::new(false);

pub(super) fn command_down() -> bool {
    COMMAND_DOWN.load(Ordering::Relaxed)
}

/// NSH's scripted driver bypasses native `TermlevelTerminalSurface` typing.
/// Only test runs opt into synthetic input fallback; production uses `Surface`.
pub(super) fn synthetic_keys() -> bool {
    #[cfg(debug_assertions)]
    {
        synthetic_flag().load(Ordering::Acquire)
    }
    #[cfg(not(debug_assertions))]
    {
        false
    }
}

#[cfg(debug_assertions)]
fn synthetic_flag() -> &'static AtomicBool {
    static VALUE: std::sync::OnceLock<AtomicBool> = std::sync::OnceLock::new();
    VALUE.get_or_init(|| AtomicBool::new(std::env::var_os("TERMLEVEL_SYNTHETIC_INPUT").is_some()))
}

#[cfg(debug_assertions)]
pub(super) fn set_synthetic_keys(value: bool) {
    synthetic_flag().store(value, Ordering::Release);
}

/// Debug tests post character keys that must reach Ghostty even when the host
/// input source is an IME. Production always routes through `interpretKeyEvents:`.
pub(super) fn physical_keys() -> bool {
    #[cfg(debug_assertions)]
    {
        physical_flag().load(Ordering::Acquire)
    }
    #[cfg(not(debug_assertions))]
    {
        false
    }
}

#[cfg(debug_assertions)]
fn physical_flag() -> &'static AtomicBool {
    static VALUE: std::sync::OnceLock<AtomicBool> = std::sync::OnceLock::new();
    VALUE.get_or_init(|| AtomicBool::new(false))
}

#[cfg(debug_assertions)]
pub(super) fn set_physical_keys(value: bool) {
    physical_flag().store(value, Ordering::Release);
}

struct Entry {
    gate: Arc<AtomicBool>,
    session: Weak<SessionHandle>,
    grid_id: String,
    metrics: Arc<Mutex<(f32, f32)>>,
}

thread_local! {
    static REGISTRY: RefCell<Vec<Entry>> = const { RefCell::new(Vec::new()) };
    static MONITOR: RefCell<Option<EventMonitor>> = const { RefCell::new(None) };
}

fn ensure_monitor() {
    MONITOR.with(|slot| {
        if slot.borrow().is_some() {
            return;
        }
        let callback = block2::RcBlock::new(|event: NonNull<NSEvent>| -> *mut NSEvent {
            // SAFETY: AppKit invokes local monitors on its main thread with a live event.
            let e = unsafe { event.as_ref() };
            if handle_event(e) {
                std::ptr::null_mut()
            } else {
                event.as_ptr()
            }
        });
        let mask = NSEventMask::KeyDown
            | NSEventMask::FlagsChanged
            | NSEventMask::OtherMouseDown
            | NSEventMask::OtherMouseUp;
        if let Some(monitor) =
            unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &callback) }
        {
            *slot.borrow_mut() = Some(EventMonitor::new(monitor));
        }
    });
}

fn handle_event(event: &NSEvent) -> bool {
    let kind = event.r#type();
    if kind == NSEventType::FlagsChanged {
        COMMAND_DOWN.store(
            event
                .modifierFlags()
                .contains(NSEventModifierFlags::Command),
            Ordering::Relaxed,
        );
        return false;
    }

    if kind == NSEventType::KeyDown {
        let Some(mtm) = MainThreadMarker::new() else {
            return false;
        };
        let Some(window) = event.window(mtm) else {
            return false;
        };
        if event.keyCode() == 53 {
            super::note_escape_key_down(appkit::window_has_marked_text(&window));
        }
        // If focus slipped off the active terminal surface onto the bare window/root
        // (never onto a foreign text field like Find, Search, Rename or Settings),
        // restore first responder so AppKit delivers `keyDown:` directly to `Surface`.
        if !synthetic_keys()
            && !appkit::window_has_foreign_text_focus(&window)
            && !window
                .firstResponder()
                .is_some_and(|r| r.downcast_ref::<Surface>().is_some())
            && !keymap::reserved(keymap::physical_key(event.keyCode()), event.modifierFlags())
            && let Some(surface) = binding::active_surface_in(&window)
        {
            window.makeFirstResponder(Some(&*surface));
        }
        return false;
    }

    if matches!(
        kind,
        NSEventType::OtherMouseDown | NSEventType::OtherMouseUp
    ) {
        return REGISTRY.with(|registry| {
            let entries = registry.borrow();
            for entry in entries.iter() {
                if !entry.gate.load(Ordering::Acquire) {
                    continue;
                }
                if mouse::process_mouse(event, &entry.session, &entry.grid_id, &entry.metrics) {
                    return true;
                }
            }
            false
        });
    }
    false
}

pub(super) fn install(
    session: Arc<SessionHandle>,
    active: Prop<bool>,
    cw: Memo<Points>,
    lh: Prop<Points>,
) {
    let enabled = Arc::new(AtomicBool::new(false));
    let gate = enabled.clone();
    effect(move || gate.store(active.get(), Ordering::Release));
    let cleanup_gate = enabled.clone();
    cleanup(move || {
        cleanup_gate.store(false, Ordering::Release);
        let gate = cleanup_gate.clone();
        drop(run_on_main_thread(move || {
            let empty = REGISTRY.with(|registry| {
                let mut entries = registry.borrow_mut();
                entries.retain(|entry| !Arc::ptr_eq(&entry.gate, &gate));
                entries.is_empty()
            });
            if empty {
                MONITOR.with(|slot| *slot.borrow_mut() = None);
            }
        }));
    });
    let metrics = Arc::new(Mutex::new((1.0_f32, 1.0_f32)));
    let dimensions = metrics.clone();
    effect(move || *dimensions.lock().unwrap() = (cw.get().0, lh.get().0));
    let session_id = session.info().id;
    let entry = Entry {
        gate: enabled,
        session: Arc::downgrade(&session),
        grid_id: format!("terminal-grid-{session_id}"),
        metrics,
    };
    drop(run_on_main_thread(move || {
        REGISTRY.with(|registry| registry.borrow_mut().push(entry));
        ensure_monitor();
    }));
}
