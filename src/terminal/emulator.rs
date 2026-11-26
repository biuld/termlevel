use super::*;

impl GhosttyEmulator {
    pub(crate) fn try_new(size: TerminalSize, scrollback: usize) -> Result<Self, String> {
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
            terminal.set_default_palette(std::array::from_fn(|n| indexed_color(n as u8)))?;
            terminal.set_scrollback(scrollback)?;
            terminal.set_clipboard(Arc::new(crate::clipboard::SystemClipboard))?;
            let colors = terminal.colors()?;
            let range = terminal.retained_range()?;
            let mouse_shape = terminal.mouse_shape().unwrap_or(MouseShape::Text);
            Ok(Self {
                state: RefCell::new(State {
                    terminal,
                    output: Default::default(),
                    renderer: RenderState::new()?,
                    image_renderer: RenderState::new()?,
                    frame: None,
                    colors,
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
    pub(crate) fn new(size: TerminalSize, scrollback: usize) -> Self {
        Self::try_new(size, scrollback).expect("create Ghostty preview emulator")
    }
    pub(crate) fn set_scrollback(&mut self, lines: usize) {
        let state = self.state.get_mut();
        if let Err(error) = state
            .terminal
            .set_scrollback(lines)
            .map_err(|e| e.to_string())
            .and_then(|_| state.update())
        {
            state.errors.push(error);
        }
    }
    pub(crate) fn set_colors(&mut self, foreground: Option<Rgb>, background: Option<Rgb>) -> bool {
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
    pub(crate) fn backend_events(&mut self) -> Vec<BackendEvent> {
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
    pub(super) fn feed_at(&mut self, bytes: &[u8], now: Instant) {
        let state = self.state.get_mut();
        if !bytes.is_empty() {
            state.last_output = now;
        }
        if let Err(error) = state
            .terminal
            .write(bytes)
            .map_err(|e| e.to_string())
            .and_then(|_| state.update())
        {
            state.errors.push(error);
        }
    }
    pub(crate) fn sync_deadline(&self) -> Option<Instant> {
        let state = self.state.borrow();
        state.terminal.render_hold().map(|hold| {
            // Recover promptly from a missing end marker once output stops,
            // while bounding even a producer that never stops writing.
            let idle = state.last_output.max(hold.since) + Duration::from_millis(150);
            idle.min(hold.since + Duration::from_secs(1))
        })
    }
    pub(crate) fn flush_sync(&mut self, now: Instant, force: bool) -> bool {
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
    pub(crate) fn render_held(&self) -> bool {
        self.state.borrow().terminal.render_hold().is_some()
    }

    /// During mode 2026, advance active viewports only to an owned boundary
    /// frame. History windows stay frozen; live partial state is never read.
    pub(crate) fn resize_cells(&mut self, size: TerminalSize, cw: u32, lh: u32) {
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

    pub(crate) fn columns(&self) -> u16 {
        self.state.borrow().size.cols
    }
    #[cfg(test)]
    pub(crate) fn screen_rows(&self) -> usize {
        self.state.borrow().size.rows as usize
    }
    pub(crate) fn input_cursor(&self) -> TerminalCursor {
        let state = self.state.borrow();
        let position = state
            .terminal
            .render_hold()
            .map(|h| h.frame.cursor.position)
            .unwrap_or_else(|| state.terminal.cursor_position().ok());
        let (col, row) = position.unwrap_or_default();
        let mut cursor = TerminalCursor::default();
        cursor.col = col;
        cursor.row = row;
        cursor
    }
    pub(crate) fn tick_images(&mut self, now: u64) -> bool {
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
    pub(crate) fn mouse_enabled(&self) -> bool {
        let s = self.state.borrow();
        [9, 1000, 1002, 1003]
            .iter()
            .any(|n| s.terminal.dec_mode(*n).unwrap_or(false))
    }
    /// Debug summary: which mouse-reporting modes are active and which screen
    /// is showing. Costs one borrow of the emulator state.
    pub(crate) fn mode_snapshot(&self) -> (u8, bool) {
        let s = self.state.borrow();
        let mut modes = 0u8;
        for (number, bit) in [(9u16, 1u8), (1000, 2), (1002, 4), (1003, 8)] {
            if s.terminal.dec_mode(number).unwrap_or(false) {
                modes |= bit;
            }
        }
        (modes, s.terminal.alternate_screen().unwrap_or(false))
    }
    pub(crate) fn encode_mouse(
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
    pub(crate) fn select(
        &mut self,
        start: (u16, usize),
        end: (u16, usize),
        rectangle: bool,
        word: bool,
    ) {
        let s = self.state.get_mut();
        let start = (start.0, start.1 + s.range.start);
        let end = (end.0, end.1 + s.range.start);
        let result = if word {
            s.terminal.select_word(start.0, start.1)
        } else {
            s.terminal.select(start, end, rectangle)
        };
        if let Err(e) = result {
            s.errors.push(e.to_string())
        }
        s.frame = None;
    }
    pub(crate) fn extend_selection(&mut self, end: (u16, usize), rectangle: bool) {
        let s = self.state.get_mut();
        let _ = s
            .terminal
            .extend_selection((end.0, end.1 + s.range.start), rectangle);
        s.frame = None;
    }
    pub(crate) fn select_all(&mut self) {
        let s = self.state.get_mut();
        let _ = s.terminal.select_all();
        s.frame = None;
    }
    pub(crate) fn clear_selection(&mut self) {
        let s = self.state.get_mut();
        let _ = s.terminal.clear_selection();
        s.frame = None;
    }
    pub(crate) fn selection_text(&mut self) -> Option<String> {
        self.state
            .get_mut()
            .terminal
            .selection_text()
            .ok()
            .flatten()
    }
    pub(crate) fn encode_key(
        &mut self,
        event: &termlevel_ghostty_vt::KeyEvent<'_>,
    ) -> Result<Vec<u8>, String> {
        self.state
            .get_mut()
            .terminal
            .encode_key(event, true)
            .map_err(|e| e.to_string())
    }
    pub(crate) fn encode_text(&mut self, text: &str) -> Result<Vec<u8>, String> {
        let state = self.state.get_mut();
        let mut out = Vec::new();
        for ch in text.chars() {
            if ch.is_ascii_control() {
                out.push(ch as u8);
                continue;
            }
            let mut bytes = [0; 4];
            let mut event = termlevel_ghostty_vt::KeyEvent::press(
                raw::GHOSTTY_KEY_UNIDENTIFIED,
                ch.encode_utf8(&mut bytes),
            );
            event.unshifted_codepoint = Some(ch);
            out.extend(
                state
                    .terminal
                    .encode_key(&event, true)
                    .map_err(|e| e.to_string())?,
            );
        }
        Ok(out)
    }
    /// Route a paste through the terminal so mode 5522 can turn a clipboard
    /// paste into a Kitty paste event. Unsafe text falls back to the existing
    /// sanitizing encoder instead of being refused outright.
    pub(crate) fn paste(&mut self, text: &str, source: PasteSource) -> Result<Vec<u8>, String> {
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
    pub(crate) fn encode_focus(&self, focused: bool) -> Result<Vec<u8>, String> {
        self.state
            .borrow()
            .terminal
            .encode_focus(focused)
            .map_err(|e| e.to_string())
    }
}
