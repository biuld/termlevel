//! Per-session display controller: viewport policy, invalidation and one capture
//! per scheduling round. Input never waits on this layer; it only asks the next
//! published window to follow output.
use super::{link, scroll::SelectionDrag, window::Window};
use crate::{
    sessions::Session,
    terminal::{SearchHit, WindowCapture, WindowSnap},
};
use nsh_core::prelude::*;
use std::{
    cell::RefCell,
    rc::Rc,
    sync::{Arc, atomic::Ordering},
    time::Instant,
};

/// Invitations from event handlers. Every field is engine-thread only.
#[derive(Default)]
struct Demand {
    capture: bool,
    follow: bool,
    /// The pending origin came from an explicit user action, not output.
    user: bool,
    /// Latest pointer cell; only the newest value matters for hover.
    hover: Option<(u16, usize)>,
    /// The pointer left the grid: drop the hover link this round.
    hover_clear: bool,
    /// Latest host-selection endpoint and rectangle flag.
    drag: Option<(u16, usize, bool)>,
}

impl Demand {
    fn request_capture(&mut self) {
        self.capture = true;
    }

    fn request_follow(&mut self) {
        self.follow = true;
    }

    /// Pinning is a display policy, not an input action: it only changes the
    /// window when the user had scrolled away, and it is applied before the
    /// single capture of the round.
    fn apply_follow(&mut self, window: &mut Window) {
        if !std::mem::take(&mut self.follow) || window.pinned {
            return;
        }
        window.pin();
        self.capture = true;
    }

    /// Takes one capture request without losing a held frame: callers put it
    /// back when synchronized output is still in progress.
    fn take_capture(&mut self) -> Option<bool> {
        if !self.capture {
            return None;
        }
        self.capture = false;
        Some(std::mem::take(&mut self.user))
    }
}

mod stats;
use stats::Stats;

struct Inner {
    window: Window,
    demand: Demand,
    last_error: Option<String>,
    stats: Stats,
    last_revision: u64,
    last_tick: Option<Instant>,
    report: Option<Instant>,
    held_since: Option<Instant>,
    held_run: u64,
    selection_drag: Option<SelectionDrag>,
}

/// A display handle to one independently owned session. Cloning shares the
/// engine-thread state; it never clones the terminal.
#[derive(Clone)]
pub(super) struct SurfaceController {
    session: Arc<Session>,
    snap: Signal<Arc<WindowSnap>>,
    pub(super) output_hits: Signal<Vec<SearchHit>>,
    label: String,
    inner: Rc<RefCell<Inner>>,
}

pub(super) struct Tick {
    /// The published window changed in a way that invalidates search.
    pub changed: bool,
    /// `Some(value)` when hover was cleared, resolved, or revalidated this round.
    pub hover: Option<Option<link::Resolved>>,
}

impl SurfaceController {
    pub(super) fn new(session: Arc<Session>) -> Result<Self, String> {
        let info = session.info();
        let label = info.id.rsplit('-').next().unwrap_or(&info.id).to_owned();
        let mut window = Window::default();
        let capture = session
            .emulator
            .lock()
            .unwrap()
            .begin_window(&mut window, false, None)?;
        Ok(Self {
            session,
            snap: signal(capture.finish()),
            output_hits: signal(Vec::new()),
            label,
            inner: Rc::new(RefCell::new(Inner {
                window,
                demand: Demand::default(),
                last_error: None,
                stats: Stats::default(),
                last_revision: 0,
                last_tick: None,
                report: None,
                held_since: None,
                held_run: 0,
                selection_drag: None,
            })),
        })
    }

    pub(super) fn snap(&self) -> Signal<Arc<WindowSnap>> {
        self.snap
    }

    pub(super) fn request_capture(&self) {
        self.inner.borrow_mut().demand.request_capture();
    }

    pub(super) fn request_follow(&self) {
        self.inner.borrow_mut().demand.request_follow();
    }

    /// Debug accounting: was this wheel event delivered to the program or
    /// handled as terminal history? With no wheel count at all, the pointer
    /// never reached the grid.
    pub(super) fn note_wheel(&self, reported: bool) {
        let mut inner = self.inner.borrow_mut();
        if reported {
            inner.stats.wheel_report += 1;
        } else {
            inner.stats.wheel_history += 1;
        }
    }

    /// Latest pointer position in window cells. Resolved once per round.
    pub(super) fn queue_hover(&self, at: Option<(u16, usize)>) {
        let mut inner = self.inner.borrow_mut();
        inner.demand.hover = at;
        inner.demand.hover_clear = at.is_none();
    }

    /// Latest drag endpoint in window cells. Applying only the newest endpoint
    /// is equivalent to applying every intermediate one because the selection
    /// start is owned by the terminal and only the end is replaced.
    pub(super) fn queue_drag(&self, at: Option<(u16, usize, bool)>) {
        let mut inner = self.inner.borrow_mut();
        inner.demand.drag = at;
        if at.is_none() {
            inner.selection_drag = None;
        }
    }

    pub(super) fn selection_pointer(&self, x: f32, y: f32, cw: f32, lh: f32, rectangle: bool) {
        let mut inner = self.inner.borrow_mut();
        let (col, row) = inner.window.cell(x, y, cw, lh);
        let mut drag =
            SelectionDrag::new(col, row, rectangle, y, inner.window.rows as f32 * lh, lh);
        if let Some(previous) = inner.selection_drag {
            drag.inherit_fraction(previous);
        }
        inner.selection_drag = Some(drag);
        inner.demand.drag = Some((col, row, rectangle));
    }
    pub(super) fn local_hit(&self, x: f32, y: f32, cw: f32, lh: f32) -> (u16, usize) {
        let inner = self.inner.borrow();
        inner.window.cell(x, y, cw, lh)
    }
    pub(super) fn hit(&self, x: f32, y: f32, cw: f32, lh: f32) -> (u16, usize) {
        self.inner.borrow().window.hit(x, y, cw, lh)
    }

    /// Search reveal and other explicit window changes. Held frames stay frozen.
    pub(super) fn reveal(&self, origin: usize) {
        if self.session.emulator.lock().unwrap().render_held() {
            return;
        }
        let mut inner = self.inner.borrow_mut();
        inner.window.follow_user(origin);
        inner.window.wheel_frac = 0.0;
        inner.demand.request_capture();
        inner.demand.user = true;
    }

    /// History scrolling is a logical window change; sampling is deferred to
    /// the round. `held` comes from the same lock that decided not to report.
    pub(super) fn wheel_history(&self, dy: f32, held: bool) {
        if held {
            return;
        }
        let mut inner = self.inner.borrow_mut();
        if inner.window.wheel(dy) {
            inner.demand.request_capture();
            inner.demand.user = true;
        }
    }

    /// The only place that samples the terminal for display. Pointer updates,
    /// follow requests and window changes are all folded into at most one
    /// capture and publish per call.
    pub(super) fn tick(&self, rules: &link::Rules, hovered_at: Option<(u16, usize)>) -> Tick {
        let started = Instant::now();
        let revision = self
            .session
            .revision
            .load(std::sync::atomic::Ordering::Acquire);
        let selecting = self.inner.borrow().selection_drag.is_some();
        // Keep the hold decision and selection mutation under the same lock;
        // a PTY thread must not start a synchronized transaction between them.
        let mut selection_emulator = selecting.then(|| self.session.emulator.lock().unwrap());
        let held = selection_emulator
            .as_ref()
            .is_some_and(|emulator| emulator.render_held());
        let (hover, hover_clear, drag, origin) = {
            let mut inner = self.inner.borrow_mut();
            let inner = &mut *inner;
            inner.stats.ticks += 1;
            if inner.last_revision != revision {
                inner.last_revision = revision;
                inner.stats.revisions += 1;
            }
            if let Some(last) = inner.last_tick {
                let gap = started.duration_since(last).as_nanos() as u64;
                inner.stats.gap_max_ns = inner.stats.gap_max_ns.max(gap);
            }
            let seconds = inner
                .last_tick
                .map_or(0.0, |last| started.duration_since(last).as_secs_f32());
            inner.last_tick = Some(started);
            if !held && let Some(mut drag) = inner.selection_drag {
                let rows = drag.advance(seconds);
                let moved = rows != 0.0 && inner.window.wheel(rows);
                if moved || inner.demand.user {
                    inner.demand.drag = Some((drag.col, drag.row, drag.rectangle));
                    inner.demand.request_capture();
                    inner.demand.user = true;
                }
                inner.selection_drag = Some(drag);
            }
            let window = &mut inner.window;
            let demand = &mut inner.demand;
            demand.apply_follow(window);
            (
                demand.hover.take(),
                std::mem::take(&mut demand.hover_clear),
                demand.drag.take(),
                window.origin,
            )
        };
        let mut hover_link: Option<Option<link::Resolved>> = None;
        if hover_clear {
            hover_link = Some(None);
        }
        if hover.is_some() || drag.is_some() {
            let mut emulator = selection_emulator
                .take()
                .unwrap_or_else(|| self.session.emulator.lock().unwrap());
            if emulator.render_held() {
                // Frozen frames ignore pointer work, matching the per-event
                // path: a stale tooltip is cleared and the drag is dropped.
                if hover.is_some() {
                    hover_link = Some(None);
                }
            } else if let Some((col, row, rectangle)) = drag {
                emulator.extend_selection((col, origin.saturating_add(row)), rectangle);
                self.inner.borrow_mut().demand.request_capture();
            }
        }
        drop(selection_emulator);
        let (changed, published) = self.capture();
        let hover_at = if published {
            hover.or(hovered_at)
        } else {
            hover
        };
        if let Some((col, row)) = hover_at
            && hover_link.is_none()
        {
            // Recheck the pointer cell against the published row even when
            // the new window arrived without a mouse move.
            let cwd = self.session.working_directory();
            let snap = self.snap.get_untracked();
            hover_link = Some(link::resolve(&snap, col, row, &cwd, rules));
        }
        #[cfg(debug_assertions)]
        {
            let elapsed = started.elapsed();
            let input = self.session.input_probe();
            let (pinned, origin, count) = {
                let inner = self.inner.borrow();
                (inner.window.pinned, inner.window.origin, inner.window.count)
            };
            let modes = match self.session.emulator.try_lock() {
                Ok(emulator) => {
                    let (bits, alt) = emulator.mode_snapshot();
                    format!(
                        "modes={bits:#x} alt={alt} pinned={pinned} origin={origin} count={count}"
                    )
                }
                Err(_) => format!("modes=busy pinned={pinned} origin={origin} count={count}"),
            };
            let mut inner = self.inner.borrow_mut();
            inner.stats.tick_ns += elapsed.as_nanos() as u64;
            inner.stats.tick_max_ns = inner.stats.tick_max_ns.max(elapsed.as_nanos() as u64);
            let due = *inner.report.get_or_insert(started);
            let window = started.duration_since(due).as_secs_f64();
            if window >= 2.0 {
                inner.report = Some(started);
                inner.stats.report(window, input, &modes, &self.label);
            }
        }
        #[cfg(not(debug_assertions))]
        let _ = started;
        Tick {
            changed,
            hover: hover_link,
        }
    }
    /// Returns whether search was invalidated and whether a window was published.
    fn capture(&self) -> (bool, bool) {
        if !self.inner.borrow().demand.capture {
            return (false, false);
        }
        let started = Instant::now();
        let previous = self.snap.get_untracked();
        let (captured, waited, begin, held, output_hits) = {
            let mut inner = self.inner.borrow_mut();
            let lock_at = Instant::now();
            let emulator = self.session.emulator.lock().unwrap();
            let waited = lock_at.elapsed();
            let held = emulator.render_held();
            if held {
                // An active viewport may advance to the next transaction's
                // owned boundary frame even while the live terminal is held.
                let now = Instant::now();
                inner.held_since.get_or_insert(now);
            }
            let Some(mut user) = inner.demand.take_capture() else {
                return (false, false);
            };
            inner.stats.attempted += 1;
            let begin_at = Instant::now();
            let output_hits = (!held).then(|| {
                let (reveal, hits) =
                    emulator.output_focus(self.session.input_epoch.load(Ordering::Acquire));
                if reveal && let Some(hit) = hits.first() {
                    let (count, rows, cols) = emulator.output_geometry();
                    let origin = hit.line.saturating_sub(rows / 3);
                    inner.window.follow(count, rows, cols, false, Some(origin));
                    inner.window.follow_user(origin);
                    inner.window.wheel_frac = 0.0;
                    user = true;
                }
                hits
            });
            let captured = emulator.begin_window(&mut inner.window, user, Some(&previous));
            if held {
                // Preserve demand through this transaction's eventual release.
                inner.demand.request_capture();
                inner.demand.user |= user;
                if matches!(&captured, Ok(WindowCapture::Cached(_))) {
                    inner.held_run += 1;
                    inner.stats.held_run_max = inner.stats.held_run_max.max(inner.held_run);
                    inner.stats.held += 1;
                }
            }
            (captured, waited, begin_at.elapsed(), held, output_hits)
        };
        let captured = captured.map(WindowCapture::finish);
        if let Some(hits) = output_hits
            && self.output_hits.get_untracked() != hits
        {
            self.output_hits.set(hits);
        }
        {
            let total = started.elapsed();
            let mut inner = self.inner.borrow_mut();
            inner.stats.wait_ns += waited.as_nanos() as u64;
            inner.stats.wait_max_ns = inner.stats.wait_max_ns.max(waited.as_nanos() as u64);
            inner.stats.begin_ns += begin.as_nanos() as u64;
            inner.stats.begin_max_ns = inner.stats.begin_max_ns.max(begin.as_nanos() as u64);
            inner.stats.capture_ns += total.as_nanos() as u64;
            inner.stats.capture_max_ns = inner.stats.capture_max_ns.max(total.as_nanos() as u64);
            if !held || matches!(&captured, Ok(next) if !Arc::ptr_eq(next, &previous)) {
                if let Some(since) = inner.held_since.take() {
                    let held = Instant::now().duration_since(since).as_nanos() as u64;
                    inner.stats.hold_ns_max = inner.stats.hold_ns_max.max(held);
                }
                inner.held_run = 0;
            }
        }
        match captured {
            Ok(next) => {
                let changed =
                    !Arc::ptr_eq(&next.frame, &previous.frame) || next.count != previous.count;
                let cached = Arc::ptr_eq(&next, &previous);
                {
                    let mut inner = self.inner.borrow_mut();
                    if cached {
                        inner.stats.cached += 1;
                    } else {
                        inner.stats.fresh += 1;
                    }
                }
                if !cached {
                    self.snap.set(next);
                    self.inner.borrow_mut().stats.published += 1;
                }
                (changed, !cached)
            }
            Err(error) => {
                let mut inner = self.inner.borrow_mut();
                if inner.last_error.as_ref() != Some(&error) {
                    inner.last_error = Some(error.clone());
                    drop(inner);
                    self.session.fail(format!("Rendering terminal: {error}"));
                }
                (false, false)
            }
        }
    }
}

#[cfg(test)]
mod tests;
