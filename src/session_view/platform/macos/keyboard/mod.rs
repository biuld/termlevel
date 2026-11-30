//! AppKit events provide physical key identity, repeats and releases on the
//! main thread. A single shared local monitor dispatches to the active session's
//! registration so opening multiple panes never stacks N event monitors.

mod ime;
mod keymap;
mod mouse;

use super::appkit::{self, EventMonitor};
use crate::sessions::SessionHandle;
use nsh_core::prelude::*;
use objc2::MainThreadMarker;
use objc2_app_kit::{
    NSEvent, NSEventMask, NSEventModifierFlags, NSEventType, NSTextField, NSTextInputClient,
    NSTextView, NSView, NSWindow,
};
use std::{
    cell::RefCell,
    collections::HashMap,
    ptr::NonNull,
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, Ordering},
    },
};
use termlevel_protocol::input::{KeyEvent, raw::*};

static COMMAND_DOWN: AtomicBool = AtomicBool::new(false);

pub(super) fn command_down() -> bool {
    COMMAND_DOWN.load(Ordering::Relaxed)
}

/// NSH's scripted driver bypasses local monitors. Only test runs opt into
/// shortcut fallback; production has a single owner for physical key events.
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
/// input source is an IME. Production leaves those keys with AppKit.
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
    input_id: String,
    grid_id: String,
    metrics: Arc<Mutex<(f32, f32)>>,
    held: HashMap<u16, Option<char>>,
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
            | NSEventMask::KeyUp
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
    // Always keep Command state in sync regardless of focus, IME composition,
    // or active-pane gating so link hover never gets stuck with Command held.
    if kind == NSEventType::FlagsChanged {
        COMMAND_DOWN.store(
            event
                .modifierFlags()
                .contains(NSEventModifierFlags::Command),
            Ordering::Relaxed,
        );
    } else if kind == NSEventType::KeyDown
        && event.keyCode() == 53
        && let Some(mtm) = MainThreadMarker::new()
    {
        let marked = event
            .window(mtm)
            .as_deref()
            .is_some_and(appkit::window_has_marked_text);
        super::note_escape_key_down(marked);
    }

    REGISTRY.with(|registry| {
        let mut entries = registry.borrow_mut();
        for entry in entries.iter_mut() {
            if !entry.gate.load(Ordering::Acquire) {
                if !entry.held.is_empty() {
                    entry.held.clear();
                }
                continue;
            }
            let consumed = if matches!(
                kind,
                NSEventType::OtherMouseDown | NSEventType::OtherMouseUp
            ) {
                mouse::process_mouse(event, &entry.session, &entry.grid_id, &entry.metrics)
            } else {
                process(
                    event,
                    &entry.session,
                    &entry.input_id,
                    &entry.grid_id,
                    &mut entry.held,
                )
            };
            if consumed {
                return true;
            }
        }
        false
    })
}

pub(super) fn install(
    session: Arc<SessionHandle>,
    active: Prop<bool>,
    cw: Memo<Points>,
    lh: Prop<Points>,
) {
    let enabled = Arc::new(AtomicBool::new(false));
    let gate = enabled.clone();
    // Stay armed while this pane is the active session. A layout pass can
    // blur the field editor; requiring its focus signal dropped every key.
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
        input_id: format!("terminal-input-{session_id}"),
        grid_id: format!("terminal-grid-{session_id}"),
        metrics,
        held: HashMap::new(),
    };
    drop(run_on_main_thread(move || {
        REGISTRY.with(|registry| registry.borrow_mut().push(entry));
        ensure_monitor();
    }));
}

fn editor_in(view: &NSView, editor: &NSTextView) -> bool {
    if let Some(field) = view.downcast_ref::<NSTextField>()
        && field.currentEditor().is_some_and(|e| {
            std::ptr::eq(
                &*e as *const _ as *const (),
                editor as *const _ as *const (),
            )
        })
    {
        return true;
    }
    let children = view.subviews();
    (0..children.count()).any(|i| editor_in(&children.objectAtIndex(i), editor))
}

enum KeyOwner {
    /// Our field editor. IME composition stays with it.
    Ours {
        marked: bool,
    },
    /// Another text field (find, rename, settings). Do not take the key.
    Foreign,
    /// Click landed in this terminal, but the field editor is not focused.
    Grid,
    /// The window itself has no focused control.
    Bare,
    Other,
}

fn key_owner(window: &NSWindow, input_id: &str, grid_id: &str) -> KeyOwner {
    let Some(root) = window.contentView() else {
        return KeyOwner::Other;
    };
    let Some(responder) = window.firstResponder() else {
        return KeyOwner::Bare;
    };
    if let Some(editor) = responder.downcast_ref::<NSTextView>() {
        let ours =
            appkit::find_view_by_id(&root, input_id).is_some_and(|view| editor_in(&view, editor));
        return if ours {
            KeyOwner::Ours {
                marked: editor.hasMarkedText(),
            }
        } else {
            KeyOwner::Foreign
        };
    }
    if let Some(view) = responder.downcast_ref::<NSView>() {
        let inside = appkit::find_view_by_id(&root, grid_id).is_some_and(|grid| {
            std::ptr::eq(view as *const NSView, &*grid as *const NSView)
                || view.isDescendantOf(&grid)
        });
        return if inside {
            KeyOwner::Grid
        } else {
            KeyOwner::Other
        };
    }
    KeyOwner::Bare
}

fn claim_field(window: &NSWindow, input_id: &str) -> bool {
    let Some(root) = window.contentView() else {
        return false;
    };
    let Some(view) = appkit::find_view_by_id(&root, input_id) else {
        return false;
    };
    let target = appkit::find_text_control(&view).unwrap_or(view);
    window.makeFirstResponder(Some(&*target))
}

fn process(
    event: &NSEvent,
    weak: &Weak<SessionHandle>,
    input_id: &str,
    grid_id: &str,
    held: &mut HashMap<u16, Option<char>>,
) -> bool {
    if synthetic_keys() {
        return false;
    }
    let Some(mtm) = MainThreadMarker::new() else {
        return false;
    };
    let Some(window) = event.window(mtm) else {
        return false;
    };
    let owner = key_owner(&window, input_id, grid_id);
    // Find, rename and settings keep their own text fields. Every other
    // focus owner loses keys while this session is active: the root view
    // sits outside the grid, so a failed input.focus() used to drop typing.
    if matches!(owner, KeyOwner::Foreign) {
        return false;
    }
    let (ours, marked) = match owner {
        KeyOwner::Ours { marked } => (true, marked),
        _ => (false, false),
    };
    let Some(session) = weak.upgrade() else {
        return false;
    };
    let code = event.keyCode();
    let flags = event.modifierFlags();
    let key = keymap::physical_key(code);
    let up = event.r#type() == NSEventType::KeyUp;
    let changed = event.r#type() == NSEventType::FlagsChanged;
    if !up && !changed && keymap::reserved(key, flags) {
        return false;
    }
    if marked {
        held.clear();
        return false;
    }
    let is_character = !changed && !up && keymap::character_key(code);
    // A focused field editor owns IME composition. Character keys on a
    // non-ASCII source stay with it. If focus is elsewhere, give the field
    // the key so the same insertion path runs; encode when it cannot focus.
    if is_character
        && ime::defer_character_to_ime(flags)
        && (ours || claim_field(&window, input_id))
    {
        return false;
    }
    let action = if changed {
        let mask = match code {
            56 | 60 => NSEventModifierFlags::Shift,
            59 | 62 => NSEventModifierFlags::Control,
            58 | 61 => NSEventModifierFlags::Option,
            54 | 55 => NSEventModifierFlags::Command,
            57 => NSEventModifierFlags::CapsLock,
            _ => return false,
        };
        if !flags.contains(mask) || held.contains_key(&code) {
            GHOSTTY_KEY_ACTION_RELEASE
        } else {
            GHOSTTY_KEY_ACTION_PRESS
        }
    } else if up {
        GHOSTTY_KEY_ACTION_RELEASE
    } else if event.isARepeat() {
        GHOSTTY_KEY_ACTION_REPEAT
    } else {
        GHOSTTY_KEY_ACTION_PRESS
    };
    let released = if action == GHOSTTY_KEY_ACTION_RELEASE {
        match held.remove(&code) {
            Some(value) => value,
            None => return false,
        }
    } else {
        None
    };
    let mut text = String::new();
    let mut unshifted = released;
    if !changed && !up {
        // Let dead keys and non-ASCII input sources enter AppKit's IME pipeline.
        let value = event
            .charactersByApplyingModifiers(
                flags & !(NSEventModifierFlags::Control | NSEventModifierFlags::Command),
            )
            .map(|s| s.to_string())
            .unwrap_or_default();
        let printable = |s: &str| {
            s.chars()
                .all(|c| !c.is_control() && !(0xf700..=0xf8ff).contains(&(c as u32)))
        };
        if printable(&value) {
            text = value;
        }
        if text.is_empty() && is_character && !flags.contains(NSEventModifierFlags::Control) {
            return false;
        }
        unshifted = event
            .charactersByApplyingModifiers(NSEventModifierFlags::empty())
            .map(|s| s.to_string())
            .and_then(|s| s.chars().next())
            .filter(|c| !c.is_control());
    }
    let mut encoded = KeyEvent::press(key, &text);
    encoded.action = action;
    encoded.unshifted_codepoint = unshifted;
    encoded.modifiers = keymap::mods(flags);
    encoded.consumed_modifiers = if !text.is_empty() {
        encoded.modifiers & (GHOSTTY_MODS_SHIFT | GHOSTTY_MODS_ALT) as u16
    } else {
        0
    };
    session.key_input(&encoded);
    if action != GHOSTTY_KEY_ACTION_RELEASE {
        held.insert(code, unshifted);
    }
    // Modifier changes must continue through AppKit, e.g. Caps Lock state/UI.
    !changed
}
