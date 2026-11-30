use super::*;

impl Display {
    pub(super) fn handle_file_drop(
        &self,
        event: &FileDropEvent,
        cx: Scope<super::SessionTerminalEvent>,
    ) {
        if !self.props.visible.get_untracked()
            || self.props.input_blocked.get_untracked()
            || self.composing.get_untracked()
            || self.session.info().state != "running"
        {
            return;
        }
        let Some(uris) = super::super::file_drop::drop_uris(&event.uris) else {
            return;
        };
        if !self.session.capabilities().can_accept_local_file_drop {
            cx.emit(super::SessionTerminalEvent::FileDropBlocked);
            return;
        }
        cx.emit(super::SessionTerminalEvent::FocusRequest(true));
        self.input.focus();
        self.surface.request_follow();
        if self.session.drag_drop(&uris) {
            return;
        }
        let Some(text) = super::super::file_drop::paste_paths(&event.uris) else {
            return;
        };
        self.session.paste_text(&text);
    }

    pub(super) fn grid_view(
        &self,
        cx: Scope<super::SessionTerminalEvent>,
    ) -> impl IntoElement + use<> {
        let props = self.props;
        let input = self.input;
        let cw = self.cell_width;
        let snap = self.surface.snap();
        let (down, movement, up, right, wheel) = (
            self.clone(),
            self.clone(),
            self.clone(),
            self.clone(),
            self.clone(),
        );
        let selection_claim = self.clone();
        let (selection_move, selection_end, selection_cancel) =
            (self.clone(), self.clone(), self.clone());
        let cursor_display = self.clone();
        let cursor = computed(move || {
            if cursor_display.composing.get() {
                return None;
            }
            let snap = cursor_display.surface.snap().get();
            let preferred = cursor::CursorShape::parse(props.cursor_style.get().as_deref());
            cursor::resolve(&snap, cursor_display.focused.get(), preferred)
        });
        let cursor_ref = self.cursor_ref;
        let focus = self.focused;
        let blink = self.blink;
        let hover = self.hover;
        let hover_leave = self.clone();
        view()
            .test_id(&format!("terminal-grid-{}", self.session.info().id))
            .absolute()
            .top_0()
            .left_0()
            .overflow_hidden()
            .w(move || px(snap.get().frame.cols as f32 * cw.get().0))
            .h(move || px(snap.get().frame.rows as f32 * props.line_height.get().0))
            .on_press_down(move |e: &PressEvent| {
                cx.emit(super::SessionTerminalEvent::FocusRequest(true));
                input.focus();
                down.press(e, cx);
            })
            .claim_touches(TouchClaim::on_move().ask(move |request: &ClaimRequest| {
                if selection_claim.local.drag.get().is_some() {
                    request.claim();
                }
            }))
            .keep_touches(true)
            .on_responder_move(move |e: &ResponderEvent| {
                selection_move.selection_motion(e.location)
            })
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
            .child(
                canvas(move || {
                    paint::semantics(&snap.get(), cw.get().0, props.line_height.get().0)
                })
                .absolute()
                .inset_0()
                .pointer_events(PointerEvents::None),
            )
            .child(cursor::cursor_element(
                cursor, cursor_ref, cw, props, focus, blink,
            ))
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
            .child(self.sink(cx))
    }

    pub(super) fn wheel_rows(e: &WheelEvent, lh: f32) -> f32 {
        let (_, dy) = e.delta.xy();
        if e.delta.precise() {
            dy / lh.max(1.0)
        } else {
            dy
        }
    }

    pub(super) fn wheel(&self, e: &WheelEvent) {
        use termlevel_protocol::input::raw::*;
        self.note_activity();
        self.flash_scrollbar();
        let (dx, dy) = e.delta.xy();
        let (cw, lh) = self.metrics();
        let (dx, dy) = if e.delta.precise() {
            (dx / cw, dy / lh)
        } else {
            (dx, dy)
        };
        // Report-mode wheel keeps its fractional remainder separately from the
        // history accumulator. Integer displacement is never truncated: every
        // whole row becomes a report, split across messages only by size.
        let (oldx, oldy) = self.local.wheel_delta.get();
        let (x, y) = (oldx + dx, oldy + dy);
        let mut events = Vec::new();
        for (amount, positive, negative) in [
            (y, GHOSTTY_MOUSE_BUTTON_FIVE, GHOSTTY_MOUSE_BUTTON_FOUR),
            (x, GHOSTTY_MOUSE_BUTTON_SEVEN, GHOSTTY_MOUSE_BUTTON_SIX),
        ] {
            let count = whole_rows(amount);
            if count > 0 {
                let button = Some(if amount > 0.0 { positive } else { negative });
                events.push((
                    self.mouse_event(
                        GHOSTTY_MOUSE_ACTION_PRESS,
                        button,
                        e.modifiers,
                        e.position,
                        false,
                    ),
                    count,
                ));
            }
        }
        let report = self.report_mouse(e.modifiers.shift, &events);
        self.surface
            .note_wheel(matches!(report, MouseReport::Encoded));
        match report {
            MouseReport::Encoded => self.local.wheel_delta.set((x - x.trunc(), y - y.trunc())),
            MouseReport::NotReporting { held } => {
                self.local.wheel_delta.set((0.0, 0.0));
                self.surface.wheel_history(dy, held);
            }
        }
    }

    pub(super) fn native_paint(&self) -> impl IntoElement + use<> {
        let display = self.clone();
        let snap = self.surface.snap();
        platform::surface(
            move || {
                display.search.rev.get();
                let output = display.surface.output_hits.get();
                let (hits, current) = if output.is_empty() {
                    (
                        display.search.hits.borrow().clone(),
                        display.search.index.get(),
                    )
                } else {
                    (output, 0)
                };
                paint::Scene {
                    snap: display.surface.snap().get(),
                    config: display.paint_config.get(),
                    hits,
                    current,
                }
            },
            move || SharedString::from(snap.get().text.clone()),
        )
    }

    pub(super) fn sink(&self, cx: Scope<super::SessionTerminalEvent>) -> impl IntoElement + use<> {
        let display = self.clone();
        let anchor = computed(move || {
            let snap = display.surface.snap().get();
            let (col, row) = snap.frame.cursor.position.unwrap_or_default();
            let lh = display.props.line_height.get().0;
            let x = col as f32 * display.cell_width.get().0;
            let logical =
                window::pinned_origin(snap.count, snap.frame.rows as usize) + row as usize;
            let y = (logical as f32 - snap.origin as f32) * lh;
            (
                x,
                y.clamp(0.0, (snap.frame.rows.saturating_sub(1)) as f32 * lh),
            )
        });
        let props = self.props;
        let composing = self.composing;
        let composition_text = self.composition_text;
        let value = self.value;
        let snap = self.surface.snap();
        let cw = self.cell_width;
        let paint_config = self.paint_config;
        let (change, composition, paste) = (self.clone(), self.clone(), self.clone());
        let focused = self.focused;
        let focus_session = self.session.clone();
        let blur_session = self.session.clone();
        let (focus_surface, blur_surface) = (self.surface.clone(), self.surface.clone());
        input()
            .font_family(move || family(props))
            .text_size(move || Length::from(props.font_size.get()))
            .element_ref(&self.input)
            .test_id(&format!("terminal-input-{}", self.session.info().id))
            .absolute()
            .left(move || px(anchor.get().0))
            .top(move || px(anchor.get().1))
            .w(move || {
                let cw = cw.get().0;
                let text = value.get();
                let marked = composition_text.get();
                if text.is_empty() && marked.is_empty() {
                    return px(cw.max(1.0));
                }
                let snap = snap.get();
                let col = snap.frame.cursor.position.map(|(col, _)| col).unwrap_or(0);
                let size = props.font_size.get().0;
                let font = family(props);
                let measured = crate::runtime::terminal_text_width(&font, size, &text)
                    .max(crate::runtime::terminal_text_width(&font, size, &marked));
                px(
                    super::super::input::field_columns(measured, cw, col, snap.frame.cols) as f32
                        * cw.max(1.0),
                )
            })
            .h(move || Length::from(props.line_height.get()))
            .p_0()
            .border(px(0.0))
            .pointer_events(PointerEvents::None)
            .bg(move || {
                if composing.get() {
                    AdaptiveColor::from(paint::composition_background(
                        &snap.get(),
                        &paint_config.get(),
                    ))
                } else {
                    AdaptiveColor::TRANSPARENT
                }
            })
            .text_color(move || {
                if composing.get() {
                    default_color(props.default_foreground, theme().foreground)
                } else {
                    AdaptiveColor::TRANSPARENT
                }
            })
            .caret(move || composing.get())
            .auto_correct(false)
            .auto_capitalize(AutoCapitalize::None)
            .paste_behavior(PasteBehavior::Report)
            .value(move || value.get())
            .label(move || props.accessibility_label.get().unwrap_or_default())
            .on_change(move |text: &str| change.changed(text))
            .on_composition_change(move |event: &Composition| composition.composition(event))
            .on_paste(move |event: &PasteEvent| {
                paste.surface.request_follow();
                paste.session.paste(&event.text);
            })
            .on_focus(move || {
                focused.set(true);
                focus_session.focus_input(true);
                focus_surface.wake();
                cx.emit(super::SessionTerminalEvent::FocusRequest(false));
            })
            .on_blur(move || {
                focused.set(false);
                blur_session.focus_input(false);
                blur_surface.wake();
            })
    }
}

/// Whole rows in one report-mode delta. There is deliberately no upper bound:
/// truncating a large flick loses displacement instead of deferring it.
pub(super) fn whole_rows(amount: f32) -> usize {
    amount.abs().trunc() as usize
}
