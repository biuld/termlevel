//! Platform-neutral latest-frame channel and native component binding for the sidebar pet.

use nsh_core::{JsonValue, prelude::*};
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, OnceLock, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

pub(super) const COMPONENT_NAME: &str = "termlevel.pet-surface";

static NATIVE_SURFACE_REGISTERED: AtomicBool = AtomicBool::new(false);

pub(super) fn mark_native_surface_registered() {
    NATIVE_SURFACE_REGISTERED.store(true, Ordering::Release);
}

pub(super) fn has_native_surface() -> bool {
    NATIVE_SURFACE_REGISTERED.load(Ordering::Acquire)
}

/// Immutable snapshot consumed by the platform renderer.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct PetFrame {
    pub(crate) spritesheet_path: String,
    pub(crate) sprite_version: u32,
    pub(crate) row: u32,
    pub(crate) col: u32,
    pub(crate) x_norm: f32,
    pub(crate) expanded: bool,
    pub(crate) progress: Option<f32>,
    pub(crate) progress_color: [f32; 4],
}

type Slots = HashMap<u64, Weak<Slot>>;

fn slots() -> &'static Mutex<Slots> {
    static SLOTS: OnceLock<Mutex<Slots>> = OnceLock::new();
    SLOTS.get_or_init(Mutex::default)
}

pub(super) struct Slot {
    id: u64,
    frame: Mutex<Option<Arc<PetFrame>>>,
    revision: AtomicU64,
}

impl Drop for Slot {
    fn drop(&mut self) {
        slots().lock().unwrap().remove(&self.id);
    }
}

impl Slot {
    pub(super) fn latest(&self) -> Option<Arc<PetFrame>> {
        self.frame.lock().unwrap().clone()
    }
}

#[derive(Clone)]
pub(super) struct Publisher(Arc<Slot>);

impl Publisher {
    pub(super) fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let slot = Arc::new(Slot {
            id: NEXT.fetch_add(1, Ordering::Relaxed),
            frame: Mutex::new(None),
            revision: AtomicU64::new(0),
        });
        slots()
            .lock()
            .unwrap()
            .insert(slot.id, Arc::downgrade(&slot));
        Self(slot)
    }

    pub(super) fn publish(&self, frame: Arc<PetFrame>) -> JsonValue {
        *self.0.frame.lock().unwrap() = Some(frame);
        let rev = self.0.revision.fetch_add(1, Ordering::Relaxed) + 1;
        JsonValue::Array(vec![self.0.id.into(), rev.into()])
    }
}

pub(super) fn resolve(value: Option<&JsonValue>) -> Option<Arc<Slot>> {
    let id = value.and_then(|v| v.get(0)).and_then(JsonValue::as_u64)?;
    slots().lock().unwrap().get(&id).and_then(Weak::upgrade)
}

pub(super) fn element(
    frame: impl Fn() -> PetFrame + 'static,
    visible: impl Fn() -> bool + 'static,
    label: impl Fn() -> SharedString + 'static,
) -> impl IntoElement {
    let publisher = Publisher::new();
    nsh_core::element::native(COMPONENT_NAME)
        .prop("visible", move || JsonValue::Bool(visible()))
        .prop("frame", move || publisher.publish(Arc::new(frame())))
        .absolute()
        .inset_0()
        .role(AccessibilityRole::Image)
        .label(label)
        .pointer_events(PointerEvents::None)
        .into_element()
}
