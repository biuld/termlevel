//! Reapply the OSC 22 pointer shape without waiting for the next mouse move.
//!
//! NSH resolves `style.cursor` when the pointer moves or an event changes.
//! A program can change its requested shape while the pointer is still, so the
//! terminal asks AppKit to set the cursor for the terminal under the pointer
//! when the session reports a new shape.
use nsh_core::prelude::*;
use objc2::{MainThreadMarker, rc::Retained};
use objc2_app_kit::{NSAccessibility, NSApplication, NSCursor, NSEvent, NSView};

fn view_with_prefix(view: &NSView, prefix: &str) -> Option<Retained<NSView>> {
    if view
        .accessibilityIdentifier()
        .is_some_and(|id| id.to_string().starts_with(prefix))
    {
        return unsafe { Retained::retain(view as *const NSView as *mut NSView) };
    }
    let children = view.subviews();
    (0..children.count()).find_map(|index| view_with_prefix(&children.objectAtIndex(index), prefix))
}

fn cursor(shape: &str) -> Retained<NSCursor> {
    match shape {
        "pointer" => NSCursor::pointingHandCursor(),
        "text" => NSCursor::IBeamCursor(),
        "vertical-text" => NSCursor::IBeamCursorForVerticalLayout(),
        "crosshair" | "cell" => NSCursor::crosshairCursor(),
        "context-menu" => NSCursor::contextualMenuCursor(),
        "copy" => NSCursor::dragCopyCursor(),
        "alias" => NSCursor::dragLinkCursor(),
        "not-allowed" | "no-drop" => NSCursor::operationNotAllowedCursor(),
        "move" | "grab" | "all-scroll" => NSCursor::openHandCursor(),
        "grabbing" => NSCursor::closedHandCursor(),
        "col-resize" | "e-resize" | "w-resize" | "ew-resize" => NSCursor::columnResizeCursor(),
        "row-resize" | "n-resize" | "s-resize" | "ns-resize" => NSCursor::rowResizeCursor(),
        // Diagonal, zoom, wait, progress and help have no stable AppKit
        // cursor across supported systems; NSH shows the arrow there too.
        _ => NSCursor::arrowCursor(),
    }
}

pub(crate) async fn refresh_pointer(session_id: &str, shape: &str) -> Result<(), String> {
    let prefix = format!("terminal-grid-{session_id}");
    let shape = shape.to_owned();
    run_on_main_thread(move || {
        let mtm = MainThreadMarker::new().ok_or("not AppKit")?;
        let app = NSApplication::sharedApplication(mtm);
        let windows = app.windows();
        let location = NSEvent::mouseLocation();
        for index in 0..windows.count() {
            let window = windows.objectAtIndex(index);
            let Some(root) = window.contentView() else {
                continue;
            };
            let Some(grid) = view_with_prefix(&root, &prefix) else {
                continue;
            };
            let point = grid.convertPoint_fromView(window.convertPointFromScreen(location), None);
            let bounds = grid.bounds();
            let inside = point.x >= bounds.origin.x
                && point.x <= bounds.origin.x + bounds.size.width
                && point.y >= bounds.origin.y
                && point.y <= bounds.origin.y + bounds.size.height;
            if inside {
                cursor(&shape).set();
                return Ok(());
            }
        }
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}
