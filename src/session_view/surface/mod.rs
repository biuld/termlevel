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

mod demand;
use demand::Demand;

#[cfg(debug_assertions)]
mod stats;
#[cfg(debug_assertions)]
use stats::Stats;

struct Inner {
    window: Window,
    demand: Demand,
    last_error: Option<String>,
    last_tick: Option<Instant>,
    selection_drag: Option<SelectionDrag>,
    #[cfg(debug_assertions)]
    stats: Stats,
    #[cfg(debug_assertions)]
    last_revision: u64,
    #[cfg(debug_assertions)]
    report: Option<Instant>,
    #[cfg(debug_assertions)]
    held_since: Option<Instant>,
    #[cfg(debug_assertions)]
    held_run: u64,
}

/// A display handle to one independently owned session. Cloning shares the
/// engine-thread state; it never clones the terminal.
#[derive(Clone)]
pub(super) struct SurfaceController {
    session: Arc<Session>,
    snap: Signal<Arc<WindowSnap>>,
    pub(super) output_hits: Signal<Arc<Vec<SearchHit>>>,
    #[cfg(debug_assertions)]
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
        #[cfg(debug_assertions)]
        let label = {
            let info = session.info();
            info.id.rsplit('-').next().unwrap_or(&info.id).to_owned()
        };
        let mut window = Window::default();
        let capture = session
            .emulator
            .lock()
            .unwrap()
            .begin_window(&mut window, false, None)?;
        Ok(Self {
            session,
            snap: signal(capture.finish()),
            output_hits: signal(Arc::new(Vec::new())),
            #[cfg(debug_assertions)]
            label,
            inner: Rc::new(RefCell::new(Inner {
                window,
                demand: Demand::default(),
                last_error: None,
                last_tick: None,
                selection_drag: None,
                #[cfg(debug_assertions)]
                stats: Stats::default(),
                #[cfg(debug_assertions)]
                last_revision: 0,
                #[cfg(debug_assertions)]
                report: None,
                #[cfg(debug_assertions)]
                held_since: None,
                #[cfg(debug_assertions)]
                held_run: 0,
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
    /// handled as terminal history?
    pub(super) fn note_wheel(&self, reported: bool) {
        #[cfg(debug_assertions)]
        {
            let mut inner = self.inner.borrow_mut();
            if reported {
                inner.stats.wheel_report += 1;
            } else {
                inner.stats.wheel_history += 1;
            }
        }
        #[cfg(not(debug_assertions))]
        let _ = reported;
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
        self.inner.borrow().window.cell(x, y, cw, lh)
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
    pub(super) fn tick(
        &self,
        now: Instant,
        rules: &link::Rules,
        hovered_at: Option<(u16, usize)>,
    ) -> Tick {
        let selecting = {
            let mut inner = self.inner.borrow_mut();
            let selecting = inner.selection_drag.is_some();
            if !selecting && !inner.demand.has_work() {
                inner.last_tick = Some(now);
                #[cfg(debug_assertions)]
                {
                    self.note_debug_tick(&mut inner, now, false);
                    self.maybe_report_debug(&mut inner, now);
                }
                return Tick {
                    changed: false,
                    hover: None,
                };
            }
            selecting
        };
        // Keep the hold decision and selection mutation under the same lock;
        // a PTY thread must not start a synchronized transaction between them.
        let mut selection_emulator = selecting.then(|| self.session.emulator.lock().unwrap());
        let held = selection_emulator
            .as_ref()
            .is_some_and(|emulator| emulator.render_held());
        let (hover, hover_clear, drag, origin) = {
            let mut inner = self.inner.borrow_mut();
            let inner = &mut *inner;
            #[cfg(debug_assertions)]
            self.note_debug_tick(inner, now, true);
            let seconds = inner
                .last_tick
                .map_or(0.0, |last| now.duration_since(last).as_secs_f32());
            inner.last_tick = Some(now);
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
            let cwd = self.session.working_directory();
            let snap = self.snap.get_untracked();
            hover_link = Some(link::resolve(&snap, col, row, &cwd, rules));
        }
        #[cfg(debug_assertions)]
        {
            let elapsed = now.elapsed();
            let mut inner = self.inner.borrow_mut();
            inner.stats.tick_ns += elapsed.as_nanos() as u64;
            inner.stats.tick_max_ns = inner.stats.tick_max_ns.max(elapsed.as_nanos() as u64);
            self.maybe_report_debug(&mut inner, now);
        }
        Tick {
            changed,
            hover: hover_link,
        }
    }

    #[cfg(debug_assertions)]
    fn note_debug_tick(&self, inner: &mut Inner, now: Instant, track_gap: bool) {
        let revision = self.session.revision.load(Ordering::Acquire);
        inner.stats.ticks += 1;
        if inner.last_revision != revision {
            inner.last_revision = revision;
            inner.stats.revisions += 1;
        }
        if track_gap && let Some(last) = inner.last_tick {
            let gap = now.duration_since(last).as_nanos() as u64;
            inner.stats.gap_max_ns = inner.stats.gap_max_ns.max(gap);
        }
    }

    #[cfg(debug_assertions)]
    fn maybe_report_debug(&self, inner: &mut Inner, now: Instant) {
        let due = *inner.report.get_or_insert(now);
        let window = now.duration_since(due).as_secs_f64();
        if window >= 2.0 {
            inner.report = Some(now);
            let (pinned, origin, count) =
                (inner.window.pinned, inner.window.origin, inner.window.count);
            let modes = self.debug_modes(pinned, origin, count);
            let input = self.session.input_probe();
            inner.stats.report(window, input, &modes, &self.label);
        }
    }

    #[cfg(debug_assertions)]
    fn debug_modes(&self, pinned: bool, origin: usize, count: usize) -> String {
        match self.session.emulator.try_lock() {
            Ok(emulator) => {
                let (bits, alt) = emulator.mode_snapshot();
                format!("modes={bits:#x} alt={alt} pinned={pinned} origin={origin} count={count}")
            }
            Err(_) => format!("modes=busy pinned={pinned} origin={origin} count={count}"),
        }
    }

    /// Returns whether search was invalidated and whether a window was published.
    fn capture(&self) -> (bool, bool) {
        if !self.inner.borrow().demand.capture {
            return (false, false);
        }
        #[cfg(debug_assertions)]
        let started = Instant::now();
        let previous = self.snap.get_untracked();
        let (captured, output_hits, _debug) = {
            let mut inner = self.inner.borrow_mut();
            #[cfg(debug_assertions)]
            let lock_at = Instant::now();
            let emulator = self.session.emulator.lock().unwrap();
            #[cfg(debug_assertions)]
            let waited = lock_at.elapsed();
            let held = emulator.render_held();
            #[cfg(debug_assertions)]
            if held {
                inner.held_since.get_or_insert_with(Instant::now);
            }
            let Some(mut user) = inner.demand.take_capture() else {
                return (false, false);
            };
            #[cfg(debug_assertions)]
            {
                inner.stats.attempted += 1;
            }
            #[cfg(debug_assertions)]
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
                #[cfg(debug_assertions)]
                if matches!(&captured, Ok(WindowCapture::Cached(_))) {
                    inner.held_run += 1;
                    inner.stats.held_run_max = inner.stats.held_run_max.max(inner.held_run);
                    inner.stats.held += 1;
                }
            }
            #[cfg(debug_assertions)]
            let debug = (waited, begin_at.elapsed(), held);
            #[cfg(not(debug_assertions))]
            let debug = ();
            (captured, output_hits, debug)
        };
        let captured = captured.map(WindowCapture::finish);
        if let Some(hits) = output_hits
            && *self.output_hits.get_untracked() != hits
        {
            self.output_hits.set(Arc::new(hits));
        }
        #[cfg(debug_assertions)]
        {
            let (waited, begin, held) = _debug;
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
                    let held_ns = Instant::now().duration_since(since).as_nanos() as u64;
                    inner.stats.hold_ns_max = inner.stats.hold_ns_max.max(held_ns);
                }
                inner.held_run = 0;
            }
        }
        match captured {
            Ok(next) => {
                let changed =
                    !Arc::ptr_eq(&next.frame, &previous.frame) || next.count != previous.count;
                let cached = Arc::ptr_eq(&next, &previous);
                #[cfg(debug_assertions)]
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
                    #[cfg(debug_assertions)]
                    {
                        self.inner.borrow_mut().stats.published += 1;
                    }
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
