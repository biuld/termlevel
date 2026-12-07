//! Native `NSTextInputClient` protocol state and callbacks on `TermlevelTerminalSurface`.

use super::Surface;
use crate::session_view::platform::macos::renderer::preedit::{Preedit, anchor_cell};
use objc2::{
    DefinedClass,
    rc::Retained,
    runtime::{AnyObject, Sel},
};
use objc2_foundation::{
    NSAttributedString, NSNotFound, NSPoint, NSRange, NSRangePointer, NSRect, NSSize, NSString,
};
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct KeyDispatch {
    pub(super) in_key_down: bool,
    pub(super) inserted: Vec<String>,
    pub(super) did_command: bool,
}

#[derive(Default)]
pub(super) struct InputHost {
    pub(super) preedit: Option<Preedit>,
    pub(super) dispatch: KeyDispatch,
    pub(super) held: HashMap<u16, Option<char>>,
}

fn extract_string(object: &AnyObject) -> String {
    if let Some(s) = object.downcast_ref::<NSString>() {
        return s.to_string();
    }
    if let Some(attr) = object.downcast_ref::<NSAttributedString>() {
        return attr.string().to_string();
    }
    String::new()
}

/// Clamps an AppKit UTF-16 `NSRange` to `0..=utf16_len`.
pub(super) fn clamp_utf16_range(range: NSRange, utf16_len: usize) -> (usize, usize) {
    if range.location == NSNotFound as usize {
        return (utf16_len, 0);
    }
    let start = range.location.min(utf16_len);
    let len = range.length.min(utf16_len.saturating_sub(start));
    (start, len)
}

/// Maps a UTF-16 `(start, len)` range inside `text` to a valid UTF-8 byte slice.
pub(super) fn utf16_slice(text: &str, start_u16: usize, len_u16: usize) -> (&str, NSRange) {
    let mut u16_pos = 0usize;
    let mut byte_start = text.len();
    let mut byte_end = text.len();
    let mut actual_start = 0usize;
    let target_end = start_u16.saturating_add(len_u16);
    let mut found_start = false;

    for (byte_idx, ch) in text.char_indices() {
        let ch_len = ch.len_utf16();
        if !found_start && u16_pos >= start_u16 {
            byte_start = byte_idx;
            actual_start = u16_pos;
            found_start = true;
        }
        if found_start && u16_pos >= target_end {
            byte_end = byte_idx;
            return (
                &text[byte_start..byte_end],
                NSRange::new(actual_start, u16_pos.saturating_sub(actual_start)),
            );
        }
        u16_pos += ch_len;
    }

    if !found_start {
        byte_start = text.len();
        actual_start = u16_pos;
    }
    (
        &text[byte_start..byte_end],
        NSRange::new(actual_start, u16_pos.saturating_sub(actual_start)),
    )
}

impl Surface {
    pub(super) fn has_marked_text(&self) -> bool {
        self.ivars().input.borrow().preedit.is_some()
    }

    pub(super) fn preedit_text(&self) -> String {
        self.ivars()
            .input
            .borrow()
            .preedit
            .as_ref()
            .map(|p| p.text.clone())
            .unwrap_or_default()
    }

    /// Discards uncommitted marked text without injecting raw pinyin into the PTY.
    pub(super) fn discard_marked_text(&self) {
        let had = self.ivars().input.borrow_mut().preedit.take().is_some();
        if let Some(ctx) = self.inputContext() {
            ctx.discardMarkedText();
        }
        if had {
            if let Some(binding) = self.ivars().binding.borrow().as_ref() {
                binding.set_composing(false);
            }
            self.setNeedsDisplay(true);
        }
    }

    pub(super) fn ime_set_marked_text(
        &self,
        string: &AnyObject,
        selected_range: NSRange,
        _replacement_range: NSRange,
    ) {
        let text = extract_string(string);
        let composing = !text.is_empty();
        let anchor = self.resolve_live_visible_anchor();
        {
            let mut input = self.ivars().input.borrow_mut();
            if text.is_empty() {
                input.preedit = None;
            } else {
                let prev_anchor = input.preedit.as_ref().and_then(|p| p.anchor);
                let utf16_len = text.encode_utf16().count();
                let selected_utf16 = clamp_utf16_range(selected_range, utf16_len);
                input.preedit = Some(Preedit {
                    text,
                    selected_utf16,
                    anchor: anchor.or(prev_anchor),
                });
            }
        }
        if let Some(binding) = self.ivars().binding.borrow().as_ref() {
            binding.set_composing(composing);
        }
        self.setNeedsDisplay(true);
    }

    pub(super) fn ime_insert_text(&self, string: &AnyObject, _replacement_range: NSRange) {
        let text = extract_string(string);
        let in_key_down = {
            let mut input = self.ivars().input.borrow_mut();
            input.preedit = None;
            if input.dispatch.in_key_down {
                if !text.is_empty() {
                    input.dispatch.inserted.push(text.clone());
                }
                true
            } else {
                false
            }
        };
        if let Some(binding) = self.ivars().binding.borrow().as_ref() {
            binding.set_composing(false);
            // Commits originating outside keyDown (mouse click on IME candidate,
            // Emoji picker, dictation, probe) go directly to the PTY.
            if !in_key_down
                && !text.is_empty()
                && let Some(session) = binding.session()
            {
                session.text_input(&text);
                binding.note_follow();
            }
        }
        self.setNeedsDisplay(true);
    }

    pub(super) fn ime_unmark_text(&self) {
        let had = self.ivars().input.borrow_mut().preedit.take().is_some();
        if had {
            if let Some(binding) = self.ivars().binding.borrow().as_ref() {
                binding.set_composing(false);
            }
            self.setNeedsDisplay(true);
        }
    }

    pub(super) fn ime_do_command(&self, _selector: Sel) {
        self.ivars().input.borrow_mut().dispatch.did_command = true;
    }

    pub(super) fn ime_marked_range(&self) -> NSRange {
        match self.ivars().input.borrow().preedit.as_ref() {
            Some(preedit) => NSRange::new(0, preedit.utf16_len()),
            None => NSRange::new(NSNotFound as usize, 0),
        }
    }

    pub(super) fn ime_selected_range(&self) -> NSRange {
        match self.ivars().input.borrow().preedit.as_ref() {
            Some(preedit) => {
                let (loc, len) = preedit.selected_utf16;
                NSRange::new(loc, len)
            }
            None => NSRange::new(0, 0),
        }
    }

    pub(super) fn ime_attributed_substring(
        &self,
        range: NSRange,
        actual_range: NSRangePointer,
    ) -> Option<Retained<NSAttributedString>> {
        let input = self.ivars().input.borrow();
        let preedit = input.preedit.as_ref()?;
        let (start, len) = clamp_utf16_range(range, preedit.utf16_len());
        let (slice, actual) = utf16_slice(&preedit.text, start, len);
        if !actual_range.is_null() {
            // SAFETY: caller supplied a valid out-pointer per NSTextInputClient contract.
            unsafe { *actual_range = actual };
        }
        Some(NSAttributedString::from_nsstring(&NSString::from_str(
            slice,
        )))
    }

    pub(super) fn ime_first_rect(&self, range: NSRange, actual_range: NSRangePointer) -> NSRect {
        let local = self.preedit_local_rect(range, actual_range);
        let Some(window) = self.window() else {
            return NSRect::ZERO;
        };
        let in_window = self.convertRect_toView(local, None);
        window.convertRectToScreen(in_window)
    }

    pub(super) fn preedit_local_rect(
        &self,
        range: NSRange,
        actual_range: NSRangePointer,
    ) -> NSRect {
        let scene = self
            .ivars()
            .slot
            .borrow()
            .as_ref()
            .and_then(|s| s.latest())
            .or_else(|| self.ivars().last_scene.borrow().clone());
        let Some(scene) = scene else {
            return NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(1.0, 1.0));
        };
        let preedit = self.ivars().input.borrow().preedit.clone();
        let char_idx = if range.location == NSNotFound as usize {
            preedit
                .as_ref()
                .map_or(0, |p| p.selected_utf16.0.saturating_add(p.selected_utf16.1))
        } else {
            range.location
        };
        if !actual_range.is_null() {
            let clamped = preedit.as_ref().map_or(NSRange::new(0, 0), |p| {
                let (loc, len) = clamp_utf16_range(range, p.utf16_len());
                NSRange::new(loc, len)
            });
            // SAFETY: caller supplied a valid out-pointer per NSTextInputClient contract.
            unsafe { *actual_range = clamped };
        }
        let rect = self.ivars().renderer.borrow_mut().preedit_character_rect(
            &scene,
            preedit.as_ref(),
            char_idx,
        );
        NSRect::new(
            NSPoint::new(rect.origin.x, rect.origin.y),
            NSSize::new(rect.size.width, rect.size.height),
        )
    }

    fn resolve_live_visible_anchor(&self) -> Option<(u16, usize)> {
        let scene = self
            .ivars()
            .slot
            .borrow()
            .as_ref()
            .and_then(|s| s.latest())
            .or_else(|| self.ivars().last_scene.borrow().clone())?;
        scene
            .snap
            .frame
            .cursor
            .visible
            .then(|| anchor_cell(&scene.snap, None))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf16_slice_handles_cjk_and_surrogate_pairs() {
        let text = "中文😀abc";
        let (s1, r1) = utf16_slice(text, 0, 2);
        assert_eq!(s1, "中文");
        assert_eq!((r1.location, r1.length), (0, 2));

        let (s2, r2) = utf16_slice(text, 2, 2);
        assert_eq!(s2, "😀");
        assert_eq!((r2.location, r2.length), (2, 2));

        let (s3, r3) = utf16_slice(text, 4, 10);
        assert_eq!(s3, "abc");
        assert_eq!((r3.location, r3.length), (4, 3));
    }

    #[test]
    fn clamp_utf16_range_handles_ns_not_found() {
        assert_eq!(
            clamp_utf16_range(NSRange::new(NSNotFound as usize, 0), 5),
            (5, 0)
        );
        assert_eq!(clamp_utf16_range(NSRange::new(2, 10), 5), (2, 3));
        assert_eq!(clamp_utf16_range(NSRange::new(9, 2), 5), (5, 0));
    }
}
