//! Integer viewport policy re-exported from `termlevel-protocol`, plus client cursor mapping.

pub(crate) use termlevel_protocol::window::{Window, pinned_origin};

/// Cursor cell in visible viewport coordinates, or `None` if hidden or scrolled
/// out of the current window.
pub(crate) fn cursor_viewport_cell(snap: &crate::terminal::WindowSnap) -> Option<(u16, usize)> {
    let (col, row) = snap.frame.cursor.position?;
    let logical = pinned_origin(snap.count, snap.frame.rows as usize) + row as usize;
    if logical < snap.origin || logical >= snap.origin + snap.frame.rows as usize {
        return None;
    }
    Some((col, logical - snap.origin))
}
