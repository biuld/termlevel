//! A fixed terminal grid. Rust owns snapshots and native drawing; NSH owns layout.
use super::{
    FileLink, SearchStatus, SessionTerminalEvent, SessionTerminalProps, input::InputState, keys,
    link, paint, platform, scroll::Scrollbar, surface::SurfaceController, window,
};
use crate::{
    sessions::{MouseReport, SessionHandle},
    terminal::SearchHit,
};
use nsh_base::{TerminalSize, input, theme};
use nsh_core::element::desktop::{MenuItem, popup_menu_at};
use nsh_core::prelude::*;
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::Arc,
    time::{Duration, Instant},
};

/// Non-reactive engine-thread state grouped behind one `Rc` so cloning `Display`
/// for event closures stays cheap.
struct DisplayState {
    input_state: RefCell<InputState>,
    drag: Cell<Option<(u16, usize)>>,
    drag_mods: Cell<nsh_core::keymap::Modifiers>,
    scrollbar_grab: Cell<Option<f32>>,
    scrollbar_hover: Cell<bool>,
    scrollbar_activity: Cell<Option<Instant>>,
    wheel_delta: Cell<(f32, f32)>,
    cmd_hover: Cell<bool>,
    menu_gesture: Cell<bool>,
    observed_revision: Cell<u64>,
    observed_epoch: Cell<u64>,
    observed_follow: Cell<u64>,
    observed_capture: Cell<u64>,
    observed_focus_request: Cell<u64>,
    last_grid: Cell<Option<(TerminalSize, u32, u32)>>,
    last_activity: Cell<Option<Instant>>,
    reset: Cell<Instant>,
    started: Instant,
}

#[derive(Clone)]
pub(super) struct Display {
    session: Arc<SessionHandle>,
    props: SessionTerminalProps,
    pub input: ElementRef,
    cursor_ref: ElementRef,
    focused: Signal<bool>,
    composing: Signal<bool>,
    /// Marked text lives in the native field editor, not in `value`, so the
    /// field width must measure it separately.
    composition_text: Signal<String>,
    value: Signal<String>,
    viewport: Signal<Size<Points>>,
    cell_width: Memo<Points>,
    paint_config: Memo<Arc<paint::PaintConfig>>,
    scrollbar_opacity: Signal<f32>,
    blink: Signal<bool>,
    synthetic_keys: Signal<bool>,
    hover: Signal<Option<link::Resolved>>,
    rules: Memo<Arc<link::Rules>>,
    surface: SurfaceController,
    binding: Arc<platform::SurfaceBinding>,
    pub search: Search,
    local: Rc<DisplayState>,
}

mod chrome;
mod cursor;
mod interaction;
mod links;
mod native;
mod search;
#[cfg(test)]
mod tests;

use chrome::link_overlay;
pub(super) use search::Search;
#[cfg(test)]
use {
    interaction::{release_action, release_action_in_snap},
    links::file_link,
    native::whole_rows,
};

impl Display {
    pub fn new(session: Arc<SessionHandle>, props: SessionTerminalProps) -> Result<Self, String> {
        let cell_width = computed(move || {
            Points(crate::runtime::terminal_cell_width(
                &family(props),
                props.font_size.get().0,
            ))
        });
        let paint_config = computed(move || {
            let t = theme();
            Arc::new(paint::PaintConfig {
                cw: cell_width.get().0,
                lh: props.line_height.get().0,
                family: family(props).to_string(),
                size: props.font_size.get().0,
                foreground: nsh_core::element::color(default_color(
                    props.default_foreground,
                    t.foreground,
                )),
                background: nsh_core::element::color(default_color(
                    props.default_background,
                    t.background,
                )),
                selection: nsh_core::element::color(t.primary),
                search: nsh_core::element::color(t.foreground),
            })
        });
        let surface = SurfaceController::new(session.clone())?;
        let binding = platform::SurfaceBinding::new(&session, surface.notifier());
        let link_settings = props.link_settings;
        let rules = computed(move || link::Rules::from_json(link_settings.get().as_deref()));
        let now = Instant::now();
        let display = Self {
            session: session.clone(),
            props,
            input: element_ref(),
            cursor_ref: element_ref(),
            focused: signal(false),
            composing: signal(false),
            composition_text: signal(String::new()),
            value: signal(String::new()),
            viewport: signal(Size::default()),
            cell_width,
            paint_config,
            scrollbar_opacity: signal(0.0),
            blink: signal(true),
            synthetic_keys: signal(synthetic_keys()),
            hover: signal(None),
            rules,
            surface: surface.clone(),
            binding,
            search: Search::new(session.clone(), surface),
            local: Rc::new(DisplayState {
                input_state: RefCell::default(),
                drag: Cell::default(),
                drag_mods: Cell::default(),
                scrollbar_grab: Cell::default(),
                scrollbar_hover: Cell::default(),
                scrollbar_activity: Cell::default(),
                wheel_delta: Cell::default(),
                cmd_hover: Cell::default(),
                menu_gesture: Cell::default(),
                observed_revision: Cell::new(0),
                observed_epoch: Cell::new(0),
                observed_follow: Cell::new(0),
                observed_capture: Cell::new(0),
                observed_focus_request: Cell::new(0),
                last_grid: Cell::new(None),
                last_activity: Cell::new(None),
                reset: Cell::new(now),
                started: now,
            }),
        };
        #[cfg(debug_assertions)]
        platform::track(display.session.info().id, display.input, display.cursor_ref);
        Ok(display)
    }

    /// Whether a resolved link is currently under the pointer.
    pub(super) fn link_hovered(&self) -> bool {
        self.hover.with_untracked(Option::is_some)
    }

    pub(super) fn focus(&self) {
        if self.synthetic_keys.get_untracked() {
            self.input.focus();
        } else {
            platform::focus_surface(self.binding.id());
        }
    }

    pub(super) fn blur(&self) {
        platform::blur_surface(self.binding.id());
        if self.synthetic_keys.get_untracked() {
            self.input.blur();
        }
    }

    pub(super) fn take_focus_request(&self) -> bool {
        let next = self.binding.focus_request_epoch();
        self.local.observed_focus_request.replace(next) != next
    }

    pub(super) fn notifier(&self) -> Arc<tokio::sync::Notify> {
        self.surface.notifier()
    }

    pub(super) fn note_activity(&self) {
        self.local.last_activity.set(Some(Instant::now()));
        self.surface.wake();
    }

    pub(super) fn cadence_state(&self, now: Instant) -> super::FrameCadence {
        use std::sync::atomic::Ordering;
        let visible = self.props.visible.get_untracked();
        let synthetic = self.synthetic_keys.get_untracked();
        let binding_dirty = (self.binding.is_composing()
            || self.local.input_state.borrow().composing)
            != self.composing.get_untracked()
            || (!synthetic && self.binding.is_focused() != self.focused.get_untracked())
            || self.binding.follow_epoch() != self.local.observed_follow.get()
            || self.binding.capture_epoch() != self.local.observed_capture.get();
        let active_work = visible
            && (binding_dirty
                || self.surface.has_pending_work()
                || self.session.revision.load(Ordering::Acquire)
                    != self.local.observed_revision.get()
                || self.session.input_epoch.load(Ordering::Acquire)
                    != self.local.observed_epoch.get()
                || self.session.check_images.load(Ordering::Acquire));
        let blink_deadline = if visible && self.focused.get_untracked() {
            let snap = self.surface.snap().get_untracked();
            if snap.frame.cursor.visible && snap.frame.cursor.blinking {
                let elapsed = now
                    .saturating_duration_since(self.local.reset.get())
                    .as_millis() as u64;
                let rem = 500 - (elapsed % 500);
                Some(now + Duration::from_millis(rem.max(1)))
            } else {
                None
            }
        } else {
            None
        };
        super::FrameCadence {
            now,
            visible,
            active_work,
            last_activity: self.local.last_activity.get(),
            cmd_hover: self.local.cmd_hover.get(),
            blink_deadline,
            search_deadline: self.search.deadline(),
            scrollbar_activity: self.local.scrollbar_activity.get(),
            scrollbar_visible: self.scrollbar_opacity.get_untracked() > 0.0,
        }
    }

    fn clear_link_hover(&self) {
        if self.link_hovered() {
            self.hover.set(None);
        }
        self.surface.queue_hover(None);
        self.local.cmd_hover.set(false);
    }

    fn sync_reattached(&self) {
        if self.surface.ensure_reattached()
            != crate::core_client::handle::ReattachState::HostReconnected
        {
            return;
        }
        self.session.set_colors(
            self.props.default_foreground.get_untracked().as_deref(),
            self.props.default_background.get_untracked().as_deref(),
        );
        if let Some((size, cw, lh)) = self.local.last_grid.get() {
            self.session.resize_grid(size, cw, lh);
        }
    }

    fn update_surface(&self, now: Instant) -> bool {
        self.sync_reattached();
        let rules = self.rules.get_untracked();
        let hovered_at = self
            .hover
            .with_untracked(|hover| hover.as_ref().map(|resolved| resolved.at));
        let tick = self.surface.tick(now, &rules, hovered_at);
        if let Some(hover) = tick.hover {
            self.hover.set(hover);
        }
        tick.changed
    }

    /// The single per-session frame. Output, input follow, pointer work, the
    /// cursor overlay, image animation and search all advance here; the
    /// terminal is sampled at most once.
    pub(super) fn frame(&self) {
        use std::sync::atomic::Ordering;
        let _stepping = self.surface.begin_step();
        #[cfg(debug_assertions)]
        {
            let synthetic = synthetic_keys();
            if self.synthetic_keys.get_untracked() != synthetic {
                self.synthetic_keys.set(synthetic);
            }
        }
        let visible = self.props.visible.get_untracked();
        if !visible || self.props.input_blocked.get_untracked() {
            self.cancel_drag();
            self.clear_link_hover();
            if !visible {
                self.local.scrollbar_hover.set(false);
                return;
            }
        }
        let now = Instant::now();
        let mut active_frame = false;
        let composing = self.binding.is_composing() || self.local.input_state.borrow().composing;
        if self.composing.get_untracked() != composing {
            self.composing.set(composing);
            active_frame = true;
        }
        if !self.synthetic_keys.get_untracked() {
            let focused = self.binding.is_focused();
            if self.focused.get_untracked() != focused {
                self.focused.set(focused);
                active_frame = true;
            }
        }
        let follow = self.binding.follow_epoch();
        if self.local.observed_follow.replace(follow) != follow {
            self.surface.request_follow();
            self.local.reset.set(now);
            active_frame = true;
        }
        let capture = self.binding.capture_epoch();
        if self.local.observed_capture.replace(capture) != capture {
            self.surface.request_capture();
            active_frame = true;
        }
        let revision = self.session.revision.load(Ordering::Acquire);
        if self.local.observed_revision.replace(revision) != revision {
            self.surface.request_capture();
            self.local.reset.set(now);
            active_frame = true;
        }
        let epoch = self.session.input_epoch.load(Ordering::Acquire);
        if self.local.observed_epoch.replace(epoch) != epoch {
            self.surface.request_follow();
            self.local.reset.set(now);
            active_frame = true;
        }
        if self.local.cmd_hover.get() && !platform::command_down() && !platform::synthetic_keys() {
            self.clear_link_hover();
        }
        if self.update_surface(now) {
            self.flash_scrollbar();
            self.search.invalidate();
            active_frame = true;
        }
        if active_frame {
            self.local.last_activity.set(Some(now));
        }
        let active = self.local.scrollbar_hover.get()
            || self.local.scrollbar_grab.get().is_some()
            || self.local.drag.get().is_some();
        let opacity = if active {
            1.0
        } else {
            self.local.scrollbar_activity.get().map_or(0.0, |last| {
                let age = now.saturating_duration_since(last).as_secs_f32();
                (1.0 - ((age - 0.8) / 0.18).max(0.0)).clamp(0.0, 1.0)
            })
        };
        if self.scrollbar_opacity.get_untracked() != opacity {
            self.scrollbar_opacity.set(opacity);
        }
        if self.focused.get_untracked() {
            let phase = now
                .saturating_duration_since(self.local.reset.get())
                .as_millis()
                % 1000
                < 500;
            if self.blink.get_untracked() != phase {
                self.blink.set(phase);
            }
        } else if !self.blink.get_untracked() {
            self.blink.set(true);
        }
        if self.session.check_images.load(Ordering::Acquire) {
            let elapsed_ms = now
                .saturating_duration_since(self.local.started)
                .as_millis() as u64;
            self.surface.tick_images(elapsed_ms);
        }
        self.search.step();
    }

    pub fn element(&self, cx: Scope<super::SessionTerminalEvent>) -> impl IntoElement + use<> {
        self.bind_keys(cx);
        platform::install_input(
            self.session.clone(),
            self.props.active,
            self.cell_width,
            self.props.line_height,
        );
        let props = self.props;
        let focus_display = self.clone();
        effect(move || {
            let active = props.active.get();
            let visible = props.visible.get();
            let blocked = props.input_blocked.get();
            focus_display.binding.set_active(active);
            focus_display.binding.set_visible(visible);
            focus_display.binding.set_input_blocked(blocked);
            if active && visible && !blocked {
                focus_display.focus();
            } else {
                focus_display.blur();
            }
        });
        let resumed = self.clone();
        effect(move || {
            let visible = props.visible.get();
            let _blocked = props.input_blocked.get();
            if visible {
                // Showing a pane must not wait for the next tick to see the
                // current window. This is the one capture outside the frame.
                resumed.surface.request_capture();
                resumed.update_surface(Instant::now());
            } else {
                resumed.surface.pause();
            }
            resumed.surface.wake();
        });
        let layout = self.clone();
        effect(move || {
            let viewport = layout.viewport.get();
            let (cw, lh) = (layout.cell_width.get().0, props.line_height.get().0);
            if cw <= 0.0 || lh <= 0.0 || viewport.width.0 <= 0.0 || viewport.height.0 <= 0.0 {
                return;
            }
            let size = TerminalSize::new(
                (viewport.width.0 / cw).floor().clamp(1.0, u16::MAX as f32) as u16,
                (viewport.height.0 / lh).floor().clamp(1.0, u16::MAX as f32) as u16,
            );
            let key = (size, cw.round().max(1.0) as u32, lh.round().max(1.0) as u32);
            if layout.local.last_grid.replace(Some(key)) != Some(key) {
                layout.cancel_drag();
                layout.clear_link_hover();
                layout.session.resize_grid(size, key.1, key.2);
                layout.surface.request_capture();
            }
        });
        let dropped = self.clone();
        let press_display = self.clone();
        let layout_display = self.clone();
        let viewport = self.viewport;
        let first_layout = Cell::new(true);
        view()
            .overflow_hidden()
            .on_file_drop(move |event: &FileDropEvent| dropped.handle_file_drop(event, cx))
            .font_family(move || family(props))
            .text_size(move || Length::from(props.font_size.get()))
            .text_color(move || default_color(props.default_foreground, theme().foreground))
            .on_press(move |_: &PressEvent| {
                cx.emit(super::SessionTerminalEvent::FocusRequest(true));
                press_display.focus();
            })
            .child(
                view()
                    .flex_1()
                    .min_h(px(0.0))
                    .overflow_hidden()
                    .on_layout(move |b: &Bounds<Points>| {
                        viewport.set(b.size);
                        if first_layout.replace(false)
                            && props.active.get_untracked()
                            && props.visible.get_untracked()
                            && !props.input_blocked.get_untracked()
                        {
                            layout_display.focus();
                        }
                    })
                    .child(self.grid_view(cx)),
            )
            .child(self.scrollbar(cx))
    }
}

fn family(props: SessionTerminalProps) -> SharedString {
    props
        .font_family
        .get()
        .or_else(|| theme().font_mono.clone())
        .unwrap_or_else(|| "monospace".into())
}
fn default_color(prop: Prop<Option<SharedString>>, fallback: AdaptiveColor) -> AdaptiveColor {
    prop.get()
        .and_then(|c| c.parse::<Hsla>().ok())
        .map(AdaptiveColor::from)
        .unwrap_or(fallback)
}

fn synthetic_keys() -> bool {
    platform::synthetic_keys()
}
