use super::*;

impl Display {
    pub(super) fn send(&self, text: &str) {
        if !text.is_empty() {
            self.note_activity();
            self.surface.request_follow();
            self.session.text_input(text);
        }
    }
    pub(super) fn grid_point(&self, p: Point<Points>) -> (u16, usize) {
        self.surface.hit(
            p.x.0,
            p.y.0,
            self.cell_width.get_untracked().0,
            self.props.line_height.get_untracked().0,
        )
    }
    pub(super) fn changed(&self, text: &str) {
        let committed = self.local.input_state.borrow_mut().changed(text);
        // Acknowledge the native value first. NSH diffs Rust host props;
        // assigning the already-empty signal would not clear a native edit.
        self.value.set(text.to_owned());
        if let Some(text) = committed {
            self.send(&text);
            self.clear_after_acknowledgement();
        }
    }

    fn clear_after_acknowledgement(&self) {
        let display = self.clone();
        after_answer(move || {
            if !display.local.input_state.borrow().composing {
                display.value.set(String::new());
            }
        });
    }

    pub(super) fn composition(&self, event: &Composition) {
        if event.composing && !self.composing.get_untracked() {
            self.surface.request_follow();
        }
        let committed = self
            .local
            .input_state
            .borrow_mut()
            .composition(event.composing, &event.text);
        self.composing.set(event.composing);
        self.composition_text.set(if event.composing {
            event.text.clone()
        } else {
            String::new()
        });
        if let Some(text) = committed {
            self.send(&text);
        }
        if !event.composing {
            self.clear_after_acknowledgement();
        }
    }

    pub(super) fn metrics(&self) -> (f32, f32) {
        (
            self.cell_width.get_untracked().0.max(1.0),
            self.props.line_height.get_untracked().0.max(1.0),
        )
    }
    pub(super) fn mouse_event(
        &self,
        action: u32,
        button: Option<u32>,
        mods: nsh_core::keymap::Modifiers,
        p: Point<Points>,
        pressed: bool,
    ) -> termlevel_protocol::input::MouseEvent {
        let (cw, lh) = self.metrics();
        termlevel_protocol::input::MouseEvent {
            action,
            button,
            modifiers: modifiers(mods),
            x: p.x.0.max(0.0) / cw * cw.round(),
            y: p.y.0.max(0.0) / lh * lh.round(),
            any_button_pressed: pressed,
        }
    }
    /// One lock decides whether this event is a program report and, if so,
    /// encodes it. The mode seen is the mode used, and every mouse entrance
    /// shares one ordered input path.
    pub(super) fn report_mouse(
        &self,
        shift: bool,
        events: &[(termlevel_protocol::input::MouseEvent, usize)],
    ) -> MouseReport {
        let (cw, lh) = self.metrics();
        self.session.mouse_reports(
            shift,
            events,
            cw.round().max(1.0) as u32,
            lh.round().max(1.0) as u32,
        )
    }
    pub(super) fn press(&self, e: &PressEvent, cx: Scope<super::SessionTerminalEvent>) {
        use termlevel_protocol::input::raw::*;
        self.note_activity();
        self.cancel_drag();
        self.local.drag_mods.set(e.modifiers);
        if e.modifiers.cmd {
            if self.session.render_held() {
                return;
            }
            self.activate_at(e.position, "open", cx);
            return;
        }
        let event = self.mouse_event(
            GHOSTTY_MOUSE_ACTION_PRESS,
            Some(GHOSTTY_MOUSE_BUTTON_LEFT),
            e.modifiers,
            e.position,
            true,
        );
        if let MouseReport::Encoded = self.report_mouse(e.modifiers.shift, &[(event, 1)]) {
            return;
        }
        let at = self.grid_point(e.position);
        // A new host selection owns the pointer; a queued endpoint from an
        // earlier gesture must not extend it on the next frame.
        self.surface.queue_drag(None);
        if self.session.render_held() {
            return;
        }
        if e.clicks >= 3 {
            let last = self
                .surface
                .snap()
                .get_untracked()
                .frame
                .cols
                .saturating_sub(1);
            self.session.select((0, at.1), (last, at.1), false, false);
            self.local.drag.set(None)
        } else if e.clicks == 2 {
            self.session.select(at, at, false, true);
            self.local.drag.set(None)
        } else {
            self.session.select(at, at, e.modifiers.alt, false);
            self.local.drag.set(Some(at))
        }
        self.surface.request_capture();
    }
    pub(super) fn motion(&self, e: &MouseEvent) {
        use termlevel_protocol::input::raw::*;
        self.local.drag_mods.set(e.modifiers);
        let (cw, lh) = self.metrics();
        let at = self
            .surface
            .local_hit(e.position.x.0, e.position.y.0, cw, lh);
        // A host gesture keeps ownership even if Shift is released mid-drag.
        if self.local.drag.get().is_none() {
            let event = self.mouse_event(
                GHOSTTY_MOUSE_ACTION_MOTION,
                e.pressed_button.map(button),
                e.modifiers,
                e.position,
                e.pressed_button.is_some(),
            );
            if let MouseReport::Encoded = self.report_mouse(e.modifiers.shift, &[(event, 1)]) {
                if e.modifiers.cmd {
                    // Command is the local link-inspection gesture while the
                    // program keeps receiving motion.
                    self.local.cmd_hover.set(true);
                    self.surface.queue_hover(Some(at));
                } else {
                    self.local.cmd_hover.set(false);
                    self.surface.queue_hover(None);
                }
                return;
            }
        }
        self.local.cmd_hover.set(false);
        self.surface.queue_hover(Some(at));
    }
    pub(super) fn cancel_drag(&self) {
        self.local.drag.set(None);
        self.local.scrollbar_grab.set(None);
        self.surface.queue_drag(None);
    }
    pub(super) fn selection_motion(&self, position: Point<Points>) {
        if self.local.drag.get().is_none() || self.props.input_blocked.get_untracked() {
            return;
        }
        let (cw, lh) = self.metrics();
        self.surface.selection_pointer(
            position.x.0,
            position.y.0,
            cw,
            lh,
            self.local.drag_mods.get().alt,
        );
    }
    pub(super) fn selection_release(&self, event: &ResponderEvent) {
        if self.local.drag.get().is_some() {
            self.release(&MouseEvent::released(
                event.location,
                event.page,
                self.local.drag_mods.get(),
                MouseButton::Left,
            ));
        }
    }
    pub(super) fn release(&self, e: &MouseEvent) {
        use termlevel_protocol::input::raw::*;
        if self.local.menu_gesture.get() {
            self.local.menu_gesture.set(false);
            if e.button == Some(MouseButton::Right) {
                return;
            }
        }
        let event = self.mouse_event(
            GHOSTTY_MOUSE_ACTION_RELEASE,
            e.button.map(button),
            e.modifiers,
            e.position,
            false,
        );
        if self.local.drag.get().is_none() {
            let _ = self.report_mouse(e.modifiers.shift, &[(event, 1)]);
        }
        let at = self.grid_point(e.position);
        let started = self.local.drag.get();
        // Release is a barrier: the pointer's final cell is authoritative, and
        // a queued intermediate endpoint must not resurrect the selection after
        // a click clears it.
        self.surface.queue_drag(None);
        let snap = self.surface.snap().get_untracked();
        let action = release_action_in_snap(&snap, started, at);
        if self.session.render_held() {
            self.local.drag.set(None);
            return;
        }
        match action {
            Some(false) => self.session.clear_selection(),
            Some(true) => self.session.extend_selection(at, e.modifiers.alt),
            None => {}
        }
        if action.is_some() {
            self.surface.request_capture();
        }
        self.local.drag.set(None);
    }
    pub(super) fn copy(&self) {
        if self.session.render_held() {
            return;
        }
        if let Some(text) = self.session.selection_text() {
            drop(set_clipboard_text(text));
        }
    }
    pub(super) fn bind_keys(&self, cx: Scope<super::SessionTerminalEvent>) {
        let display = self.clone();
        effect(move || {
            if !display.props.active.get() || display.composing.get() {
                return;
            }
            let when = if display.focused.get() {
                nsh_core::keymap::When::Always
            } else {
                nsh_core::keymap::When::NotEditing
            };
            let copy = display.clone();
            on_key_with(
                "mod+c",
                KeyOptions {
                    when,
                    ..Default::default()
                },
                move |_| copy.copy(),
            );
            let all = display.clone();
            on_key_with(
                "mod+a",
                KeyOptions {
                    when,
                    ..Default::default()
                },
                move |_| {
                    if all.session.render_held() {
                        return;
                    }
                    all.session.select_all();
                    all.surface.request_capture();
                },
            );
            let open = display.clone();
            on_key_with(
                "mod+shift+o",
                KeyOptions {
                    when,
                    ..Default::default()
                },
                move |_| {
                    if !open.props.active.get_untracked()
                        || open.binding.is_composing()
                        || open.local.input_state.borrow().composing
                    {
                        return;
                    }
                    open.activate_hovered_or_cursor(cx);
                },
            );
            if display.focused.get() && display.synthetic_keys.get() {
                for (key, spec) in keys::bindings(apple_keys()) {
                    let display = display.clone();
                    on_key_with(
                        &key,
                        KeyOptions {
                            when: nsh_core::keymap::When::Always,
                            repeat: true,
                            pass_through: false,
                            for_focus: false,
                            ..Default::default()
                        },
                        move |_| {
                            if !synthetic_keys() {
                                return;
                            }
                            // Also gate at dispatch, before the reactive key scope has
                            // caught up with a composition/focus event in this batch.
                            if !display.props.active.get_untracked()
                                || display.binding.is_composing()
                                || display.local.input_state.borrow().composing
                            {
                                return;
                            }
                            display.surface.request_follow();
                            display.session.key_input(&spec.event());
                        },
                    );
                }
            }
        });
    }
}

fn modifiers(m: nsh_core::keymap::Modifiers) -> u16 {
    use termlevel_protocol::input::raw::*;
    (if m.shift { GHOSTTY_MODS_SHIFT } else { 0 }
        | if m.ctrl { GHOSTTY_MODS_CTRL } else { 0 }
        | if m.alt { GHOSTTY_MODS_ALT } else { 0 }
        | if m.cmd { GHOSTTY_MODS_SUPER } else { 0 }) as u16
}
fn button(b: MouseButton) -> u32 {
    use termlevel_protocol::input::raw::*;
    match b {
        MouseButton::Left => GHOSTTY_MOUSE_BUTTON_LEFT,
        MouseButton::Right => GHOSTTY_MOUSE_BUTTON_RIGHT,
        MouseButton::Middle => GHOSTTY_MOUSE_BUTTON_MIDDLE,
        MouseButton::Back => GHOSTTY_MOUSE_BUTTON_EIGHT,
        MouseButton::Forward => GHOSTTY_MOUSE_BUTTON_NINE,
    }
}

/// Normalizes a column within a wide non-ASCII grapheme to its head column so a
/// slight click jitter between the left and right half of a Chinese character
/// still clears selection instead of starting a 1-character drag.
fn canonical_wide_cell(snap: &crate::terminal::WindowSnap, cell: (u16, usize)) -> (u16, usize) {
    let Some(view_row) = cell.1.checked_sub(snap.origin) else {
        return cell;
    };
    let Some(runs) = snap.rows.get(view_row) else {
        return cell;
    };
    let col = cell.0 as usize;
    if let Some(run) = runs
        .iter()
        .find(|run| run.col <= col && col < run.col + run.cells)
        && !run.run.text.is_ascii()
        && run.cells > 1
    {
        return (run.col as u16, cell.1);
    }
    cell
}

pub(super) fn release_action_in_snap(
    snap: &crate::terminal::WindowSnap,
    start: Option<(u16, usize)>,
    at: (u16, usize),
) -> Option<bool> {
    let start = start?;
    if start == at
        || (start.1 == at.1 && canonical_wide_cell(snap, start) == canonical_wide_cell(snap, at))
    {
        Some(false)
    } else {
        Some(true)
    }
}

/// Resolve a host selection at the release cell.
#[cfg(test)]
pub(super) fn release_action(start: Option<(u16, usize)>, at: (u16, usize)) -> Option<bool> {
    match start {
        Some(start) if start == at => Some(false),
        Some(_) => Some(true),
        None => None,
    }
}
