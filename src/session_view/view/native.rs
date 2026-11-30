use super::*;

impl Display {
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
