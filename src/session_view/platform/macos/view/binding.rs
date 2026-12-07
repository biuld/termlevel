//! Thread-safe binding between engine-thread `Display` and main-thread `TermlevelTerminalSurface`.
//!
//! Bindings hold only a `Weak<SessionHandle>` and atomic state flags; no AppKit
//! objects cross threads and no PTY lifetime is owned here.

use super::Surface;
use crate::sessions::SessionHandle;
use nsh_core::prelude::run_on_main_thread;
use objc2::rc::{Retained, Weak as ObjcWeak};
use objc2_app_kit::NSWindow;
use std::{
    cell::RefCell,
    collections::HashMap,
    sync::{
        Arc, Mutex, OnceLock, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

pub(in crate::session_view) struct SurfaceBinding {
    id: u64,
    session_id: String,
    session: Weak<SessionHandle>,
    active: AtomicBool,
    visible: AtomicBool,
    input_blocked: AtomicBool,
    focused: AtomicBool,
    composing: AtomicBool,
    follow_epoch: AtomicU64,
    capture_epoch: AtomicU64,
    focus_request_epoch: AtomicU64,
    wake: Arc<tokio::sync::Notify>,
}

static NEXT_BINDING_ID: AtomicU64 = AtomicU64::new(1);

fn bindings() -> &'static Mutex<HashMap<u64, Weak<SurfaceBinding>>> {
    static MAP: OnceLock<Mutex<HashMap<u64, Weak<SurfaceBinding>>>> = OnceLock::new();
    MAP.get_or_init(Mutex::default)
}

thread_local! {
    static SURFACES: RefCell<HashMap<u64, ObjcWeak<Surface>>> = RefCell::new(HashMap::new());
}

impl Drop for SurfaceBinding {
    fn drop(&mut self) {
        bindings().lock().unwrap().remove(&self.id);
    }
}

impl SurfaceBinding {
    pub(in crate::session_view) fn new(
        session: &Arc<SessionHandle>,
        wake: Arc<tokio::sync::Notify>,
    ) -> Arc<Self> {
        let id = NEXT_BINDING_ID.fetch_add(1, Ordering::Relaxed);
        let binding = Arc::new(Self {
            id,
            session_id: session.info().id,
            session: Arc::downgrade(session),
            active: AtomicBool::new(false),
            visible: AtomicBool::new(true),
            input_blocked: AtomicBool::new(false),
            focused: AtomicBool::new(false),
            composing: AtomicBool::new(false),
            follow_epoch: AtomicU64::new(0),
            capture_epoch: AtomicU64::new(0),
            focus_request_epoch: AtomicU64::new(0),
            wake,
        });
        bindings()
            .lock()
            .unwrap()
            .insert(id, Arc::downgrade(&binding));
        binding
    }

    pub(in crate::session_view) fn id(&self) -> u64 {
        self.id
    }

    pub(in crate::session_view) fn set_active(&self, active: bool) {
        self.active.store(active, Ordering::Release);
    }

    pub(in crate::session_view) fn set_visible(&self, visible: bool) {
        self.visible.store(visible, Ordering::Release);
    }

    pub(in crate::session_view) fn set_input_blocked(&self, blocked: bool) {
        self.input_blocked.store(blocked, Ordering::Release);
    }

    pub(in crate::session_view) fn is_focused(&self) -> bool {
        self.focused.load(Ordering::Acquire)
    }

    pub(in crate::session_view) fn is_composing(&self) -> bool {
        self.composing.load(Ordering::Acquire)
    }

    pub(in crate::session_view) fn follow_epoch(&self) -> u64 {
        self.follow_epoch.load(Ordering::Acquire)
    }

    pub(in crate::session_view) fn capture_epoch(&self) -> u64 {
        self.capture_epoch.load(Ordering::Acquire)
    }

    pub(in crate::session_view) fn focus_request_epoch(&self) -> u64 {
        self.focus_request_epoch.load(Ordering::Acquire)
    }

    pub(super) fn session(&self) -> Option<Arc<SessionHandle>> {
        self.session.upgrade()
    }

    pub(super) fn session_id(&self) -> &str {
        &self.session_id
    }

    pub(super) fn accepts_input(&self) -> bool {
        self.active.load(Ordering::Acquire)
            && self.visible.load(Ordering::Acquire)
            && !self.input_blocked.load(Ordering::Acquire)
    }

    pub(super) fn set_focused(&self, focused: bool) {
        let prev = self.focused.swap(focused, Ordering::AcqRel);
        if prev != focused {
            if let Some(session) = self.session() {
                session.focus_input(focused);
            }
            if focused {
                self.focus_request_epoch.fetch_add(1, Ordering::Release);
            }
            self.wake.notify_one();
        }
    }

    pub(super) fn set_composing(&self, composing: bool) {
        let prev = self.composing.swap(composing, Ordering::AcqRel);
        if prev != composing {
            if composing {
                self.note_follow();
            }
            self.wake.notify_one();
        }
    }

    pub(super) fn note_follow(&self) {
        self.follow_epoch.fetch_add(1, Ordering::Release);
        self.wake.notify_one();
    }

    pub(super) fn note_capture(&self) {
        self.capture_epoch.fetch_add(1, Ordering::Release);
        self.wake.notify_one();
    }
}

pub(super) fn resolve_binding(id: u64) -> Option<Arc<SurfaceBinding>> {
    bindings().lock().unwrap().get(&id).and_then(Weak::upgrade)
}

pub(super) fn register_surface(id: u64, surface: &Surface) {
    SURFACES.with(|map| {
        let mut map = map.borrow_mut();
        map.retain(|_, weak| weak.load().is_some());
        map.insert(id, ObjcWeak::from_retained(&Retained::from(surface)));
    });
}

pub(super) fn unregister_surface(id: u64) {
    SURFACES.with(|map| {
        map.borrow_mut().remove(&id);
    });
}

pub(in crate::session_view) fn focus_surface(id: u64) {
    drop(run_on_main_thread(move || {
        focus_surface_on_main(id);
    }));
}

pub(in crate::session_view) fn blur_surface(id: u64) {
    drop(run_on_main_thread(move || {
        blur_surface_on_main(id);
    }));
}

pub(super) fn focus_surface_on_main(id: u64) -> bool {
    let surface = SURFACES.with(|map| map.borrow().get(&id).and_then(ObjcWeak::load));
    let Some(surface) = surface else {
        return false;
    };
    if surface.isHiddenOrHasHiddenAncestor() {
        return false;
    }
    let Some(window) = surface.window() else {
        return false;
    };
    if window.firstResponder().is_some_and(|r| {
        std::ptr::eq(
            &*r as *const _ as *const (),
            &*surface as *const _ as *const (),
        )
    }) {
        return true;
    }
    window.makeFirstResponder(Some(&*surface))
}

pub(super) fn blur_surface_on_main(id: u64) {
    let surface = SURFACES.with(|map| map.borrow().get(&id).and_then(ObjcWeak::load));
    let Some(surface) = surface else {
        return;
    };
    let Some(window) = surface.window() else {
        return;
    };
    let is_first = window.firstResponder().is_some_and(|r| {
        std::ptr::eq(
            &*r as *const _ as *const (),
            &*surface as *const _ as *const (),
        )
    });
    if is_first {
        surface.discard_marked_text();
        let root = window.contentView();
        window.makeFirstResponder(root.as_deref().map(|v| &**v));
    }
}

/// Finds the active terminal surface in `window` (main thread only).
pub(in crate::session_view::platform::macos) fn active_surface_in(
    window: &NSWindow,
) -> Option<Retained<Surface>> {
    SURFACES.with(|map| {
        map.borrow().values().find_map(|weak| {
            let surface = weak.load()?;
            if surface.isHiddenOrHasHiddenAncestor() {
                return None;
            }
            let surf_win = surface.window()?;
            if !std::ptr::eq(&*surf_win, window) {
                return None;
            }
            surface.accepts_input().then_some(surface)
        })
    })
}

/// Finds the mounted terminal surface for `session_id` (main thread only).
#[cfg(debug_assertions)]
pub(in crate::session_view::platform::macos) fn surface_for_session(
    session_id: &str,
) -> Option<Retained<Surface>> {
    SURFACES.with(|map| {
        map.borrow().values().find_map(|weak| {
            let surface = weak.load()?;
            (surface.session_id().as_deref() == Some(session_id)).then_some(surface)
        })
    })
}
