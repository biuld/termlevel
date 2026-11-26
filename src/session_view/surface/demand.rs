use super::super::window::Window;

/// Invitations from event handlers. Every field is engine-thread only.
#[derive(Default)]
pub(super) struct Demand {
    pub capture: bool,
    pub follow: bool,
    /// The pending origin came from an explicit user action, not output.
    pub user: bool,
    /// Latest pointer cell; only the newest value matters for hover.
    pub hover: Option<(u16, usize)>,
    /// The pointer left the grid: drop the hover link this round.
    pub hover_clear: bool,
    /// Latest host-selection endpoint and rectangle flag.
    pub drag: Option<(u16, usize, bool)>,
}

impl Demand {
    pub(super) fn has_work(&self) -> bool {
        self.capture
            || self.follow
            || self.hover.is_some()
            || self.hover_clear
            || self.drag.is_some()
    }

    pub(super) fn request_capture(&mut self) {
        self.capture = true;
    }

    pub(super) fn request_follow(&mut self) {
        self.follow = true;
    }

    /// Pinning is a display policy, not an input action: it only changes the
    /// window when the user had scrolled away, and it is applied before the
    /// single capture of the round.
    pub(super) fn apply_follow(&mut self, window: &mut Window) {
        if !std::mem::take(&mut self.follow) || window.pinned {
            return;
        }
        window.pin();
        self.capture = true;
    }

    /// Takes one capture request without losing a held frame: callers put it
    /// back when synchronized output is still in progress.
    pub(super) fn take_capture(&mut self) -> Option<bool> {
        if !self.capture {
            return None;
        }
        self.capture = false;
        Some(std::mem::take(&mut self.user))
    }
}
