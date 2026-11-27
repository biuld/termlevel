use super::*;
use crate::window::Window;

pub struct CachedKey {
    pub frame_id: u64,
    pub origin: usize,
    pub count: usize,
    pub alternate: bool,
}

impl GhosttyEmulator {
    pub fn begin_window(
        &self,
        window: &mut Window,
        user: bool,
        previous: Option<&CachedKey>,
    ) -> Result<WindowCapture, String> {
        let mut state = self.state.borrow_mut();
        let s = &mut *state;
        if let Some(held) = s.terminal.render_hold() {
            let frame = held.frame.clone();
            let alternate = held.alternate_screen;
            let frame_id = s.held_frame_id(&frame);
            if let Some(previous) = previous
                && (!window.pinned || previous.frame_id == frame_id)
            {
                return Ok(WindowCapture::Cached);
            }
            let count = s.range.len();
            let mut next_window = window.clone();
            next_window.follow(count, frame.rows as usize, frame.cols, alternate, None);
            if !next_window.pinned && previous.is_some() {
                return Ok(WindowCapture::Cached);
            }
            *window = next_window;
            let origin = count.saturating_sub(frame.rows as usize);
            let mut images = frame.images.clone();
            for image in &mut images {
                image.row += origin as i32;
            }
            s.cache_images(&images);
            return Ok(WindowCapture::Fresh(Box::new(WindowData {
                frame_id,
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
        let (frame_id, frame) = s.frame()?;
        let alternate = s.terminal.alternate_screen().map_err(|e| e.to_string())?;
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
        if !alternate && (user || window.pinned) {
            s.terminal
                .set_scroll_anchor(if window.pinned {
                    None
                } else {
                    Some(s.range.start + window.origin)
                })
                .map_err(|e| e.to_string())?;
        }
        if let Some(previous) = previous
            && previous.frame_id == frame_id
            && previous.origin == window.origin
            && previous.count == count
            && previous.alternate == alternate
        {
            return Ok(WindowCapture::Cached);
        }
        let active = count.saturating_sub(frame.rows as usize);
        let history_end = (window.origin + frame.rows as usize).min(active);
        let mut history = Vec::with_capacity(history_end.saturating_sub(window.origin));
        for row in window.origin..history_end {
            history.push(
                s.terminal
                    .screen_row(s.range.start + row)
                    .map_err(|e| e.to_string())?,
            );
        }
        let images = if window.origin >= active {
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
        s.cache_images(&images);
        Ok(WindowCapture::Fresh(Box::new(WindowData {
            frame_id,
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
}
