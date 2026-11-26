use super::*;

impl Display {
    pub(super) fn send(&self, text: &str) {
        if !text.is_empty() {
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
        let committed = self.state.borrow_mut().changed(text);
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
            if !display.state.borrow().composing {
                display.value.set(String::new());
            }
        });
    }

    pub(super) fn composition(&self, event: &Composition) {
        if event.composing && !self.composing.get_untracked() {
            self.surface.request_follow();
        }
        let committed = self
            .state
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
    ) -> termlevel_ghostty_vt::MouseEvent {
        let (cw, lh) = self.metrics();
        termlevel_ghostty_vt::MouseEvent {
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
        events: &[(termlevel_ghostty_vt::MouseEvent, usize)],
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
        use termlevel_ghostty_vt::raw::*;
        self.cancel_drag();
        self.drag_mods.set(e.modifiers);
        if e.modifiers.cmd {
            if self.session.emulator.lock().unwrap().render_held() {
                return;
            }
            let (cw, lh) = self.metrics();
            let at = self
                .surface
                .local_hit(e.position.x.0, e.position.y.0, cw, lh);
            let snap = self.surface.snap().get_untracked();
            let cwd = self.session.working_directory();
            let rules = self.rules.get_untracked();
            if let Some(resolved) = link::resolve(&snap, at.0, at.1, &cwd, &rules) {
                self.activate(resolved.target, "open", cx);
            }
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
        let mut emu = self.session.emulator.lock().unwrap();
        if emu.render_held() {
            return;
        }
        emu.clear_selection();
        if e.clicks >= 3 {
            let last = emu.columns() - 1;
            emu.select((0, at.1), (last, at.1), false, false);
            self.drag.set(None)
        } else if e.clicks == 2 {
            emu.select(at, at, false, true);
            self.drag.set(None)
        } else {
            emu.select(at, at, e.modifiers.alt, false);
            self.drag.set(Some(at))
        }
        drop(emu);
        self.surface.request_capture();
    }
    pub(super) fn motion(&self, e: &MouseEvent) {
        use termlevel_ghostty_vt::raw::*;
        self.drag_mods.set(e.modifiers);
        let (cw, lh) = self.metrics();
        let at = self
            .surface
            .local_hit(e.position.x.0, e.position.y.0, cw, lh);
        // A host gesture keeps ownership even if Shift is released mid-drag.
        if self.drag.get().is_none() {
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
                    self.cmd_hover.set(true);
                    self.surface.queue_hover(Some(at));
                } else {
                    self.cmd_hover.set(false);
                    self.surface.queue_hover(None);
                }
                return;
            }
        }
        self.cmd_hover.set(false);
        self.surface.queue_hover(Some(at));
    }
    pub(super) fn cancel_drag(&self) {
        self.drag.set(None);
        self.scrollbar_grab.set(None);
        self.surface.queue_drag(None);
    }
    pub(super) fn selection_motion(&self, position: Point<Points>) {
        if self.drag.get().is_none() || self.props.input_blocked.get_untracked() {
            return;
        }
        let (cw, lh) = self.metrics();
        self.surface.selection_pointer(
            position.x.0,
            position.y.0,
            cw,
            lh,
            self.drag_mods.get().alt,
        );
    }
    pub(super) fn selection_release(&self, event: &ResponderEvent) {
        if self.drag.get().is_some() {
            self.release(&MouseEvent::released(
                event.location,
                event.page,
                self.drag_mods.get(),
                MouseButton::Left,
            ));
        }
    }
    pub(super) fn release(&self, e: &MouseEvent) {
        use termlevel_ghostty_vt::raw::*;
        if self.menu_gesture.get() {
            self.menu_gesture.set(false);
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
        if self.drag.get().is_none() {
            let _ = self.report_mouse(e.modifiers.shift, &[(event, 1)]);
        }
        let at = self.grid_point(e.position);
        let started = self.drag.get();
        // Release is a barrier: the pointer's final cell is authoritative, and
        // a queued intermediate endpoint must not resurrect the selection after
        // a click clears it.
        self.surface.queue_drag(None);
        let action = release_action(started, at);
        let mut emu = self.session.emulator.lock().unwrap();
        if emu.render_held() {
            self.drag.set(None);
            return;
        }
        match action {
            Some(false) => emu.clear_selection(),
            Some(true) => emu.extend_selection(at, e.modifiers.alt),
            None => {}
        }
        if action.is_some() {
            drop(emu);
            self.surface.request_capture();
        }
        self.drag.set(None);
    }
    pub(super) fn copy(&self) {
        if self.session.emulator.lock().unwrap().render_held() {
            return;
        }
        let text = self.session.emulator.lock().unwrap().selection_text();
        if let Some(text) = text {
            set_clipboard(text);
        }
    }

    /// Open a resolved target through the right destination: URLs directly,
    /// files through the workspace decision carried by `action`.
    pub(super) fn activate(
        &self,
        target: link::Target,
        action: &str,
        cx: Scope<super::SessionTerminalEvent>,
    ) {
        match target {
            link::Target::Url(url) => {
                spawn(async move {
                    let _ = link::open_url(url).await;
                });
            }
            target @ link::Target::File { .. } => {
                if let Some(link) = file_link(&target, action) {
                    cx.emit(super::SessionTerminalEvent::FileLink(link));
                }
            }
        }
    }

    /// The link at the terminal cursor, for keyboard activation with no hover.
    fn link_at_cursor(&self) -> Option<link::Target> {
        let snap = self.surface.snap().get_untracked();
        let cursor = snap.frame.cursor;
        if !cursor.visible {
            return None;
        }
        let (col, row) = cursor.position?;
        let cwd = self.session.working_directory();
        let rules = self.rules.get_untracked();
        link::resolve(&snap, col, row as usize, &cwd, &rules).map(|resolved| resolved.target)
    }

    /// A link menu replaces the right press; return false when the press should
    /// still go to the program.
    pub(super) fn context_menu(
        &self,
        e: &ContextMenuEvent,
        cx: Scope<super::SessionTerminalEvent>,
    ) -> bool {
        let reporting = !e.modifiers.shift && self.session.emulator.lock().unwrap().mouse_enabled();
        if reporting && !e.modifiers.cmd {
            return false;
        }
        let (cw, lh) = self.metrics();
        let at = self
            .surface
            .local_hit(e.position.x.0, e.position.y.0, cw, lh);
        let snap = self.surface.snap().get_untracked();
        let cwd = self.session.working_directory();
        let rules = self.rules.get_untracked();
        let Some(resolved) = link::resolve(&snap, at.0, at.1, &cwd, &rules) else {
            return false;
        };
        let target = resolved.target;
        let mut items = Vec::new();
        match &target {
            link::Target::Url(_) => {
                let open = target.clone();
                items.push(MenuItem::new("Open Link").on_select(move || {
                    if let link::Target::Url(url) = open.clone() {
                        spawn(async move {
                            let _ = link::open_url(url).await;
                        });
                    }
                }));
                let text = link::target_text(&target);
                items.push(MenuItem::new("Copy Link Address").on_select(move || {
                    set_clipboard(text.clone());
                }));
            }
            link::Target::File { path, .. } => {
                let open = target.clone();
                items.push(MenuItem::new("Open Link").on_select(move || {
                    if let Some(link) = file_link(&open, "open") {
                        cx.emit(super::SessionTerminalEvent::FileLink(link));
                    }
                }));
                if path.is_file() {
                    let zed = target.clone();
                    items.push(MenuItem::new("Open in Zed").on_select(move || {
                        if let Some(link) = file_link(&zed, "zed") {
                            cx.emit(super::SessionTerminalEvent::FileLink(link));
                        }
                    }));
                    let files = target.clone();
                    items.push(MenuItem::new("Open in Termlevel Files").on_select(move || {
                        if let Some(link) = file_link(&files, "files") {
                            cx.emit(super::SessionTerminalEvent::FileLink(link));
                        }
                    }));
                    items.push(MenuItem::separator());
                }
                let text = link::target_text(&target);
                items.push(MenuItem::new("Copy Link Address").on_select(move || {
                    set_clipboard(text.clone());
                }));
                let reveal = path.clone();
                items.push(MenuItem::new("Reveal in Finder").on_select(move || {
                    let path = reveal.clone();
                    spawn(async move {
                        let _ = nsh_core::element::reveal_path(path).await;
                    });
                }));
            }
        }
        self.menu_gesture.set(true);
        drop(popup_menu_at(items, e.page_position));
        true
    }
    pub(super) fn bind_keys(&self, cx: Scope<super::SessionTerminalEvent>) {
        let display = self.clone();
        effect(move || {
            if !display.focused.get() || !display.props.active.get() || display.composing.get() {
                return;
            }
            let copy = display.clone();
            on_key_with(
                "mod+c",
                KeyOptions {
                    when: nsh_core::keymap::When::Always,
                    ..Default::default()
                },
                move |_| copy.copy(),
            );
            let all = display.clone();
            on_key_with(
                "mod+a",
                KeyOptions {
                    when: nsh_core::keymap::When::Always,
                    ..Default::default()
                },
                move |_| {
                    let mut emu = all.session.emulator.lock().unwrap();
                    if emu.render_held() {
                        return;
                    }
                    emu.select_all();
                    drop(emu);
                    all.surface.request_capture();
                },
            );
            let open = display.clone();
            on_key_with(
                "mod+shift+o",
                KeyOptions {
                    when: nsh_core::keymap::When::Always,
                    ..Default::default()
                },
                move |_| {
                    if !open.props.active.get_untracked() || open.state.borrow().composing {
                        return;
                    }
                    if let Some(target) = open
                        .hover
                        .get_untracked()
                        .map(|resolved| resolved.target)
                        .or_else(|| open.link_at_cursor())
                    {
                        open.activate(target, "open", cx);
                    }
                },
            );
            let synthetic = display.synthetic_keys.get();
            for (key, spec) in keys::bindings(apple_keys()) {
                let display = display.clone();
                on_key_with(
                    &key,
                    KeyOptions {
                        when: nsh_core::keymap::When::Always,
                        repeat: true,
                        pass_through: !synthetic,
                        for_focus: false,
                    },
                    move |_| {
                        if !synthetic_keys() {
                            return;
                        }
                        // Also gate at dispatch, before the reactive key scope has
                        // caught up with a composition/focus event in this batch.
                        if !display.props.active.get_untracked() || display.state.borrow().composing
                        {
                            return;
                        }
                        display.surface.request_follow();
                        display.session.key_input(&spec.event());
                    },
                );
            }
        });
    }
}

pub(super) fn file_link(target: &link::Target, action: &str) -> Option<super::FileLink> {
    let link::Target::File { path, line, column } = target else {
        return None;
    };
    Some(super::FileLink {
        path: path.to_string_lossy().into_owned(),
        line: *line,
        column: *column,
        directory: path.is_dir(),
        action: action.to_owned(),
    })
}

fn modifiers(m: nsh_core::keymap::Modifiers) -> u16 {
    use termlevel_ghostty_vt::raw::*;
    (if m.shift { GHOSTTY_MODS_SHIFT } else { 0 }
        | if m.ctrl { GHOSTTY_MODS_CTRL } else { 0 }
        | if m.alt { GHOSTTY_MODS_ALT } else { 0 }
        | if m.cmd { GHOSTTY_MODS_SUPER } else { 0 }) as u16
}
fn button(b: MouseButton) -> u32 {
    use termlevel_ghostty_vt::raw::*;
    match b {
        MouseButton::Left => GHOSTTY_MOUSE_BUTTON_LEFT,
        MouseButton::Right => GHOSTTY_MOUSE_BUTTON_RIGHT,
        MouseButton::Middle => GHOSTTY_MOUSE_BUTTON_MIDDLE,
        MouseButton::Back => GHOSTTY_MOUSE_BUTTON_EIGHT,
        MouseButton::Forward => GHOSTTY_MOUSE_BUTTON_NINE,
    }
}

/// Resolve a host selection at the release cell.
pub(super) fn release_action(start: Option<(u16, usize)>, at: (u16, usize)) -> Option<bool> {
    match start {
        Some(start) if start == at => Some(false),
        Some(_) => Some(true),
        None => None,
    }
}
