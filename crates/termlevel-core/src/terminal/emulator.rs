use super::*;

impl GhosttyEmulator {
    pub fn try_new(
        size: TerminalSize,
        scrollback: usize,
        clipboard: Arc<ClipboardRouter>,
    ) -> Result<Self, String> {
        let result = (|| -> termlevel_ghostty_vt::Result<Self> {
            let mut terminal = Terminal::new(size.cols.max(1), size.rows.max(1))?;
            let foreground = Rgb {
                r: 0xd7,
                g: 0xd9,
                b: 0xe1,
            };
            let background = Rgb {
                r: 0x19,
                g: 0x1a,
                b: 0x1e,
            };
            terminal.set_default_colors(foreground, background)?;
            terminal.set_default_palette(default_ghostty_palette())?;
            let range = terminal.set_scrollback_range(scrollback)?;
            terminal.set_clipboard(Arc::new(ClipboardAdapter(clipboard)))?;
            let colors = terminal.colors()?;
            let mouse_shape = terminal.mouse_shape().unwrap_or(MouseShape::Text);
            Ok(Self {
                state: RefCell::new(State {
                    terminal,
                    output: Default::default(),
                    renderer: RenderState::new()?,
                    image_renderer: RenderState::new()?,
                    frame: None,
                    held_frame: None,
                    image_store: ByteLruCache::new(
                        DEFAULT_IMAGE_CACHE_ENTRIES,
                        DEFAULT_IMAGE_CACHE_BYTES,
                    ),
                    colors,
                    colors_dirty: false,
                    range,
                    size,
                    foreground,
                    background,
                    next_image_frame: None,
                    last_output: Instant::now(),
                    mouse_shape,
                    errors: Vec::new(),
                }),
            })
        })();
        result.map_err(|e| format!("Starting Ghostty: {e}"))
    }

    pub fn set_scrollback(&mut self, lines: usize) {
        let state = self.state.get_mut();
        match state.terminal.set_scrollback_range(lines) {
            Ok(actual) => state.apply_range(actual),
            Err(error) => state.errors.push(error.to_string()),
        }
    }

    pub fn set_colors(&mut self, foreground: Option<Rgb>, background: Option<Rgb>) -> bool {
        let state = self.state.get_mut();
        let fg = foreground.unwrap_or(state.foreground);
        let bg = background.unwrap_or(state.background);
        if fg == state.foreground && bg == state.background {
            return false;
        }
        state.foreground = fg;
        state.background = bg;
        if let Err(error) = state
            .terminal
            .set_default_colors(fg, bg)
            .map_err(|e| e.to_string())
            .and_then(|_| state.update())
        {
            state.errors.push(error);
        }
        true
    }

    pub fn backend_events(&mut self) -> Vec<BackendEvent> {
        use termlevel_ghostty_vt::Event;
        let state = self.state.get_mut();
        let mut events: Vec<_> = state
            .terminal
            .take_events()
            .into_iter()
            .map(|event| match event {
                Event::TitleChanged(title) => BackendEvent::Title(title),
                Event::Reset => BackendEvent::Reset,
                Event::Bell => BackendEvent::Bell,
                Event::Notification { title, body } => BackendEvent::Notification { title, body },
                Event::Progress(report) => BackendEvent::Progress(report),
                Event::ProgramStatus(report) => BackendEvent::ProgramStatus(report),
                Event::SemanticPrompt(report) => BackendEvent::SemanticPrompt(report),
                Event::WorkingDirectoryChanged(pwd) => BackendEvent::WorkingDirectoryChanged(pwd),
                Event::WritePty(bytes) => BackendEvent::Reply(bytes),
            })
            .collect();
        if let Ok(shape) = state.terminal.mouse_shape()
            && shape != state.mouse_shape
        {
            state.mouse_shape = shape;
            events.push(BackendEvent::MouseShape(shape));
        }
        events.extend(state.errors.drain(..).map(BackendEvent::Error));
        events
    }

    pub fn feed(&mut self, bytes: &[u8]) {
        self.feed_at(bytes, Instant::now());
    }

    pub fn feed_at(&mut self, bytes: &[u8], now: Instant) {
        let state = self.state.get_mut();
        if !bytes.is_empty() {
            state.last_output = now;
        }
        match state.terminal.write_and_range(bytes) {
            Ok(actual) => state.apply_range(actual),
            Err(error) => state.errors.push(error.to_string()),
        }
    }

    pub fn sync_deadline(&self) -> Option<Instant> {
        let state = self.state.borrow();
        state.terminal.render_hold().map(|hold| {
            let idle = state.last_output.max(hold.since) + Duration::from_millis(150);
            idle.min(hold.since + Duration::from_secs(1))
        })
    }

    pub fn flush_sync(&mut self, now: Instant, force: bool) -> bool {
        let Some(deadline) = self.sync_deadline() else {
            return false;
        };
        if !force && now < deadline {
            return false;
        }
        let state = self.state.get_mut();
        if let Err(error) = state
            .terminal
            .release_render_hold()
            .map_err(|e| e.to_string())
            .and_then(|_| state.update())
        {
            state.errors.push(error);
        }
        true
    }

    pub fn render_held(&self) -> bool {
        self.state.borrow().terminal.render_hold().is_some()
    }

    pub fn resize_cells(&mut self, size: TerminalSize, cw: u32, lh: u32) {
        let s = self.state.get_mut();
        s.size = size;
        if let Err(error) = s
            .terminal
            .resize(size.cols.max(1), size.rows.max(1), cw, lh)
            .map_err(|e| e.to_string())
            .and_then(|_| s.update())
        {
            s.errors.push(error);
        }
    }

    pub fn columns(&self) -> u16 {
        self.state.borrow().size.cols
    }

    pub fn line_count(&self) -> usize {
        self.state.borrow().range.len()
    }

    pub fn full_text(&self) -> String {
        let count = self.line_count();
        let mut lines = Vec::with_capacity(count);
        for row in 0..count {
            let text: String = self
                .grid_runs(row)
                .into_iter()
                .map(|span| span.text)
                .collect();
            lines.push(text);
        }
        lines.join("\n")
    }

    pub fn fetch_image(&self, key: ImageKey) -> Option<ImageData> {
        let mut state = self.state.borrow_mut();
        let pixels = state.image_store.get(&key)?.clone();
        Some(ImageData {
            id: key.id,
            generation: key.generation,
            width: pixels.width,
            height: pixels.height,
            rgba: pixels.rgba.to_vec(),
        })
    }

    pub fn tick_images(&mut self, now: u64) -> bool {
        let s = self.state.get_mut();
        if s.next_image_frame.is_some_and(|due| now < due) {
            return false;
        }
        match s.terminal.tick_images(now) {
            Ok(Some(due)) => {
                s.next_image_frame = Some(due);
                s.frame = None;
                true
            }
            _ => {
                s.next_image_frame = None;
                false
            }
        }
    }

    pub fn graphics_generation(&self) -> u64 {
        self.state.borrow().terminal.graphics_generation()
    }

    pub fn has_graphics(&self) -> bool {
        self.state.borrow().terminal.has_graphics()
    }

    pub fn next_image_frame(&self) -> Option<u64> {
        self.state.borrow().next_image_frame
    }

    pub fn mouse_enabled(&self) -> bool {
        let s = self.state.borrow();
        [9, 1000, 1002, 1003]
            .iter()
            .any(|n| s.terminal.dec_mode(*n).unwrap_or(false))
    }

    pub fn mouse_shift_capture(&self) -> Option<bool> {
        self.state
            .borrow()
            .terminal
            .mouse_shift_capture()
            .ok()
            .flatten()
    }

    pub fn captures_shift_mouse(&self) -> bool {
        self.mouse_shift_capture() == Some(true)
    }

    pub fn mouse_reporting_for(&self, shift: bool) -> bool {
        self.mouse_enabled() && (!shift || self.captures_shift_mouse())
    }

    pub fn dec_mode(&self, number: u16) -> bool {
        self.state
            .borrow()
            .terminal
            .dec_mode(number)
            .unwrap_or(false)
    }

    pub fn mode_snapshot(&self) -> (u8, bool) {
        let s = self.state.borrow();
        let mut modes = 0u8;
        for (number, bit) in [(9u16, 1u8), (1000, 2), (1002, 4), (1003, 8)] {
            if s.terminal.dec_mode(number).unwrap_or(false) {
                modes |= bit;
            }
        }
        (modes, s.terminal.alternate_screen().unwrap_or(false))
    }

    pub fn encode_mouse(
        &mut self,
        event: termlevel_ghostty_vt::MouseEvent,
        cw: u32,
        lh: u32,
    ) -> Result<Vec<u8>, String> {
        self.state
            .get_mut()
            .terminal
            .encode_mouse(event, cw, lh)
            .map_err(|e| e.to_string())
    }

    pub fn select(&mut self, start: (u16, usize), end: (u16, usize), rectangle: bool, word: bool) {
        let s = self.state.get_mut();
        let start = (start.0, start.1 + s.range.start);
        let end = (end.0, end.1 + s.range.start);
        let _ = if word {
            s.terminal.select_word(start.0, start.1)
        } else {
            s.terminal.select(start, end, rectangle)
        };
        s.frame = None;
    }

    pub fn extend_selection(&mut self, end: (u16, usize), rectangle: bool) {
        let s = self.state.get_mut();
        let _ = s
            .terminal
            .extend_selection((end.0, end.1 + s.range.start), rectangle);
        s.frame = None;
    }

    pub fn select_all(&mut self) {
        let s = self.state.get_mut();
        let _ = s.terminal.select_all();
        s.frame = None;
    }

    pub fn clear_selection(&mut self) {
        let s = self.state.get_mut();
        let _ = s.terminal.clear_selection();
        s.frame = None;
    }

    pub fn selection_text(&mut self) -> Option<String> {
        self.state
            .get_mut()
            .terminal
            .selection_text()
            .ok()
            .flatten()
    }

    pub fn encode_key(
        &mut self,
        event: &termlevel_ghostty_vt::KeyEvent<'_>,
    ) -> Result<Vec<u8>, String> {
        self.state
            .get_mut()
            .terminal
            .encode_key(event, true)
            .map_err(|e| e.to_string())
    }

    pub fn encode_text(&mut self, text: &str) -> Result<Vec<u8>, String> {
        self.state
            .get_mut()
            .terminal
            .encode_text(text, true)
            .map_err(|e| e.to_string())
    }

    pub fn paste(&mut self, text: &str, source: PasteSource) -> Result<Vec<u8>, String> {
        let state = self.state.get_mut();
        match state.terminal.paste(text, source, false) {
            Ok(outcome) => Ok(outcome.bytes),
            Err(error) if error.0 == raw::GHOSTTY_REJECTED => state
                .terminal
                .encode_paste(text)
                .map_err(|error| error.to_string()),
            Err(error) => Err(error.to_string()),
        }
    }

    pub fn encode_focus(&self, focused: bool) -> Result<Vec<u8>, String> {
        self.state
            .borrow()
            .terminal
            .encode_focus(focused)
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bridge::ClipboardRouter;

    #[test]
    fn word_and_out_of_bounds_selection_never_emit_backend_errors() {
        let mut emu = GhosttyEmulator::try_new(
            TerminalSize::new(20, 4),
            10,
            Arc::new(ClipboardRouter::default()),
        )
        .expect("create emulator");
        emu.feed(b"hello world");
        // Double-clicking an empty row triggers GHOSTTY_NO_VALUE (-4) in libghostty-vt.
        emu.select((0, 2), (0, 2), false, true);
        // Stale out-of-bounds click (e.g. during resize) must also not fail the session.
        emu.select((99, 99), (99, 99), false, false);
        assert!(
            !emu.backend_events()
                .iter()
                .any(|event| matches!(event, BackendEvent::Error(_))),
            "interactive selection must not fail the terminal session"
        );
    }
}
