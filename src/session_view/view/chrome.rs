use super::*;

fn scrollbar_for(snap: &crate::terminal::WindowSnap, lh: f32) -> Scrollbar {
    Scrollbar::new(
        snap.count,
        snap.frame.rows as usize,
        snap.origin,
        snap.frame.rows as f32 * lh,
    )
}

impl Display {
    pub(super) fn flash_scrollbar(&self) {
        self.local.scrollbar_activity.set(Some(Instant::now()));
        if self.scrollbar_opacity.get_untracked() != 1.0 {
            self.scrollbar_opacity.set(1.0);
        }
        self.surface.wake();
    }
    pub(super) fn scrollbar_geometry(&self) -> Scrollbar {
        let snap = self.surface.snap().get_untracked();
        scrollbar_for(&snap, self.props.line_height.get_untracked().0)
    }
    fn scrollbar_move(&self, y: f32) {
        if self.props.input_blocked.get_untracked() {
            self.local.scrollbar_grab.set(None);
            return;
        }
        if let Some(grab) = self.local.scrollbar_grab.get() {
            self.flash_scrollbar();
            self.surface
                .reveal(self.scrollbar_geometry().origin(y, grab));
        }
    }
    pub(super) fn scrollbar(
        &self,
        cx: Scope<super::SessionTerminalEvent>,
    ) -> impl IntoElement + use<> {
        let snap = self.surface.snap();
        let props = self.props;
        let (down, movement, up, cancel) = (self.clone(), self.clone(), self.clone(), self.clone());
        let input = self.input;
        let session_id = self.session.info().id;
        let opacity = self.scrollbar_opacity;
        let geometry = computed(move || scrollbar_for(&snap.get(), props.line_height.get().0));
        when(
            move || {
                let snap = snap.get();
                !snap.alternate && snap.count > snap.frame.rows as usize
            },
            move || {
                let (down, movement, up, cancel, wheel, click_up, enter, leave) = (
                    down.clone(),
                    movement.clone(),
                    up.clone(),
                    cancel.clone(),
                    movement.clone(),
                    up.clone(),
                    down.clone(),
                    down.clone(),
                );
                view()
                    .test_id(&format!("terminal-scrollbar-{session_id}"))
                    .label("Terminal history scrollbar")
                    .absolute()
                    .right(move || Length::from(props.scrollbar_inset.get()))
                    .top_0()
                    .w(move || Length::from(props.scrollbar_width.get()))
                    .h(move || px(snap.get().frame.rows as f32 * props.line_height.get().0))
                    .on_mouse_enter(move |_: &MouseEvent| {
                        enter.local.scrollbar_hover.set(true);
                        enter.flash_scrollbar();
                    })
                    .on_mouse_leave(move |_: &MouseEvent| {
                        leave.local.scrollbar_hover.set(false);
                        leave.flash_scrollbar();
                    })
                    .claim_touches(TouchClaim::on_move())
                    .keep_touches(true)
                    .on_press_down(move |e: &PressEvent| {
                        if props.input_blocked.get_untracked() {
                            return;
                        }
                        cx.emit(super::SessionTerminalEvent::FocusRequest(true));
                        input.focus();
                        down.flash_scrollbar();
                        down.cancel_drag();
                        down.local
                            .scrollbar_grab
                            .set(Some(down.scrollbar_geometry().grab(e.position.y.0)));
                        down.scrollbar_move(e.position.y.0);
                    })
                    .on_mouse_up(move |e: &MouseEvent| {
                        click_up.scrollbar_move(e.position.y.0);
                        click_up.local.scrollbar_grab.set(None);
                    })
                    .on_responder_move(move |e: &ResponderEvent| {
                        movement.scrollbar_move(e.location.y.0)
                    })
                    .on_responder_release(move |e: &ResponderEvent| {
                        up.scrollbar_move(e.location.y.0);
                        up.local.scrollbar_grab.set(None);
                    })
                    .on_responder_terminate(move |_: &ResponderEvent| {
                        cancel.local.scrollbar_grab.set(None)
                    })
                    .on_wheel(move |e: &WheelEvent| {
                        wheel.flash_scrollbar();
                        let rows = Display::wheel_rows(e, props.line_height.get_untracked().0);
                        let held = wheel.session.render_held();
                        wheel.surface.wheel_history(rows, held);
                    })
                    .child(
                        view()
                            .test_id(&format!("terminal-scrollbar-thumb-{session_id}"))
                            .absolute()
                            .left(px(2.0))
                            .right(px(2.0))
                            .top(move || px(geometry.get().top))
                            .h(move || px(geometry.get().thumb))
                            .rounded(px(3.0))
                            .bg(move || theme().muted_foreground)
                            .opacity(move || opacity.get() * 0.7)
                            .pointer_events(PointerEvents::None),
                    )
            },
        )
    }
}

fn link_preview(resolved: &link::Resolved) -> AnyElement {
    let (title, action) = match &resolved.target {
        link::Target::Url(url) => {
            let host = url::Url::parse(url)
                .ok()
                .and_then(|url| url.host_str().map(str::to_owned))
                .filter(|host| !host.is_empty())
                .unwrap_or_else(|| "Link".into());
            (host, "Open in browser")
        }
        link::Target::File { path, .. } => {
            let name = path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| path.display().to_string());
            (name, "Open in editor")
        }
    };
    let title: String = title.chars().take(64).collect();
    let detail: String = resolved.hint.chars().take(120).collect();
    view()
        .flex_col()
        .gap(px(2.0))
        .max_w(px(340.0))
        .child(text(title).text_size(px(12.0)))
        .child(
            text(detail)
                .text_size(px(11.0))
                .text_color(move || theme().muted_foreground),
        )
        .child(
            text(format!("\u{2318}-click to {action}"))
                .text_size(px(10.0))
                .text_color(move || theme().muted_foreground),
        )
        .into_element()
}

/// A hovered link's underline and its tooltip. The hint is anchored to the
/// pointer cell, not to the whole grid, so it appears beside the pointer;
/// both layers take no pointer so terminal input is unchanged.
pub(super) fn link_overlay(
    resolved: &link::Resolved,
    cw: f32,
    lh: f32,
    foreground: AdaptiveColor,
) -> AnyElement {
    let row = resolved.at.1 as f32;
    let col = resolved.at.0 as f32;
    let underline = view()
        .absolute()
        .left(px(resolved.start as f32 * cw))
        .top(px((row + 1.0) * lh - 1.0))
        .w(px(resolved.end.saturating_sub(resolved.start) as f32 * cw))
        .h(px(1.0))
        .bg(move || foreground)
        .pointer_events(PointerEvents::None);
    let hint = nsh_base::tooltip()
        .open(move || Some(true))
        .delay(0.0)
        .bg(move || theme().popover)
        .text_color(move || theme().popover_foreground)
        .border(px(1.0))
        .border_color(move || theme().border)
        .rounded(move || px(theme().number("radius-overlay").unwrap_or(theme().radius.0)))
        .px(px(8.0))
        .py(px(6.0))
        .child(link_preview(resolved));
    let trigger = view()
        .absolute()
        .left(px(col * cw))
        .top(px(row * lh))
        .w(px(cw))
        .h(px(lh))
        .pointer_events(PointerEvents::None)
        .tooltip(hint);
    view()
        .absolute()
        .inset_0()
        .pointer_events(PointerEvents::None)
        .child(underline)
        .child(trigger)
        .into_element()
}
