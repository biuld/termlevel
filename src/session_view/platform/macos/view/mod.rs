//! AppKit native component host implementing `NSTextInputClient` and CoreText drawing.
//! Does not own PTYs or terminal state.

pub(in crate::session_view) mod binding;
mod layer;
mod responder;
#[cfg(test)]
mod tests;
mod text_input;

use super::{appkit, renderer::Renderer};
use crate::session_view::{
    paint::Scene,
    presentation::{self, COMPONENT_NAME, Slot},
};
use binding::SurfaceBinding;
use layer::{DirtyArea, configure_layer, release_layer_backing, scene_dirty_area};
use nsh_core::JsonValue;
use nsh_platform_macos::{Components, NativeComponent};
use objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
    rc::Retained,
    runtime::{AnyObject, Bool, ProtocolObject, Sel},
};
use objc2_app_kit::{
    NSEvent, NSGraphicsContext, NSTextInputClient, NSValidatedUserInterfaceItem, NSView,
    NSViewLayerContentsPlacement, NSViewLayerContentsRedrawPolicy,
};
use objc2_foundation::{
    NSArray, NSAttributedString, NSAttributedStringKey, NSObjectProtocol, NSPoint, NSRange,
    NSRangePointer, NSRect, NSUInteger,
};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::Arc,
};
use text_input::InputHost;

pub(in crate::session_view::platform::macos) fn register(components: &Components) {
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

struct Component(Retained<Surface>);

impl Drop for Component {
    fn drop(&mut self) {
        if let Some(binding) = self.0.ivars().binding.borrow_mut().take() {
            binding.set_composing(false);
            binding.set_focused(false);
            binding::unregister_surface(binding.id());
        }
    }
}

impl NativeComponent for Component {
    fn view(&self) -> Retained<NSView> {
        self.0.clone().into_super()
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        match name {
            "binding" => {
                let next_id = value.and_then(JsonValue::as_u64);
                let prev = self.0.ivars().binding.borrow().as_ref().map(|b| b.id());
                if prev == next_id {
                    return;
                }
                if let Some(old_id) = prev {
                    binding::unregister_surface(old_id);
                }
                let resolved = next_id.and_then(binding::resolve_binding);
                if let Some(b) = &resolved {
                    binding::register_surface(b.id(), &self.0);
                }
                *self.0.ivars().binding.borrow_mut() = resolved;
            }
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
                    self.0.discard_marked_text();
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
                let has_preedit = self.0.has_marked_text();
                let dirty = {
                    let mut prev = self.0.ivars().last_scene.borrow_mut();
                    let area = scene_dirty_area(prev.as_ref(), next_scene.as_ref(), has_preedit);
                    *prev = next_scene;
                    area
                };
                if has_preedit
                    && matches!(dirty, DirtyArea::Full)
                    && let Some(ctx) = self.0.inputContext()
                {
                    ctx.invalidateCharacterCoordinates();
                }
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

pub(super) struct Ivars {
    frames: Cell<u32>,
    visible: Cell<bool>,
    slot: RefCell<Option<Arc<Slot>>>,
    last_scene: RefCell<Option<Arc<Scene>>>,
    binding: RefCell<Option<Arc<SurfaceBinding>>>,
    renderer: RefCell<Renderer>,
    input: RefCell<InputHost>,
}

impl Ivars {
    fn new() -> Self {
        Self {
            frames: Cell::new(0),
            visible: Cell::new(true),
            slot: RefCell::new(None),
            last_scene: RefCell::new(None),
            binding: RefCell::new(None),
            renderer: RefCell::new(Renderer::shared()),
            input: RefCell::new(InputHost::default()),
        }
    }
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "TermlevelTerminalSurface"]
    #[ivars = Ivars]
    pub(in crate::session_view::platform::macos) struct Surface;

    unsafe impl NSObjectProtocol for Surface {}

    unsafe impl NSTextInputClient for Surface {
        #[unsafe(method(insertText:replacementRange:))]
        unsafe fn insert_text_replacement_range(
            &self,
            string: &AnyObject,
            replacement_range: NSRange,
        ) {
            self.ime_insert_text(string, replacement_range);
        }

        #[unsafe(method(doCommandBySelector:))]
        unsafe fn do_command_by_selector(&self, selector: Sel) {
            self.ime_do_command(selector);
        }

        #[unsafe(method(setMarkedText:selectedRange:replacementRange:))]
        unsafe fn set_marked_text_selected_range_replacement_range(
            &self,
            string: &AnyObject,
            selected_range: NSRange,
            replacement_range: NSRange,
        ) {
            self.ime_set_marked_text(string, selected_range, replacement_range);
        }

        #[unsafe(method(unmarkText))]
        fn unmark_text(&self) {
            self.ime_unmark_text();
        }

        #[unsafe(method(selectedRange))]
        fn selected_range(&self) -> NSRange {
            self.ime_selected_range()
        }

        #[unsafe(method(markedRange))]
        fn marked_range(&self) -> NSRange {
            self.ime_marked_range()
        }

        #[unsafe(method(hasMarkedText))]
        fn has_marked_text_objc(&self) -> bool {
            self.has_marked_text()
        }

        #[unsafe(method_id(attributedSubstringForProposedRange:actualRange:))]
        unsafe fn attributed_substring_for_proposed_range_actual_range(
            &self,
            range: NSRange,
            actual_range: NSRangePointer,
        ) -> Option<Retained<NSAttributedString>> {
            self.ime_attributed_substring(range, actual_range)
        }

        #[unsafe(method_id(validAttributesForMarkedText))]
        fn valid_attributes_for_marked_text(&self) -> Retained<NSArray<NSAttributedStringKey>> {
            NSArray::new()
        }

        #[unsafe(method(firstRectForCharacterRange:actualRange:))]
        unsafe fn first_rect_for_character_range_actual_range(
            &self,
            range: NSRange,
            actual_range: NSRangePointer,
        ) -> NSRect {
            self.ime_first_rect(range, actual_range)
        }

        #[unsafe(method(characterIndexForPoint:))]
        fn character_index_for_point(&self, _point: NSPoint) -> NSUInteger {
            0
        }
    }

    impl Surface {
        #[unsafe(method(isFlipped))]
        fn flipped(&self) -> bool { true }

        // The NSH grid parent owns pointer handling so selection, context menus
        // and wheel scrolling keep a single responder path.
        #[unsafe(method_id(hitTest:))]
        fn hit_test(&self, _point: NSPoint) -> Option<Retained<NSView>> { None }

        #[unsafe(method(acceptsFirstResponder))]
        fn accepts_first_responder(&self) -> bool { true }

        #[unsafe(method(becomeFirstResponder))]
        fn become_first_responder(&self) -> bool {
            let ok: bool = unsafe { msg_send![super(self), becomeFirstResponder] };
            if ok && let Some(binding) = self.ivars().binding.borrow().as_ref() {
                binding.set_focused(true);
            }
            ok
        }

        #[unsafe(method(resignFirstResponder))]
        fn resign_first_responder(&self) -> bool {
            self.discard_marked_text();
            self.ivars().input.borrow_mut().held.clear();
            let ok: bool = unsafe { msg_send![super(self), resignFirstResponder] };
            if ok && let Some(binding) = self.ivars().binding.borrow().as_ref() {
                binding.set_focused(false);
            }
            ok
        }

        #[unsafe(method(keyDown:))]
        fn key_down(&self, event: &NSEvent) {
            self.handle_key_down(event);
        }

        #[unsafe(method(keyUp:))]
        fn key_up(&self, event: &NSEvent) {
            self.handle_key_up(event);
        }

        #[unsafe(method(flagsChanged:))]
        fn flags_changed(&self, event: &NSEvent) {
            self.handle_flags_changed(event);
        }

        #[unsafe(method(paste:))]
        fn paste(&self, _sender: Option<&AnyObject>) {
            self.handle_paste();
        }

        #[unsafe(method(pasteAsPlainText:))]
        fn paste_as_plain_text(&self, _sender: Option<&AnyObject>) {
            self.handle_paste();
        }

        #[unsafe(method(copy:))]
        fn copy(&self, _sender: Option<&AnyObject>) {
            self.handle_copy();
        }

        #[unsafe(method(selectAll:))]
        fn select_all(&self, _sender: Option<&AnyObject>) {
            self.handle_select_all();
        }

        #[unsafe(method(validateUserInterfaceItem:))]
        fn validate_user_interface_item(
            &self,
            item: &ProtocolObject<dyn NSValidatedUserInterfaceItem>,
        ) -> Bool {
            self.validate_ui_item(item)
        }

        #[unsafe(method(viewDidMoveToWindow))]
        fn view_did_move_to_window(&self) {
            unsafe {
                let _: () = msg_send![super(self), viewDidMoveToWindow];
            }
            configure_layer(self);
            if !super::keyboard::synthetic_keys()
                && self.accepts_input()
                && let Some(window) = self.window()
                && !appkit::window_has_foreign_text_focus(&window)
            {
                window.makeFirstResponder(Some(self));
            }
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
            let scene = self
                .ivars()
                .slot
                .borrow()
                .as_ref()
                .and_then(|s| s.latest());
            let (Some(scene), Some(context)) = (scene, NSGraphicsContext::currentContext()) else {
                return;
            };
            let dirty = objc2_core_foundation::CGRect::new(
                objc2_core_foundation::CGPoint::new(rect.origin.x, rect.origin.y),
                objc2_core_foundation::CGSize::new(rect.size.width, rect.size.height),
            );
            let preedit = self.ivars().input.borrow().preedit.clone();
            self.ivars().renderer.borrow_mut().draw_in(
                &context.CGContext(),
                &scene,
                Some(dirty),
                preedit.as_ref(),
            );
            self.ivars().frames.set(self.ivars().frames.get().saturating_add(1));
        }
    }
);

impl Surface {
    pub(super) fn accepts_input(&self) -> bool {
        self.ivars()
            .binding
            .borrow()
            .as_ref()
            .is_some_and(|b| b.accepts_input())
    }

    #[cfg(debug_assertions)]
    pub(super) fn session_id(&self) -> Option<String> {
        self.ivars()
            .binding
            .borrow()
            .as_ref()
            .map(|b| b.session_id().to_owned())
    }

    #[cfg(debug_assertions)]
    pub(in crate::session_view::platform::macos) fn probe_preedit_text(&self) -> String {
        self.preedit_text()
    }

    #[cfg(debug_assertions)]
    pub(in crate::session_view::platform::macos) fn probe_anchor_page_origin(
        &self,
    ) -> Option<(f64, f64)> {
        let local = self.preedit_local_rect(
            NSRange::new(objc2_foundation::NSNotFound as usize, 0),
            std::ptr::null_mut(),
        );
        let window = self.window()?;
        let root = window.contentView()?;
        let in_root = self.convertRect_toView(local, Some(&root));
        let y = if root.isFlipped() {
            in_root.origin.y
        } else {
            root.bounds().size.height - (in_root.origin.y + in_root.size.height)
        };
        Some((in_root.origin.x, y))
    }
}

#[cfg(debug_assertions)]
pub(in crate::session_view::platform::macos) fn frames(view: &NSView) -> Option<u32> {
    if let Some(surface) = view.downcast_ref::<Surface>() {
        return Some(surface.ivars().frames.get());
    }
    let children = view.subviews();
    (0..children.count()).find_map(|i| frames(&children.objectAtIndex(i)))
}
