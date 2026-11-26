use super::*;

impl GhosttyEmulator {
    pub(crate) fn begin_window(
        &self,
        window: &mut crate::session_view::window::Window,
        user: bool,
        previous: Option<&Arc<WindowSnap>>,
    ) -> Result<WindowCapture, String> {
        let mut state = self.state.borrow_mut();
        let s = &mut *state;
        if let Some(held) = s.terminal.render_hold() {
            // The boundary snapshot precedes all writes in this transaction.
            // It can contain a completed transaction that no display tick saw
            // before the next hold began. Never wait for a tick to land between
            // transactions: publish this owned active viewport instead.
            if let Some(previous) = previous
                && (!window.pinned || Arc::ptr_eq(&held.frame, &previous.frame))
            {
                return Ok(WindowCapture::Cached(previous.clone()));
            }
            let frame = held.frame.clone();
            let alternate = held.alternate_screen;
            let count = s.range.len();
            let mut next_window = window.clone();
            next_window.follow(count, frame.rows as usize, frame.cols, alternate, None);
            if !next_window.pinned
                && let Some(previous) = previous
            {
                return Ok(WindowCapture::Cached(previous.clone()));
            }
            *window = next_window;
            let origin = count.saturating_sub(frame.rows as usize);
            let mut images = frame.images.clone();
            for image in &mut images {
                image.row += origin as i32;
            }
            images.sort_by_key(|image| image.z);
            return Ok(WindowCapture::Fresh(Box::new(WindowData {
                colors: Colors {
                    foreground: frame.foreground,
                    background: frame.background,
                    palette: frame.palette,
                },
                frame,
                origin,
                count,
                alternate,
                history: Vec::new(),
                images,
                foreground: s.foreground,
                background: s.background,
            })));
        }
        let frame = s.frame()?;
        let alternate = if let Some(held) = s.terminal.render_hold() {
            held.alternate_screen
        } else {
            s.terminal.alternate_screen().map_err(|e| e.to_string())?
        };
        let count = s.range.len();
        let anchor = if user {
            Some(window.origin)
        } else {
            s.terminal
                .scroll_anchor_row()
                .map_err(|e| e.to_string())?
                .map(|row| row.saturating_sub(s.range.start))
        };
        window.follow(count, frame.rows as usize, frame.cols, alternate, anchor);
        if !alternate && s.terminal.render_hold().is_none() && (user || window.pinned) {
            s.terminal
                .set_scroll_anchor(if window.pinned {
                    None
                } else {
                    Some(s.range.start + window.origin)
                })
                .map_err(|e| e.to_string())?;
        }
        if let Some(previous) = previous
            && Arc::ptr_eq(&frame, &previous.frame)
            && previous.origin == window.origin
            && previous.count == count
            && previous.alternate == alternate
        {
            return Ok(WindowCapture::Cached(previous.clone()));
        }
        let active = count.saturating_sub(frame.rows as usize);
        let mut history = Vec::new();
        for row in window.origin..(window.origin + frame.rows as usize).min(active) {
            history.push(
                s.terminal
                    .screen_row(s.range.start + row)
                    .map_err(|e| e.to_string())?,
            );
        }
        let mut images = if window.origin >= active {
            let mut images = frame.images.clone();
            for image in &mut images {
                image.row += active as i32;
            }
            images
        } else {
            let mut images = s
                .image_renderer
                .images_at(&mut s.terminal, s.range.start + window.origin)
                .map_err(|e| e.to_string())?;
            for image in &mut images {
                image.row += window.origin as i32;
            }
            images
        };
        images.sort_by_key(|image| image.z);
        Ok(WindowCapture::Fresh(Box::new(WindowData {
            frame,
            origin: window.origin,
            count,
            alternate,
            history,
            images,
            colors: s.colors.clone(),
            foreground: s.foreground,
            background: s.background,
        })))
    }

    #[cfg(test)]
    pub(crate) fn capture_window(
        &self,
        window: &mut crate::session_view::window::Window,
        user: bool,
        previous: Option<&Arc<WindowSnap>>,
    ) -> Result<Arc<WindowSnap>, String> {
        self.begin_window(window, user, previous)
            .map(WindowCapture::finish)
    }
}
