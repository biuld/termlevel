//! Native sidebar pet companion powered by locally installed Codex Pets (`~/.codex/pets/`).

mod catalog;
pub(crate) mod platform;
mod presentation;
mod state;

pub(crate) use catalog::PetCatalogItem;

use nsh_base::theme;
use nsh_core::prelude::*;
use presentation::PetFrame;
use state::{PetAnimator, PetMood, PetTrigger};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    time::Duration,
};

const TICK_INTERVAL_MS: u64 = 66;

/// Native service exposing installed Codex Pet packages from `~/.codex/pets/`.
#[module]
pub struct Pets;

#[module]
impl Pets {
    /// Discover valid Codex Pet packages installed in `~/.codex/pets/`.
    /// Returns an empty list in preview mode without accessing local user storage.
    pub fn list() -> Vec<PetCatalogItem> {
        if crate::runtime::Runtime::preview_mode() {
            return Vec::new();
        }
        catalog::scan_directory(&catalog::pets_root())
    }

    /// Return the resolved local Codex pets directory path for display in Settings.
    pub fn directory() -> String {
        catalog::pets_root().to_string_lossy().into_owned()
    }

    /// Ensure `~/.codex/pets` exists and open it in Finder.
    pub async fn open_directory() -> Result<(), String> {
        if crate::runtime::Runtime::preview_mode() {
            return Ok(());
        }
        let dir = catalog::pets_root();
        let _ = std::fs::create_dir_all(&dir);
        nsh_core::element::open_path(dir).await
    }
}

/// Props for the native Codex Pet stage component.
#[derive(Clone, Copy, PartialEq, Props)]
pub struct PetStageProps {
    /// Absolute path to the selected Codex Pet spritesheet (`.webp` or `.png`).
    pub spritesheet_path: Prop<SharedString>,
    /// Atlas version hint (`1` = 8x9, `2` = 8x11 with 16-direction gaze, `0` = auto).
    #[prop(default = 0)]
    pub sprite_version: Prop<u32>,
    /// Aggregated OSC mood (`idle`, `working`, `paused`, `blocked`, `done`, `error`).
    pub mood: Prop<Option<SharedString>>,
    /// Edge-triggered reaction (`done`, `bell`, `cmd_fail`, `poke`).
    pub trigger: Prop<Option<SharedString>>,
    /// Monotonic counter incremented whenever a new reaction trigger fires.
    #[prop(default = 0)]
    pub trigger_seq: Prop<u32>,
    /// Monotonic counter incremented on fresh OSC status/progress activity.
    #[prop(default = 0)]
    pub activity_seq: Prop<u32>,
    /// Whether the sidebar is expanded (`true` enables patrol, `false` centers).
    #[prop(default = true)]
    pub expanded: Prop<bool>,
    /// Whether the pet stage is currently visible on screen.
    #[prop(default = true)]
    pub visible: Prop<bool>,
    /// Respect system Reduce Motion preference.
    #[prop(default = false)]
    pub reduce_motion: Prop<bool>,
    /// Deterministic preview mode disables animation timers.
    #[prop(default = false)]
    pub preview: Prop<bool>,
    /// Optional real measured progress (0..=100) from OSC 9;4 or OSC 7501.
    pub progress: Prop<Option<f32>>,
    /// Optional progress presentation tone (`normal`, `paused`, `error`).
    pub progress_state: Prop<Option<SharedString>>,
    /// Accessible label describing the pet and active OSC status.
    pub accessibility_label: Prop<Option<SharedString>>,
}

/// Events emitted from the native pet stage back to TSX.
#[derive(Debug, Clone, PartialEq, Event)]
pub enum PetStageEvent {
    /// The user clicked the pet stage.
    Activate,
}

/// Native macOS sprite stage rendering one Codex Pet driven by OSC terminal status.
#[component]
pub fn PetStage(props: PetStageProps, cx: Scope<PetStageEvent>) -> impl IntoElement {
    let animator = Rc::new(RefCell::new(PetAnimator::new()));
    let frame_rev = signal(0u64);
    let stage_bounds = signal(Size::default());
    let last_trigger_seq = Rc::new(Cell::new(0u32));
    let last_activity_seq = Rc::new(Cell::new(0u32));

    let spritesheet_path = props.spritesheet_path;
    let sprite_version = props.sprite_version;
    let mood = props.mood;
    let trigger = props.trigger;
    let trigger_seq = props.trigger_seq;
    let activity_seq = props.activity_seq;
    let expanded = props.expanded;
    let visible = props.visible;
    let reduce_motion = props.reduce_motion;
    let preview = props.preview;
    let progress = props.progress;
    let progress_state = props.progress_state;
    let accessibility_label = props.accessibility_label;

    // Apply mood changes immediately without waiting for the next timer tick.
    {
        let animator = Rc::clone(&animator);
        effect(move || {
            let next_mood = mood
                .get()
                .as_deref()
                .map(PetMood::parse)
                .unwrap_or(PetMood::Idle);
            animator.borrow_mut().set_mood(next_mood);
            frame_rev.update(|n| *n = n.wrapping_add(1));
        });
    }

    // Apply edge-triggered reactions (`done`, `bell`, `cmd_fail`, `poke`) once per sequence increment.
    {
        let animator = Rc::clone(&animator);
        let last_seq = Rc::clone(&last_trigger_seq);
        effect(move || {
            let seq = trigger_seq.get();
            if seq == 0 || seq == last_seq.get() {
                return;
            }
            last_seq.set(seq);
            if let Some(kind) = trigger.get().as_deref().and_then(PetTrigger::parse) {
                animator.borrow_mut().trigger(kind);
                frame_rev.update(|n| *n = n.wrapping_add(1));
            }
        });
    }

    // Refresh active-state freshness whenever OSC telemetry changes so live work stays awake.
    {
        let animator = Rc::clone(&animator);
        let last_seq = Rc::clone(&last_activity_seq);
        effect(move || {
            let seq = activity_seq.get();
            if seq == 0 || seq == last_seq.get() {
                return;
            }
            last_seq.set(seq);
            animator.borrow_mut().note_activity();
            frame_rev.update(|n| *n = n.wrapping_add(1));
        });
    }

    let last_pose = Rc::new(Cell::new(None::<(u32, u32, i32)>));

    // Run a lightweight native timer only when a real native surface is mounted,
    // visible, and allowed to animate. Headless test runs incur zero timer churn.
    {
        let animator = Rc::clone(&animator);
        let last_pose = Rc::clone(&last_pose);
        effect(move || {
            let active = presentation::has_native_surface()
                && visible.get()
                && !reduce_motion.get()
                && !preview.get()
                && !spritesheet_path.get().is_empty();
            if !active {
                return;
            }
            let anim = Rc::clone(&animator);
            let last_pose = Rc::clone(&last_pose);
            let handle = set_interval(Duration::from_millis(TICK_INTERVAL_MS), move || {
                let is_expanded = expanded.get_untracked();
                let supports_v2 = sprite_version.get_untracked() == 2;
                let pose = {
                    let mut guard = anim.borrow_mut();
                    guard.tick(TICK_INTERVAL_MS as u32, is_expanded);
                    guard.pose(is_expanded, false, supports_v2)
                };
                let quantized = (pose.row, pose.col, (pose.x_norm * 200.0).round() as i32);
                if last_pose.replace(Some(quantized)) != Some(quantized) {
                    frame_rev.update(|n| *n = n.wrapping_add(1));
                }
            });
            cleanup(move || handle.cancel());
        });
    }

    let frame_animator = Rc::clone(&animator);
    let surface = platform::surface(
        move || {
            let _ = frame_rev.get();
            let path = spritesheet_path.get().to_string();
            let version = sprite_version.get();
            let is_expanded = expanded.get();
            let static_pose = reduce_motion.get() || preview.get();
            let supports_v2 = version == 2;
            let pose = frame_animator
                .borrow()
                .pose(is_expanded, static_pose, supports_v2);
            let progress_val = progress
                .get()
                .filter(|v| v.is_finite() && (0.0..=100.0).contains(v))
                .map(|v| v / 100.0);
            let progress_color = progress_rgba(progress_state.get().as_deref());
            PetFrame {
                spritesheet_path: path,
                sprite_version: version,
                row: pose.row,
                col: pose.col,
                x_norm: pose.x_norm,
                expanded: is_expanded,
                progress: progress_val,
                progress_color,
            }
        },
        move || visible.get() && !spritesheet_path.get().is_empty(),
        move || {
            accessibility_label
                .get()
                .unwrap_or_else(|| SharedString::from("Sidebar pet"))
        },
    );

    let hover_animator = Rc::clone(&animator);
    let leave_animator = Rc::clone(&animator);
    let press_animator = Rc::clone(&animator);
    view()
        .relative()
        .w_full()
        .h_full()
        .on_layout(move |bounds: &Bounds<Points>| {
            stage_bounds.set(bounds.size);
        })
        .on_mouse_move(move |event: &MouseEvent| {
            if sprite_version.get_untracked() != 2 {
                return;
            }
            let size = stage_bounds.get_untracked();
            if size.width.0 <= 1.0 || size.height.0 <= 1.0 {
                return;
            }
            let is_expanded = expanded.get_untracked();
            let x_norm = if is_expanded {
                hover_animator.borrow().x_norm()
            } else {
                0.5
            };
            let pet_x = 24.0 + x_norm * (size.width.0 - 48.0).max(0.0);
            let pet_y = size.height.0 * 0.52;
            let dx = event.position.x.0 - pet_x;
            let dy = event.position.y.0 - pet_y;
            hover_animator.borrow_mut().set_look_vector(Some((dx, dy)));
            frame_rev.update(|n| *n = n.wrapping_add(1));
        })
        .on_mouse_leave(move |_: &MouseEvent| {
            if sprite_version.get_untracked() != 2 {
                return;
            }
            leave_animator.borrow_mut().set_look_vector(None);
            frame_rev.update(|n| *n = n.wrapping_add(1));
        })
        .on_press(move |_: &PressEvent| {
            press_animator.borrow_mut().trigger(PetTrigger::Poke);
            frame_rev.update(|n| *n = n.wrapping_add(1));
            cx.emit(PetStageEvent::Activate);
        })
        .child(surface)
}

fn progress_rgba(state: Option<&str>) -> [f32; 4] {
    let t = theme();
    let adaptive = match state {
        Some("error") => t.destructive,
        Some("paused") => t.muted_foreground,
        _ => t.primary,
    };
    let rgba = nsh_core::Rgba::from(nsh_core::element::color(adaptive));
    [rgba.r, rgba.g, rgba.b, rgba.a]
}
