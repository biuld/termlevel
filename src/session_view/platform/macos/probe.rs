//! Debug-only native test driver. Exercises the actual AppKit terminal
//! `NSTextInputClient` surface without adding composition injection to the
//! production terminal API.
use super::{
    appkit,
    view::{Surface, binding},
};
use nsh_core::prelude::*;
use objc2::{MainThreadMarker, Message};
use objc2_app_kit::{NSApplication, NSTextInputClient};
use objc2_foundation::{NSNotFound, NSRange, NSString};

use std::cell::RefCell;

thread_local! {
    static VIEWS: RefCell<Vec<(String, ElementRef, ElementRef)>> = const { RefCell::new(Vec::new()) };
    static PASTEBOARD: RefCell<Vec<objc2::rc::Retained<objc2_app_kit::NSPasteboardItem>>> =
        const { RefCell::new(Vec::new()) };
}

pub(super) fn track(id: String, input: ElementRef, cursor: ElementRef) {
    VIEWS.with(|views| views.borrow_mut().push((id.clone(), input, cursor)));
    cleanup(move || VIEWS.with(|views| views.borrow_mut().retain(|(key, _, _)| key != &id)));
}

#[derive(JsObject)]
pub struct InputGeometry {
    pub input_x: f64,
    pub input_y: f64,
    pub cursor_x: f64,
    pub cursor_y: f64,
}

#[derive(JsObject)]
pub struct InputSnapshot {
    pub marked: bool,
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[module]
/// Debug-only AppKit composition driver for native acceptance tests.
pub struct NativeInputProbe;

#[module]
impl NativeInputProbe {
    /// Native host identity for local CPU sampling of terminal fixtures.
    pub fn process_id() -> u32 {
        std::process::id()
    }

    /// Deliver a pixel wheel event to the actual non-scrolling grid. NSH's
    /// test scroll primitive requires a ScrollView, which terminals do not use.
    pub async fn wheel(session_id: String, dy: i32) -> Result<(), String> {
        run_on_main_thread(move || {
            use objc2_app_kit::{NSEvent, NSScreen};
            use objc2_core_graphics::{CGEvent, CGEventField, CGScrollEventUnit};
            let mtm = MainThreadMarker::new().ok_or("not AppKit")?;
            let id = format!("terminal-grid-{session_id}");
            let grid =
                appkit::find_in_windows(mtm, |_, root| appkit::find_view_with_prefix(root, &id))
                    .ok_or("no terminal grid")?;
            let b = grid.bounds();
            let point = grid.convertPoint_toView(
                objc2_foundation::NSPoint::new(
                    b.origin.x + b.size.width / 2.0,
                    b.origin.y + b.size.height / 2.0,
                ),
                None,
            );
            let main_height = NSScreen::screens(mtm)
                .firstObject()
                .map_or(0.0, |s| s.frame().size.height);
            let event =
                CGEvent::new_scroll_wheel_event2(None, CGScrollEventUnit::Pixel, 1, -dy, 0, 0)
                    .ok_or("creating wheel event")?;
            CGEvent::set_location(
                Some(&event),
                objc2_foundation::NSPoint::new(point.x, main_height - point.y),
            );
            CGEvent::set_integer_value_field(
                Some(&event),
                CGEventField::ScrollWheelEventScrollPhase,
                2,
            );
            let event = NSEvent::eventWithCGEvent(&event).ok_or("creating NSEvent")?;
            grid.scrollWheel(&event);
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    /// Current PTY grid width for checking layout stability during overlays.
    pub fn columns(session_id: String) -> Result<u32, String> {
        crate::core_client::client().debug_columns(session_id)
    }

    /// Reads the tracked selected text without changing the system clipboard.
    pub fn selection(session_id: String) -> Result<Option<String>, String> {
        crate::core_client::client().selection_text(session_id)
    }

    /// Number of actual drawRect calls in the app-owned terminal NSView.
    pub async fn surface_frames(session_id: String) -> Result<u32, String> {
        run_on_main_thread(move || {
            let mtm = MainThreadMarker::new().ok_or("not AppKit")?;
            let id = format!("terminal-grid-{session_id}");
            appkit::find_in_windows(mtm, |_, root| {
                let grid = appkit::find_view_with_prefix(root, &id)?;
                super::view::frames(&grid)
            })
            .ok_or_else(|| "no Termlevel native surface".to_owned())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    /// Chooses the scripted NSH fallback versus actual AppKit hardware events.
    pub fn synthetic_keys(enabled: bool) {
        super::keyboard::set_synthetic_keys(enabled);
    }

    /// Encodes character keys through Ghostty while a non-ASCII input source is active.
    pub fn physical_keys(enabled: bool) {
        super::keyboard::set_physical_keys(enabled);
    }

    /// Reads the actual native pasteboard, preserving every item/type for restore.
    pub async fn pasteboard(action: String) -> Result<String, String> {
        run_on_main_thread(move || {
            use objc2::runtime::ProtocolObject;
            use objc2_app_kit::{
                NSPasteboard, NSPasteboardItem, NSPasteboardTypeString, NSPasteboardWriting,
            };
            use objc2_foundation::NSArray;
            let pb = NSPasteboard::generalPasteboard();
            if action == "save" {
                let mut saved = Vec::new();
                if let Some(items) = pb.pasteboardItems() {
                    for i in 0..items.count() {
                        let item = items.objectAtIndex(i);
                        let copy = NSPasteboardItem::new();
                        let types = item.types();
                        for j in 0..types.count() {
                            let kind = types.objectAtIndex(j);
                            if let Some(data) = item.dataForType(&kind) {
                                copy.setData_forType(&data, &kind);
                            }
                        }
                        saved.push(copy);
                    }
                }
                PASTEBOARD.with(|s| *s.borrow_mut() = saved);
            } else if action == "restore" {
                PASTEBOARD.with(|s| {
                    let saved = s.borrow();
                    let objects: Vec<&ProtocolObject<dyn NSPasteboardWriting>> = saved
                        .iter()
                        .map(|i| ProtocolObject::from_ref(&**i))
                        .collect();
                    pb.clearContents();
                    if !objects.is_empty() {
                        pb.writeObjects(&NSArray::from_slice(&objects));
                    }
                });
            }
            pb.stringForType(unsafe { NSPasteboardTypeString })
                .map(|s| s.to_string())
                .unwrap_or_default()
        })
        .await
        .map_err(|e| e.to_string())
    }
    /// Posts actual AppKit key down/repeat/up events through its local monitors.
    pub async fn key(
        action: String,
        code: u32,
        text: String,
        modifiers: u32,
    ) -> Result<(), String> {
        run_on_main_thread(move || {
            use objc2_app_kit::{NSEvent, NSEventModifierFlags, NSEventType};
            use objc2_foundation::NSPoint;
            let mtm = MainThreadMarker::new().ok_or("not AppKit")?;
            let app = NSApplication::sharedApplication(mtm);
            let (window, surface) = appkit::find_in_windows(mtm, |window, _| {
                let surface = binding::active_surface_in(window)?;
                Some((window.retain(), surface))
            })
            .ok_or("no active terminal surface")?;
            window.makeKeyAndOrderFront(None);
            if !window.makeFirstResponder(Some(&*surface)) {
                return Err("terminal surface rejected focus".to_owned());
            }
            let kind = if action == "release" {
                NSEventType::KeyUp
            } else {
                NSEventType::KeyDown
            };
            let string = NSString::from_str(&text);
            let event = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
                kind,
                NSPoint::new(0.0, 0.0),
                NSEventModifierFlags::from_bits_retain(modifiers as usize),
                0.0,
                window.windowNumber(),
                None,
                &string,
                &string,
                action == "repeat",
                code as u16,
            )
            .ok_or("creating event")?;
            #[allow(deprecated)]
            app.activateIgnoringOtherApps(true);
            // sendEvent runs local monitors before returning. postEvent drops
            // synthetic repeats and releases on this host.
            app.sendEvent(&event);
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())?
    }

    /// Compares actual mounted IME anchor and output-cursor frames in root space.
    pub async fn geometry(session_id: String) -> Result<InputGeometry, String> {
        let (_, _, cursor) = VIEWS
            .with(|views| {
                views
                    .borrow()
                    .iter()
                    .find(|(id, _, _)| id == &session_id)
                    .cloned()
            })
            .ok_or("no registered view")?;
        let cursor = cursor.measure().await.ok_or("cursor not laid out")?;
        let sid = session_id.clone();
        let (input_x, input_y) = run_on_main_thread(move || {
            let surface =
                binding::surface_for_session(&sid).ok_or("no mounted terminal surface")?;
            surface
                .probe_anchor_page_origin()
                .ok_or_else(|| "terminal surface not in window".to_owned())
        })
        .await
        .map_err(|e| e.to_string())??;
        Ok(InputGeometry {
            input_x,
            input_y,
            cursor_x: cursor.page.x.0 as f64,
            cursor_y: cursor.page.y.0 as f64,
        })
    }

    /// Reads the Rust model to distinguish marked text from PTY echo.
    pub fn output(session_id: String) -> Result<String, String> {
        crate::core_client::client().debug_output(session_id)
    }
    /// Operates on the focused/active `TermlevelTerminalSurface` `NSTextInputClient`.
    pub async fn edit(action: String, text: String) -> Result<InputSnapshot, String> {
        run_on_main_thread(move || {
            let mtm = MainThreadMarker::new().ok_or("not a native AppKit host")?;
            let app = NSApplication::sharedApplication(mtm);
            let windows = app.windows();
            // Prefer a terminal surface that is already first responder; otherwise
            // activate the window's active terminal surface as first responder.
            let surface = (0..windows.count())
                .find_map(|i| {
                    let window = windows.objectAtIndex(i);
                    window
                        .firstResponder()
                        .and_then(|r| r.downcast::<Surface>().ok())
                })
                .or_else(|| {
                    (0..windows.count()).find_map(|i| {
                        let window = windows.objectAtIndex(i);
                        let surface = binding::active_surface_in(&window)?;
                        window.makeFirstResponder(Some(&*surface));
                        Some(surface)
                    })
                })
                .ok_or("no active terminal surface")?;
            let no_range = NSRange::new(NSNotFound as usize, 0);
            let string = NSString::from_str(&text);
            // These are the exact NSTextInputClient entry points macOS IME invokes.
            unsafe {
                match action.as_str() {
                    "mark" => surface.setMarkedText_selectedRange_replacementRange(
                        &string,
                        NSRange::new(text.encode_utf16().count(), 0),
                        no_range,
                    ),
                    "commit" => surface.insertText_replacementRange(&string, no_range),
                    "cancel" => {
                        surface.setMarkedText_selectedRange_replacementRange(
                            &NSString::from_str(""),
                            NSRange::new(0, 0),
                            no_range,
                        );
                    }
                    "unmark" => surface.unmarkText(),
                    "read" => {}
                    _ => return Err("unknown action".to_owned()),
                }
            }
            let rect = unsafe {
                surface.firstRectForCharacterRange_actualRange(
                    surface.selectedRange(),
                    std::ptr::null_mut(),
                )
            };
            Ok(InputSnapshot {
                marked: surface.hasMarkedText(),
                text: surface.probe_preedit_text(),
                x: rect.origin.x,
                y: rect.origin.y,
                width: rect.size.width,
                height: rect.size.height,
            })
        })
        .await
        .map_err(|e| e.to_string())?
    }

    /// Opens/inspects/triggers items on the app's macOS NSStatusItem menu (including `onMenuOpen`).
    pub async fn tray_menu(action: String, label: String) -> Result<String, String> {
        use std::sync::{Arc, Mutex};
        let (tx, rx) = std::sync::mpsc::channel::<Result<String, String>>();
        let sender = Arc::new(Mutex::new(Some(tx)));
        let sender_cb = sender.clone();

        let setup = run_on_main_thread(move || -> Result<(), String> {
            use block2::RcBlock;
            use objc2::{msg_send, rc::Retained, runtime::AnyObject, sel};
            use objc2_app_kit::NSMenuDidBeginTrackingNotification;
            use objc2_foundation::{NSNotification, NSNotificationCenter};
            use std::ptr::NonNull;

            let mtm = MainThreadMarker::new().ok_or("not a native AppKit host")?;
            let status_item = (|| -> Option<Retained<AnyObject>> {
                let app = NSApplication::sharedApplication(mtm);
                let windows = app.windows();
                for i in 0..windows.count() {
                    let window = windows.objectAtIndex(i);
                    let responds: bool =
                        unsafe { msg_send![&*window, respondsToSelector: sel!(statusItem)] };
                    if responds {
                        let item: Option<Retained<AnyObject>> =
                            unsafe { msg_send![&*window, statusItem] };
                        if item.is_some() {
                            return item;
                        }
                    }
                }
                None
            })()
            .ok_or("no status item found")?;

            let inspect_and_find =
                |menu: &AnyObject, wanted: &str| -> (Vec<String>, Option<isize>) {
                    let count: isize = unsafe { msg_send![menu, numberOfItems] };
                    let mut entries = Vec::new();
                    let mut found = None;
                    for idx in 0..count {
                        let item: Option<Retained<AnyObject>> =
                            unsafe { msg_send![menu, itemAtIndex: idx] };
                        let Some(item) = item else { continue };
                        let title: Retained<NSString> = unsafe { msg_send![&*item, title] };
                        let title_str = title.to_string();
                        let tag: isize = unsafe { msg_send![&*item, tag] };
                        entries.push(format!("{idx}:{title_str}|tag={tag}"));
                        if title_str == wanted && found.is_none() {
                            found = Some(idx);
                        }
                    }
                    (entries, found)
                };

            let direct_menu: Option<Retained<AnyObject>> =
                unsafe { msg_send![&*status_item, menu] };
            if let Some(menu) = direct_menu {
                let (entries, idx) = inspect_and_find(&menu, &label);
                let result = match action.as_str() {
                    "list" => Ok(entries.join("\n")),
                    "trigger" => match idx {
                        Some(i) => {
                            let _: () =
                                unsafe { msg_send![&*menu, performActionForItemAtIndex: i] };
                            Ok(format!("triggered idx={i}"))
                        }
                        None => Err(format!(
                            "item {label:?} not found in:\n{}",
                            entries.join("\n")
                        )),
                    },
                    _ => Err(format!("unknown action {action:?}")),
                };
                if let Some(tx) = sender_cb.lock().unwrap().take() {
                    let _ = tx.send(result);
                }
                return Ok(());
            }

            // `onMenuOpen` mode: trigger NSH's context-menu delegate and capture the
            // freshly built menu when AppKit begins tracking it, then dismiss immediately.
            let button: Option<Retained<AnyObject>> = unsafe { msg_send![&*status_item, button] };
            let button = button.ok_or("status item has no button")?;
            let context_menu: Option<Retained<AnyObject>> = unsafe { msg_send![&*button, menu] };
            let context_menu =
                context_menu.ok_or("status item has no menu or onMenuOpen context menu")?;
            let delegate: Option<Retained<AnyObject>> =
                unsafe { msg_send![&*context_menu, delegate] };
            let delegate = delegate.ok_or("status item context menu has no delegate")?;

            let center = NSNotificationCenter::defaultCenter();
            let observer_slot: std::rc::Rc<RefCell<Option<Retained<objc2_foundation::NSObject>>>> =
                std::rc::Rc::new(RefCell::new(None));
            let observer_for_block = observer_slot.clone();
            let block = RcBlock::new(move |notif: NonNull<NSNotification>| {
                if let Some(obs) = observer_for_block.borrow_mut().take() {
                    unsafe {
                        NSNotificationCenter::defaultCenter().removeObserver(&obs);
                    }
                }
                let result = (|| -> Result<String, String> {
                    let notif = unsafe { notif.as_ref() };
                    let menu = notif.object().ok_or("tracking notification had no menu")?;
                    let (entries, idx) = inspect_and_find(&menu, &label);
                    let out = match action.as_str() {
                        "list" => Ok(entries.join("\n")),
                        "trigger" => match idx {
                            Some(i) => {
                                let _: () =
                                    unsafe { msg_send![&*menu, performActionForItemAtIndex: i] };
                                Ok(format!("triggered idx={i}"))
                            }
                            None => Err(format!(
                                "item {label:?} not found in:\n{}",
                                entries.join("\n")
                            )),
                        },
                        _ => Err(format!("unknown action {action:?}")),
                    };
                    let menu_addr = Retained::into_raw(menu.clone()) as usize;
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(50));
                        let _ = std::panic::catch_unwind(|| {
                            let sent = std::sync::atomic::AtomicUsize::new(menu_addr);
                            let block = RcBlock::new(move || {
                                let raw = sent.swap(0, std::sync::atomic::Ordering::AcqRel);
                                if let Some(menu) = unsafe {
                                    Retained::<AnyObject>::from_raw(raw as *mut AnyObject)
                                } {
                                    let _: () = unsafe {
                                        msg_send![&*menu, cancelTrackingWithoutAnimation]
                                    };
                                }
                            });
                            unsafe {
                                objc2_foundation::NSOperationQueue::mainQueue()
                                    .addOperationWithBlock(&block);
                            }
                        });
                    });
                    out
                })();
                if let Some(tx) = sender_cb.lock().unwrap().take() {
                    let _ = tx.send(result);
                }
            });
            let observer = unsafe {
                center.addObserverForName_object_queue_usingBlock(
                    Some(NSMenuDidBeginTrackingNotification),
                    None,
                    None,
                    &block,
                )
            };
            *observer_slot.borrow_mut() = Some(observer.downcast().expect("NSObject observer"));
            let _: () = unsafe { msg_send![&*delegate, menuNeedsUpdate: &*context_menu] };
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())?;

        setup?;
        blocking(move || {
            rx.recv_timeout(std::time::Duration::from_secs(4))
                .map_err(|_| "tray menu did not open within 4s".to_owned())?
        })
        .await
        .map_err(|e| e.to_string())?
    }
}
