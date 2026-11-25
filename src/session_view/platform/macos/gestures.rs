//! AppKit's window-level modifier gesture monitor.
//!
//! It observes `FlagsChanged` (and other keys/mouse presses that cancel the
//! gesture) without consuming anything, then stores the fired modifier for
//! the component's engine-thread interval. NSH's own key path is not used:
//! its `focused()` returns `None` while the terminal's `NSTextView` field
//! editor is first responder.

use std::{
    cell::RefCell,
    ptr::NonNull,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU8, Ordering},
    },
    time::{Duration, Instant},
};

use block2::RcBlock;
use nsh_core::prelude::*;
use objc2::{MainThreadMarker, rc::Retained, runtime::AnyObject};
use objc2_app_kit::{NSApplication, NSEvent, NSEventMask, NSEventModifierFlags, NSEventType};

use crate::gestures::{DoubleTapConfig, DoubleTapDetector, DoubleTapInput, ModifierKey, Modifiers};

struct Monitor(Retained<AnyObject>);
impl Drop for Monitor {
    fn drop(&mut self) {
        unsafe { NSEvent::removeMonitor(&self.0) }
    }
}
thread_local! {
    static MONITOR: RefCell<Option<Monitor>> = const { RefCell::new(None) };
}

pub(in crate::session_view) fn install(
    fired: Arc<AtomicU8>,
    gate: Arc<AtomicBool>,
    target: Arc<AtomicU8>,
) -> Box<dyn FnOnce()> {
    drop(run_on_main_thread(move || {
        let started = Instant::now();
        let detector = RefCell::new(DoubleTapDetector::new(DoubleTapConfig::double_tap(
            ModifierKey::Shift,
        )));
        let block = RcBlock::new(move |pointer: NonNull<NSEvent>| -> *mut NSEvent {
            // SAFETY: AppKit invokes a local monitor on its main thread with a live event.
            let event = unsafe { pointer.as_ref() };
            let at = started.elapsed();
            let mut detector = detector.borrow_mut();
            if !gate.load(Ordering::Acquire) {
                detector.feed(DoubleTapInput::FocusLost);
                return pointer.as_ptr();
            }
            let wanted =
                ModifierKey::from_u8(target.load(Ordering::Relaxed)).unwrap_or(ModifierKey::Shift);
            if detector.modifier() != wanted {
                *detector = DoubleTapDetector::new(DoubleTapConfig::double_tap(wanted));
            }
            let Some(mtm) = MainThreadMarker::new() else {
                return pointer.as_ptr();
            };
            // macOS can deliver modifier changes while another app owns focus
            // (Spotlight, for example). Only the app's own key window counts.
            let app = NSApplication::sharedApplication(mtm);
            if !app.isActive() || event.window(mtm).is_none() {
                detector.feed(DoubleTapInput::FocusLost);
                return pointer.as_ptr();
            }
            let fire = match event.r#type() {
                NSEventType::FlagsChanged => flags(&mut detector, event, at),
                NSEventType::KeyDown
                | NSEventType::LeftMouseDown
                | NSEventType::RightMouseDown
                | NSEventType::OtherMouseDown => {
                    detector.feed(DoubleTapInput::Other { at }).is_some()
                }
                _ => false,
            };
            if fire {
                fired.store(wanted.as_u8(), Ordering::Release);
            }
            // Never consume: the terminal and the field editor still need Shift.
            pointer.as_ptr()
        });
        let mask = NSEventMask::FlagsChanged
            | NSEventMask::KeyDown
            | NSEventMask::LeftMouseDown
            | NSEventMask::RightMouseDown
            | NSEventMask::OtherMouseDown;
        if let Some(monitor) =
            unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &block) }
        {
            MONITOR.with(|slot| *slot.borrow_mut() = Some(Monitor(monitor)));
        }
    }));
    Box::new(|| {
        drop(run_on_main_thread(|| {
            MONITOR.with(|slot| *slot.borrow_mut() = None);
        }));
    })
}

fn flags(detector: &mut DoubleTapDetector, event: &NSEvent, at: Duration) -> bool {
    let modifier = match event.keyCode() {
        56 | 60 => Some(ModifierKey::Shift),
        59 | 62 => Some(ModifierKey::Control),
        58 | 61 => Some(ModifierKey::Option),
        54 | 55 => Some(ModifierKey::Command),
        _ => None,
    };
    let Some(modifier) = modifier else {
        // Caps Lock and Fn are not part of the gesture; they still cancel it.
        return detector.feed(DoubleTapInput::Other { at }).is_some();
    };
    let held = modifiers(event.modifierFlags());
    let input = if held.held(modifier) {
        DoubleTapInput::Down {
            modifier,
            modifiers: held,
            at,
        }
    } else {
        DoubleTapInput::Up { modifier }
    };
    detector.feed(input).is_some()
}

fn modifiers(flags: NSEventModifierFlags) -> Modifiers {
    Modifiers {
        shift: flags.contains(NSEventModifierFlags::Shift),
        control: flags.contains(NSEventModifierFlags::Control),
        option: flags.contains(NSEventModifierFlags::Option),
        command: flags.contains(NSEventModifierFlags::Command),
    }
}
