//! A fixed terminal grid. Rust owns snapshots and native drawing; NSH owns layout.
use super::{
    FileLink, SearchStatus, SessionTerminalEvent, SessionTerminalProps, input::InputState, keys,
    link, paint, platform, scroll::Scrollbar, surface::SurfaceController, window,
};
use crate::{
    sessions::{MouseReport, SessionHandle},
    terminal::SearchHit,
};
use nsh_base::{TerminalColor, TerminalSize, input, theme};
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
    last_grid: Cell<Option<(TerminalSize, u32, u32)>>,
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
    pub search: Search,
    local: Rc<DisplayState>,
}

mod chrome;
mod interaction;
mod links;
mod native;
mod search;

use chrome::link_overlay;
pub(super) use search::Search;
#[cfg(test)]
use {interaction::release_action, links::file_link, native::whole_rows};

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
                last_grid: Cell::new(None),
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

    fn clear_link_hover(&self) {
        if self.link_hovered() {
            self.hover.set(None);
        }
        self.surface.queue_hover(None);
        self.local.cmd_hover.set(false);
    }

    fn sync_reattached(&self) {
        if !self.surface.ensure_reattached() {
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
        let revision = self.session.revision.load(Ordering::Acquire);
        if self.local.observed_revision.replace(revision) != revision {
            self.surface.request_capture();
            self.local.reset.set(now);
        }
        let epoch = self.session.input_epoch.load(Ordering::Acquire);
        if self.local.observed_epoch.replace(epoch) != epoch {
            self.surface.request_follow();
            self.local.reset.set(now);
        }
        if self.local.cmd_hover.get() && !platform::command_down() && !platform::synthetic_keys() {
            self.clear_link_hover();
        }
        if self.update_surface(now) {
            self.flash_scrollbar();
            self.search.invalidate();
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
        let input = self.input;
        effect(move || {
            if props.active.get() && props.visible.get() {
                input.focus();
            } else {
                input.blur();
            }
        });
        let resumed = self.clone();
        effect(move || {
            if props.visible.get() {
                // Showing a pane must not wait for the next tick to see the
                // current window. This is the one capture outside the frame.
                resumed.surface.request_capture();
                resumed.update_surface(Instant::now());
            }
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
        let (down, movement, up, right, wheel) = (
            self.clone(),
            self.clone(),
            self.clone(),
            self.clone(),
            self.clone(),
        );
        let dropped = self.clone();
        let selection_claim = self.clone();
        let (selection_move, selection_end, selection_cancel) =
            (self.clone(), self.clone(), self.clone());
        let viewport = self.viewport;
        let cw = self.cell_width;
        let snap = self.surface.snap();
        let cursor_display = self.clone();
        let cursor = computed(move || {
            if cursor_display.composing.get() {
                return None;
            }
            let snap = cursor_display.surface.snap().get();
            let c = snap.frame.cursor;
            if !c.visible {
                return None;
            }
            let (col, row) = window::cursor_viewport_cell(&snap)?;
            Some((col, row, c.style, c.blinking, snap.frame.cursor_color))
        });
        let cursor_ref = self.cursor_ref;
        let focus = self.focused;
        let blink = self.blink;
        let hover = self.hover;
        let hover_leave = self.clone();
        let first_layout = Cell::new(true);
        view().overflow_hidden()
            .on_file_drop(move |event: &FileDropEvent| {
                if !props.visible.get_untracked() || props.input_blocked.get_untracked()
                    || dropped.composing.get_untracked()
                    || dropped.session.info().state != "running" {
                    return;
                }
                let Some(uris) = super::file_drop::drop_uris(&event.uris) else { return; };
                cx.emit(super::SessionTerminalEvent::FocusRequest(true));
                input.focus();
                dropped.surface.request_follow();
                if dropped.session.drag_drop(&uris) {
                    return;
                }
                let Some(text) = super::file_drop::paste_paths(&event.uris) else { return; };
                dropped.session.paste_text(&text);
            })
            .font_family(move || family(props))
            .text_size(move || Length::from(props.font_size.get()))
            .text_color(move || default_color(props.default_foreground, theme().foreground))
            .on_press(move |_: &PressEvent| { cx.emit(super::SessionTerminalEvent::FocusRequest(true)); input.focus(); })
            .child(view().flex_1().min_h(px(0.0)).overflow_hidden()
                .on_layout(move |b: &Bounds<Points>| {
                    viewport.set(b.size);
                    if first_layout.replace(false) && props.active.get_untracked() { input.focus(); }
                })
                .child(view().test_id(&format!("terminal-grid-{}", self.session.info().id))
                    .absolute().top_0().left_0().overflow_hidden()
                    .w(move || px(snap.get().frame.cols as f32 * cw.get().0))
                    .h(move || px(snap.get().frame.rows as f32 * props.line_height.get().0))
                    .on_press_down(move |e: &PressEvent| {
                        cx.emit(super::SessionTerminalEvent::FocusRequest(true));
                        input.focus();
                        down.press(e, cx);
                    })
                    .claim_touches(TouchClaim::on_move().ask(move |request: &ClaimRequest| {
                        if selection_claim.local.drag.get().is_some() { request.claim(); }
                    })).keep_touches(true)
                    .on_responder_move(move |e: &ResponderEvent| selection_move.selection_motion(e.location))
                    .on_responder_release(move |e: &ResponderEvent| selection_end.selection_release(e))
                    .on_responder_terminate(move |_: &ResponderEvent| selection_cancel.cancel_drag())
                    .on_mouse_move(move |e: &MouseEvent| movement.motion(e))
                    .on_mouse_leave(move |_: &MouseEvent| hover_leave.surface.queue_hover(None))
                    .on_mouse_up(move |e: &MouseEvent| up.release(e))
                    .on_context_menu(move |e: &ContextMenuEvent| {
                        if right.context_menu(e, cx) {
                            return;
                        }
                        use termlevel_protocol::input::raw::*;
                        let event = right.mouse_event(
                            GHOSTTY_MOUSE_ACTION_PRESS,
                            Some(GHOSTTY_MOUSE_BUTTON_RIGHT),
                            e.modifiers,
                            e.position,
                            true,
                        );
                        let _ = right.report_mouse(e.modifiers.shift, &[(event, 1)]);
                    })
                    .on_wheel(move |e: &WheelEvent| wheel.wheel(e))
                    .child(self.native_paint())
                    .child(canvas(move || paint::semantics(&snap.get(), cw.get().0, props.line_height.get().0))
                        .absolute().inset_0().pointer_events(PointerEvents::None))
                    .child(when(move || cursor.get().is_some(), move || {
                        view().element_ref(&cursor_ref).absolute()
                            .left(move || px(cursor.get().map_or(0.0, |c| c.0 as f32 * cw.get().0)))
                            .top(move || px(cursor.get().map_or(0.0, |c| c.1 as f32 * props.line_height.get().0
                                + if c.2 == termlevel_protocol::input::raw::GHOSTTY_CURSOR_STYLE_UNDERLINE {
                                    (props.line_height.get().0 - 2.0).max(0.0) } else { 0.0 })))
                            .w(move || px(if cursor.get().is_some_and(|c| c.2 == termlevel_protocol::input::raw::GHOSTTY_CURSOR_STYLE_BAR) { 2.0 } else { cw.get().0 }))
                            .h(move || px(if cursor.get().is_some_and(|c| c.2 == termlevel_protocol::input::raw::GHOSTTY_CURSOR_STYLE_UNDERLINE) { 2.0 } else { props.line_height.get().0 }))
                            .bg(move || cursor.get().and_then(|c| c.4)
                                .map(|c| AdaptiveColor::from(paint::resolve_color(TerminalColor::Rgb(c.r, c.g, c.b))))
                                .unwrap_or_else(|| default_color(props.default_foreground, theme().foreground)))
                            .opacity(move || if cursor.get().is_some_and(|c| c.3) && focus.get() && !blink.get() { 0.0_f32 } else { 0.5_f32 })
                            .pointer_events(PointerEvents::None).app_class(props.cursor_class)
                    }))
                    .child(dynamic(move || {
                        hover.get().map(|resolved| {
                            link_overlay(
                                &resolved,
                                cw.get().0,
                                props.line_height.get().0,
                                default_color(props.default_foreground, theme().foreground),
                            )
                        })
                    }))
                    .child(self.sink(cx))))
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

#[cfg(test)]
mod tests {
    use super::{file_link, release_action, whole_rows};
    use crate::session_view::link;

    #[test]
    fn large_wheel_deltas_are_not_truncated() {
        assert_eq!(whole_rows(65.0), 65);
        assert_eq!(whole_rows(-33.0), 33);
        assert_eq!(whole_rows(0.99), 0);
        assert_eq!(whole_rows(-1.99), 1);
    }

    #[test]
    fn release_uses_the_final_cell_not_a_queued_intermediate_one() {
        assert_eq!(release_action(Some((3, 4)), (3, 4)), Some(false));
        assert_eq!(release_action(Some((3, 4)), (9, 4)), Some(true));
        assert_eq!(release_action(None, (3, 4)), None);
    }

    #[test]
    fn file_links_carry_position_and_directory() {
        let root = std::env::temp_dir().join(format!("termlevel-file-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let file = root.join("main.rs");
        std::fs::write(&file, "x").unwrap();
        let target = link::Target::File {
            path: file,
            line: Some(12),
            column: Some(3),
            is_dir: false,
        };
        let link = file_link(&target, "open", "local").unwrap();
        assert_eq!(link.line, Some(12));
        assert_eq!(link.column, Some(3));
        assert_eq!(link.host_id, "local");
        assert!(!link.directory);
        let directory = link::Target::File {
            path: root.clone(),
            line: None,
            column: None,
            is_dir: true,
        };
        let remote_dir = file_link(&directory, "files", "prod-ssh").unwrap();
        assert!(remote_dir.directory);
        assert_eq!(remote_dir.host_id, "prod-ssh");
        assert!(
            file_link(
                &link::Target::Url("https://example.com".into()),
                "open",
                "local"
            )
            .is_none()
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
