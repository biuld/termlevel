//! macOS AppKit native component host for the sidebar Codex Pet surface.

mod sheet;

use crate::pet_stage::presentation::{self, COMPONENT_NAME, PetFrame, Slot};
use nsh_core::{JsonValue, prelude::*};
use nsh_platform_macos::{Components, NativeComponent};
use objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::Retained,
    runtime::AnyObject,
};
use objc2_app_kit::{
    NSGraphicsContext, NSView, NSViewLayerContentsPlacement, NSViewLayerContentsRedrawPolicy,
};
use objc2_core_graphics::CGContext;
use objc2_foundation::{NSObjectProtocol, NSPoint, NSRect, NSString};
use sheet::{LoadedSheet, draw_pet, load_spritesheet, rect};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::Arc,
};

#[link(name = "QuartzCore", kind = "framework")]
unsafe extern "C" {
    static kCAContentsFormatRGBA8Uint: &'static NSString;
}

pub(crate) fn register_components(components: &Components) {
    presentation::mark_native_surface_registered();
    components.register(
        COMPONENT_NAME,
        Rc::new(|_| {
            let mtm = MainThreadMarker::new().expect("native components mount on main thread");
            let view = PetSurface::alloc(mtm).set_ivars(Ivars::new());
            // SAFETY: initialize the allocated NSView subclass once.
            let view: Retained<PetSurface> =
                unsafe { msg_send![super(view), initWithFrame: NSRect::ZERO] };
            view.setWantsLayer(true);
            view.setLayerContentsRedrawPolicy(NSViewLayerContentsRedrawPolicy::DuringViewResize);
            view.setLayerContentsPlacement(NSViewLayerContentsPlacement::TopLeft);
            configure_layer(&view);
            Box::new(Component(view))
        }),
    );
}

pub(in crate::pet_stage) fn surface(
    frame: impl Fn() -> PetFrame + 'static,
    visible: impl Fn() -> bool + 'static,
    label: impl Fn() -> SharedString + 'static,
) -> impl IntoElement {
    presentation::element(frame, visible, label)
}

struct Component(Retained<PetSurface>);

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
                    *self.0.ivars().last_frame.borrow_mut() = None;
                    configure_layer(&self.0);
                    self.0.setNeedsDisplay(true);
                } else {
                    *self.0.ivars().last_frame.borrow_mut() = None;
                    release_layer_backing(&self.0);
                }
            }
            "frame" => {
                let slot = presentation::resolve(value);
                let next_frame = slot.as_ref().and_then(|s| s.latest());
                *self.0.ivars().slot.borrow_mut() = slot;
                if !self.0.ivars().visible.get() {
                    *self.0.ivars().last_frame.borrow_mut() = None;
                    return;
                }
                let changed = {
                    let mut prev = self.0.ivars().last_frame.borrow_mut();
                    let same = match (prev.as_ref(), next_frame.as_ref()) {
                        (Some(a), Some(b)) => Arc::ptr_eq(a, b) || a == b,
                        (None, None) => true,
                        _ => false,
                    };
                    if !same {
                        *prev = next_frame;
                    }
                    !same
                };
                if changed {
                    configure_layer(&self.0);
                    self.0.setNeedsDisplay(true);
                }
            }
            _ => {}
        }
    }
}

fn configure_layer(view: &PetSurface) {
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

fn release_layer_backing(view: &PetSurface) {
    unsafe {
        let layer: Option<Retained<AnyObject>> = msg_send![view, layer];
        if let Some(layer) = layer {
            let _: () = msg_send![&layer, setContents: std::ptr::null::<AnyObject>()];
        }
    }
}

struct Ivars {
    visible: Cell<bool>,
    slot: RefCell<Option<Arc<Slot>>>,
    last_frame: RefCell<Option<Arc<PetFrame>>>,
    sheet: RefCell<Option<Rc<LoadedSheet>>>,
    failed_path: RefCell<Option<String>>,
}

impl Ivars {
    fn new() -> Self {
        Self {
            visible: Cell::new(true),
            slot: RefCell::new(None),
            last_frame: RefCell::new(None),
            sheet: RefCell::new(None),
            failed_path: RefCell::new(None),
        }
    }
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "TermlevelPetSurface"]
    #[ivars = Ivars]
    struct PetSurface;
    unsafe impl NSObjectProtocol for PetSurface {}
    impl PetSurface {
        #[unsafe(method(isFlipped))]
        fn flipped(&self) -> bool { true }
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
        fn draw(&self, _rect: NSRect) {
            let frame = self.ivars().slot.borrow().as_ref().and_then(|s| s.latest());
            let (Some(frame), Some(context)) = (frame, NSGraphicsContext::currentContext()) else {
                return;
            };
            let mut sheet_ref = self.ivars().sheet.borrow_mut();
            let needs_load = sheet_ref.as_ref().is_none_or(|loaded| {
                loaded.path != frame.spritesheet_path
                    || loaded.version_hint != frame.sprite_version
            });
            if needs_load {
                let already_failed = self
                    .ivars()
                    .failed_path
                    .borrow()
                    .as_deref()
                    .is_some_and(|p| p == frame.spritesheet_path);
                if !already_failed {
                    if let Some(loaded) =
                        load_spritesheet(&frame.spritesheet_path, frame.sprite_version)
                    {
                        *sheet_ref = Some(loaded);
                        *self.ivars().failed_path.borrow_mut() = None;
                    } else {
                        *sheet_ref = None;
                        *self.ivars().failed_path.borrow_mut() = Some(frame.spritesheet_path.clone());
                    }
                }
            }
            let Some(sheet) = sheet_ref.as_deref() else {
                CGContext::clear_rect(
                    Some(&context.CGContext()),
                    rect(0.0, 0.0, self.bounds().size.width, self.bounds().size.height),
                );
                return;
            };
            draw_pet(&context.CGContext(), self.bounds(), &frame, sheet);
        }
    }
);
