//! Layer configuration and incremental dirty-rect invalidation for `TermlevelTerminalSurface`.

use super::Surface;
use crate::session_view::paint::Scene;
use objc2::{msg_send, rc::Retained, runtime::AnyObject};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use std::sync::Arc;

#[link(name = "QuartzCore", kind = "framework")]
unsafe extern "C" {
    static kCAContentsFormatRGBA8Uint: &'static NSString;
}

#[derive(Debug, PartialEq)]
pub(super) enum DirtyArea {
    None,
    Rect(NSRect),
    Full,
}

pub(super) fn scene_dirty_area(
    prev: Option<&Arc<Scene>>,
    next: Option<&Arc<Scene>>,
    has_preedit: bool,
) -> DirtyArea {
    let (Some(prev), Some(next)) = (prev, next) else {
        return DirtyArea::Full;
    };
    if Arc::ptr_eq(prev, next) {
        return DirtyArea::None;
    }
    if has_preedit
        && (prev.snap.frame.cursor.position != next.snap.frame.cursor.position
            || prev.snap.frame.cursor.visible != next.snap.frame.cursor.visible)
    {
        return DirtyArea::Full;
    }
    if prev.config != next.config
        || prev.snap.frame.cols != next.snap.frame.cols
        || prev.snap.frame.rows != next.snap.frame.rows
        || prev.snap.origin != next.snap.origin
        || !prev.snap.images.is_empty()
        || !next.snap.images.is_empty()
        || prev.current != next.current
        || !Arc::ptr_eq(&prev.hits, &next.hits)
        || prev.snap.rows.len() != next.snap.rows.len()
    {
        return DirtyArea::Full;
    }
    let mut first: Option<usize> = None;
    let mut last = 0usize;
    for (idx, (a, b)) in prev.snap.rows.iter().zip(next.snap.rows.iter()).enumerate() {
        if !Arc::ptr_eq(a, b) {
            if first.is_none() {
                first = Some(idx);
            }
            last = idx;
        }
    }
    let Some(first) = first else {
        return DirtyArea::None;
    };
    let lh = next.config.lh as f64;
    let width = next.snap.frame.cols as f64 * next.config.cw as f64;
    if lh <= 0.0 || width <= 0.0 {
        return DirtyArea::Full;
    }
    // Expand vertically by 1pt to cover pixel-snapped edges cleanly on Retina displays.
    let y = (first as f64 * lh - 1.0).max(0.0);
    let bottom = (last + 1) as f64 * lh + 1.0;
    DirtyArea::Rect(NSRect::new(
        NSPoint::new(0.0, y),
        NSSize::new(width, (bottom - y).max(1.0)),
    ))
}

/// Pin the backing layer to 8-bit RGBA (32 bpp) so Wide Color / XDR displays
/// do not upgrade the full-pane backing store to 64 bpp `RGBA16Float` (`RGhA`).
pub(super) fn configure_layer(view: &Surface) {
    unsafe {
        let layer: Option<Retained<AnyObject>> = msg_send![view, layer];
        if let Some(layer) = layer {
            let current: Option<Retained<NSString>> = msg_send![&layer, contentsFormat];
            let target = kCAContentsFormatRGBA8Uint;
            if current.as_deref().is_none_or(|fmt| fmt != target) {
                let _: () = msg_send![&layer, setContentsFormat: target];
            }
            let edr: bool = msg_send![&layer, wantsExtendedDynamicRangeContent];
            if edr {
                let _: () = msg_send![&layer, setWantsExtendedDynamicRangeContent: false];
            }
        }
    }
}

/// Drops the CALayer's IOSurface backing store while the terminal surface is hidden.
pub(super) fn release_layer_backing(view: &Surface) {
    unsafe {
        let layer: Option<Retained<AnyObject>> = msg_send![view, layer];
        if let Some(layer) = layer {
            let _: () = msg_send![&layer, setContents: std::ptr::null::<AnyObject>()];
        }
    }
}
