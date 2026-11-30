//! AppKit native component host. Does not own PTYs or terminal state.
use super::renderer::Renderer;
use crate::session_view::{
    paint::Scene,
    presentation::{self, COMPONENT_NAME, Slot},
};
use nsh_core::JsonValue;
use nsh_platform_macos::{Components, NativeComponent};
use objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::Retained,
    runtime::AnyObject,
};
use objc2_app_kit::{
    NSGraphicsContext, NSView, NSViewLayerContentsPlacement, NSViewLayerContentsRedrawPolicy,
};
use objc2_foundation::{NSObjectProtocol, NSPoint, NSRect, NSSize, NSString};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::Arc,
};

#[link(name = "QuartzCore", kind = "framework")]
unsafe extern "C" {
    static kCAContentsFormatRGBA8Uint: &'static NSString;
}

pub(super) fn register(components: &Components) {
    components.register(
        COMPONENT_NAME,
        Rc::new(|_| {
            let mtm = MainThreadMarker::new().expect("native components mount on main thread");
            let view = Surface::alloc(mtm).set_ivars(Ivars::new());
            // SAFETY: initialize the allocated NSView subclass once.
            let view: Retained<Surface> =
                unsafe { msg_send![super(view), initWithFrame: NSRect::ZERO] };
            view.setWantsLayer(true);
            view.setLayerContentsRedrawPolicy(NSViewLayerContentsRedrawPolicy::OnSetNeedsDisplay);
            view.setLayerContentsPlacement(NSViewLayerContentsPlacement::TopLeft);
            configure_layer(&view);
            Box::new(Component(view))
        }),
    );
}

#[derive(Debug, PartialEq)]
enum DirtyArea {
    None,
    Rect(NSRect),
    Full,
}

fn scene_dirty_area(prev: Option<&Arc<Scene>>, next: Option<&Arc<Scene>>) -> DirtyArea {
    let (Some(prev), Some(next)) = (prev, next) else {
        return DirtyArea::Full;
    };
    if Arc::ptr_eq(prev, next) {
        return DirtyArea::None;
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

struct Component(Retained<Surface>);
impl NativeComponent for Component {
    fn view(&self) -> Retained<NSView> {
        self.0.clone().into_super()
    }
    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        match name {
            "visible" => {
                let next = value.and_then(JsonValue::as_bool).unwrap_or(true);
                let prev = self.0.ivars().visible.replace(next);
                if prev == next {
                    return;
                }
                self.0.setHidden(!next);
                if next {
                    *self.0.ivars().last_scene.borrow_mut() = None;
                    configure_layer(&self.0);
                    self.0.setNeedsDisplay(true);
                } else {
                    *self.0.ivars().last_scene.borrow_mut() = None;
                    self.0.ivars().renderer.borrow_mut().clear_images();
                    release_layer_backing(&self.0);
                }
            }
            "frame" => {
                let slot = presentation::resolve(value);
                let next_scene = slot.as_ref().and_then(|s| s.latest());
                *self.0.ivars().slot.borrow_mut() = slot;
                if !self.0.ivars().visible.get() {
                    *self.0.ivars().last_scene.borrow_mut() = None;
                    return;
                }
                let dirty = {
                    let mut prev = self.0.ivars().last_scene.borrow_mut();
                    let area = scene_dirty_area(prev.as_ref(), next_scene.as_ref());
                    *prev = next_scene;
                    area
                };
                match dirty {
                    DirtyArea::None => {}
                    DirtyArea::Rect(rect) => {
                        configure_layer(&self.0);
                        self.0.setNeedsDisplayInRect(rect);
                    }
                    DirtyArea::Full => {
                        configure_layer(&self.0);
                        self.0.setNeedsDisplay(true);
                    }
                }
            }
            _ => {}
        }
    }
}

/// Pin the backing layer to 8-bit RGBA (32 bpp) so Wide Color / XDR displays
/// do not upgrade the full-pane backing store to 64 bpp `RGBA16Float` (`RGhA`).
fn configure_layer(view: &Surface) {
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
fn release_layer_backing(view: &Surface) {
    unsafe {
        let layer: Option<Retained<AnyObject>> = msg_send![view, layer];
        if let Some(layer) = layer {
            let _: () = msg_send![&layer, setContents: std::ptr::null::<AnyObject>()];
        }
    }
}

struct Ivars {
    frames: Cell<u32>,
    visible: Cell<bool>,
    slot: RefCell<Option<Arc<Slot>>>,
    last_scene: RefCell<Option<Arc<Scene>>>,
    renderer: RefCell<Renderer>,
}

impl Ivars {
    fn new() -> Self {
        Self {
            frames: Cell::new(0),
            visible: Cell::new(true),
            slot: RefCell::new(None),
            last_scene: RefCell::new(None),
            renderer: RefCell::new(Renderer::shared()),
        }
    }
}
define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "TermlevelTerminalSurface"]
    #[ivars = Ivars]
    struct Surface;
    unsafe impl NSObjectProtocol for Surface {}
    impl Surface {
        #[unsafe(method(isFlipped))]
        fn flipped(&self) -> bool { true }
        // The NSH grid parent owns all pointer handling. This drawing view must
        // not become a second mouse responder or steal the field editor.
        #[unsafe(method_id(hitTest:))]
        fn hit_test(&self, _point: NSPoint) -> Option<Retained<NSView>> { None }
        #[unsafe(method(viewDidMoveToWindow))]
        fn view_did_move_to_window(&self) {
            unsafe {
                let _: () = msg_send![super(self), viewDidMoveToWindow];
            }
            configure_layer(self);
        }
        #[unsafe(method(viewDidChangeBackingProperties))]
        fn view_did_change_backing_properties(&self) {
            unsafe {
                let _: () = msg_send![super(self), viewDidChangeBackingProperties];
            }
            configure_layer(self);
        }
        #[unsafe(method(drawRect:))]
        fn draw(&self, rect: NSRect) {
            let scene = self.ivars().slot.borrow().as_ref()
                .and_then(|s| s.latest());
            let (Some(scene), Some(context)) = (scene, NSGraphicsContext::currentContext()) else { return; };
            let dirty = objc2_core_foundation::CGRect::new(
                objc2_core_foundation::CGPoint::new(rect.origin.x, rect.origin.y),
                objc2_core_foundation::CGSize::new(rect.size.width, rect.size.height),
            );
            self.ivars().renderer.borrow_mut().draw_in(&context.CGContext(), &scene, Some(dirty));
            self.ivars().frames.set(self.ivars().frames.get().saturating_add(1));
        }
    }
);

#[cfg(debug_assertions)]
pub(super) fn frames(view: &NSView) -> Option<u32> {
    if let Some(surface) = view.downcast_ref::<Surface>() {
        return Some(surface.ivars().frames.get());
    }
    let children = view.subviews();
    (0..children.count()).find_map(|i| frames(&children.objectAtIndex(i)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        session_view::paint::PaintConfig,
        terminal::{Cursor, FrameMeta, GridRun, WindowSnap},
    };
    use nsh_base::{TerminalRun, TerminalStyle};

    fn test_config() -> Arc<PaintConfig> {
        Arc::new(PaintConfig {
            cw: 8.0,
            lh: 20.0,
            family: "Menlo".into(),
            size: 13.0,
            foreground: nsh_core::color::rgb(0xeeeeee).into(),
            background: nsh_core::color::rgb(0x18191b).into(),
            selection: nsh_core::color::rgb(0x0870e4).into(),
            search: nsh_core::color::rgb(0xffffff).into(),
        })
    }

    fn row(text: &str) -> Arc<[GridRun]> {
        Arc::from([GridRun {
            col: 0,
            cells: text.chars().count(),
            selected: false,
            hyperlink: None,
            run: TerminalRun::new(text, TerminalStyle::default()),
        }])
    }

    fn make_scene(
        rows: Vec<Arc<[GridRun]>>,
        cfg: Arc<PaintConfig>,
        hits: Arc<Vec<crate::terminal::SearchHit>>,
    ) -> Arc<Scene> {
        let count = rows.len();
        Arc::new(Scene {
            snap: Arc::new(WindowSnap {
                frame_id: 1,
                frame: FrameMeta {
                    cols: 10,
                    rows: count as u16,
                    cursor: Cursor {
                        position: Some((0, 0)),
                        visible: true,
                        blinking: false,
                        wide_tail: false,
                        password_input: false,
                        style: 0,
                    },
                    cursor_color: None,
                },
                rows,
                text: String::new(),
                origin: 0,
                count,
                alternate: false,
                images: Vec::new(),
            }),
            config: cfg,
            hits,
            current: 0,
        })
    }

    #[test]
    fn scene_dirty_area_tracks_unchanged_partial_and_full_redraws() {
        let cfg = test_config();
        let hits = Arc::new(Vec::new());
        let r0 = row("line0");
        let r1 = row("line1");
        let r2 = row("line2");
        let s1 = make_scene(
            vec![Arc::clone(&r0), Arc::clone(&r1), Arc::clone(&r2)],
            Arc::clone(&cfg),
            Arc::clone(&hits),
        );
        assert_eq!(scene_dirty_area(None, Some(&s1)), DirtyArea::Full);
        assert_eq!(scene_dirty_area(Some(&s1), Some(&s1)), DirtyArea::None);

        // Identical row Arcs in a new Scene (e.g. cursor blink only) require no native redraw.
        let s1_same_rows = make_scene(
            vec![Arc::clone(&r0), Arc::clone(&r1), Arc::clone(&r2)],
            Arc::clone(&cfg),
            Arc::clone(&hits),
        );
        assert_eq!(
            scene_dirty_area(Some(&s1), Some(&s1_same_rows)),
            DirtyArea::None
        );

        // Replacing only row 1 invalidates just the vertical band around row 1.
        let s2 = make_scene(
            vec![Arc::clone(&r0), row("edited"), Arc::clone(&r2)],
            Arc::clone(&cfg),
            Arc::clone(&hits),
        );
        assert_eq!(
            scene_dirty_area(Some(&s1), Some(&s2)),
            DirtyArea::Rect(NSRect::new(
                NSPoint::new(0.0, 19.0),
                NSSize::new(80.0, 22.0)
            ))
        );

        // Replacing search hits triggers a full redraw.
        let s3 = make_scene(
            vec![Arc::clone(&r0), Arc::clone(&r1), Arc::clone(&r2)],
            cfg,
            Arc::new(Vec::new()),
        );
        assert_eq!(scene_dirty_area(Some(&s1), Some(&s3)), DirtyArea::Full);
    }
}
