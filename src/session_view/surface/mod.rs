//! Per-session display controller: viewport policy, pointer/hover scheduling,
//! and zero-polling consumption of pushed `WatchViewport` delta frames.

use super::{link, scroll::SelectionDrag, window::Window};
use crate::{
    core_client::handle::{ReattachState, ViewportSubscription},
    sessions::SessionHandle,
    terminal::{SearchHit, WindowSnap},
};
use nsh_core::prelude::*;
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::Arc,
    time::Instant,
};

mod demand;
mod hover;
use demand::Demand;
use hover::RemoteHoverProbe;

#[cfg(debug_assertions)]
mod stats;
#[cfg(debug_assertions)]
use stats::Stats;

struct Inner {
    window: Window,
    demand: Demand,
    hover_probe: RemoteHoverProbe,
    applied_seq: u64,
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

#[derive(Clone)]
pub(super) struct SurfaceController {
    session: Arc<SessionHandle>,
    viewport: Rc<ViewportSubscription>,
    snap: Signal<Arc<WindowSnap>>,
    pub(super) output_hits: Signal<Arc<Vec<SearchHit>>>,
    stepping: Rc<Cell<bool>>,
    #[cfg(debug_assertions)]
    label: String,
    inner: Rc<RefCell<Inner>>,
}

pub(super) struct StepGuard(Rc<Cell<bool>>);

impl Drop for StepGuard {
    fn drop(&mut self) {
        self.0.set(false);
    }
}

pub(super) struct Tick {
    pub changed: bool,
    pub hover: Option<Option<link::Resolved>>,
}

impl SurfaceController {
    pub(super) fn new(session: Arc<SessionHandle>) -> Result<Self, String> {
        #[cfg(debug_assertions)]
        let label = {
            let info = session.info();
            info.id.rsplit('-').next().unwrap_or(&info.id).to_owned()
        };
        let (viewport, initial) = session.subscribe_viewport()?;
        session.register_notifier(&viewport.notifier());
        let mut window = Window::default();
        window.follow(
            initial.count,
            initial.rows,
            initial.cols,
            initial.alternate,
            Some(initial.origin),
        );
        window.origin = initial.origin;
        window.pinned = initial.pinned;
        Ok(Self {
            session,
            viewport: Rc::new(viewport),
            snap: signal(initial.snap),
            output_hits: signal(Arc::new(initial.output_hits.unwrap_or_default())),
            stepping: Rc::new(Cell::new(false)),
            #[cfg(debug_assertions)]
            label,
            inner: Rc::new(RefCell::new(Inner {
                window,
                demand: Demand::default(),
                hover_probe: RemoteHoverProbe::default(),
                applied_seq: initial.seq,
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

    pub(super) fn notifier(&self) -> Arc<tokio::sync::Notify> {
        self.viewport.notifier()
    }

    pub(super) fn wake(&self) {
        if !self.stepping.get() {
            self.viewport.wake();
        }
    }

    /// Suppresses engine-thread self-wakeups while the frame scheduler is
    /// actively running a step; background daemon/probe threads still notify
    /// `viewport` directly so frames arriving mid-step are never missed.
    pub(super) fn begin_step(&self) -> StepGuard {
        self.stepping.set(true);
        StepGuard(self.stepping.clone())
    }

    pub(super) fn has_pending_work(&self) -> bool {
        let inner = self.inner.borrow();
        self.viewport.has_unread(inner.applied_seq)
            || inner.selection_drag.is_some()
            || inner.hover_probe.has_work()
            || inner.demand.has_work()
    }

    pub(super) fn request_capture(&self) {
        self.inner.borrow_mut().demand.request_capture();
        self.wake();
    }

    pub(super) fn request_follow(&self) {
        self.inner.borrow_mut().demand.request_follow();
        self.wake();
    }

    /// Pauses the viewport stream while the terminal surface is hidden.
    pub(super) fn pause(&self) {
        self.viewport.pause();
    }

    /// Re-subscribes the viewport stream after a host disconnect/reconnect or hidden pause.
    pub(super) fn ensure_reattached(&self) -> ReattachState {
        let (origin, pinned) = {
            let inner = self.inner.borrow();
            (inner.window.origin, inner.window.pinned)
        };
        let state = self.viewport.ensure_subscribed(origin, pinned);
        if state != ReattachState::Unchanged {
            self.inner.borrow_mut().demand.request_capture();
        }
        state
    }

    pub(super) fn tick_images(&self, elapsed_ms: u64) {
        self.viewport.tick_images(elapsed_ms);
    }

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

    pub(super) fn queue_hover(&self, at: Option<(u16, usize)>) {
        let mut inner = self.inner.borrow_mut();
        inner.demand.hover = at;
        inner.demand.hover_clear = at.is_none();
        drop(inner);
        self.wake();
    }

    pub(super) fn queue_drag(&self, at: Option<(u16, usize, bool)>) {
        let mut inner = self.inner.borrow_mut();
        inner.demand.drag = at;
        if at.is_none() {
            inner.selection_drag = None;
        }
        drop(inner);
        self.wake();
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
        drop(inner);
        self.wake();
    }

    pub(super) fn local_hit(&self, x: f32, y: f32, cw: f32, lh: f32) -> (u16, usize) {
        self.inner.borrow().window.cell(x, y, cw, lh)
    }

    pub(super) fn hit(&self, x: f32, y: f32, cw: f32, lh: f32) -> (u16, usize) {
        self.inner.borrow().window.hit(x, y, cw, lh)
    }

    pub(super) fn reveal(&self, origin: usize) {
        if self.session.render_held() {
            return;
        }
        let mut inner = self.inner.borrow_mut();
        inner.window.follow_user(origin);
        inner.window.wheel_frac = 0.0;
        let (origin, pinned) = (inner.window.origin, inner.window.pinned);
        inner.demand.request_capture();
        inner.demand.user = true;
        drop(inner);
        self.viewport.seek(origin, pinned, true);
        self.wake();
    }

    pub(super) fn wheel_history(&self, dy: f32, held: bool) {
        if held {
            return;
        }
        let mut inner = self.inner.borrow_mut();
        if inner.window.wheel(dy) {
            let (origin, pinned) = (inner.window.origin, inner.window.pinned);
            inner.demand.request_capture();
            inner.demand.user = true;
            drop(inner);
            self.viewport.seek(origin, pinned, true);
            self.wake();
        }
    }

    pub(super) fn tick(
        &self,
        now: Instant,
        rules: &link::Rules,
        hovered_at: Option<(u16, usize)>,
    ) -> Tick {
        let selecting = {
            let mut inner = self.inner.borrow_mut();
            let selecting = inner.selection_drag.is_some();
            let has_frame = self.viewport.has_unread(inner.applied_seq);
            let has_probe = inner.hover_probe.has_work();
            if !selecting && !has_frame && !has_probe && !inner.demand.has_work() {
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
        let held = selecting && self.session.render_held();
        let (hover, hover_clear, drag, origin, seek) = {
            let mut inner = self.inner.borrow_mut();
            let inner = &mut *inner;
            #[cfg(debug_assertions)]
            self.note_debug_tick(inner, now, true);
            let seconds = inner
                .last_tick
                .map_or(0.0, |last| now.duration_since(last).as_secs_f32());
            inner.last_tick = Some(now);
            let mut seek: Option<(usize, bool, bool)> = None;
            if !held && let Some(mut drag) = inner.selection_drag {
                let rows = drag.advance(seconds);
                let moved = rows != 0.0 && inner.window.wheel(rows);
                if moved || inner.demand.user {
                    inner.demand.drag = Some((drag.col, drag.row, drag.rectangle));
                    inner.demand.request_capture();
                    inner.demand.user = true;
                    if moved {
                        seek = Some((inner.window.origin, inner.window.pinned, true));
                    }
                }
                inner.selection_drag = Some(drag);
            }
            let was_pinned = inner.window.pinned;
            let window = &mut inner.window;
            let demand = &mut inner.demand;
            demand.apply_follow(window);
            if !was_pinned && window.pinned {
                seek = Some((window.origin, true, false));
            }
            // Clear pending capture flag (stream pushes asynchronously).
            let _ = demand.take_capture();
            (
                demand.hover.take(),
                std::mem::take(&mut demand.hover_clear),
                demand.drag.take(),
                window.origin,
                seek,
            )
        };
        if let Some((seek_origin, pinned, user)) = seek {
            self.viewport.seek(seek_origin, pinned, user);
        }
        let mut hover_link: Option<Option<link::Resolved>> = None;
        if hover_clear {
            self.inner.borrow_mut().hover_probe.clear();
            hover_link = Some(None);
        }
        if hover.is_some() || drag.is_some() {
            if self.session.render_held() {
                if hover.is_some() {
                    self.inner.borrow_mut().hover_probe.clear();
                    hover_link = Some(None);
                }
            } else if let Some((col, row, rectangle)) = drag {
                self.session
                    .extend_selection((col, origin.saturating_add(row)), rectangle);
            }
        }
        let (changed, published) = self.drain_viewport();
        let hover_at = if published {
            hover.or(hovered_at)
        } else {
            hover
        };
        if hover_link.is_none() {
            let cwd = self.session.working_directory();
            let snap = self.snap.get_untracked();
            let mut inner = self.inner.borrow_mut();
            if let Some((col, row)) = hover_at {
                hover_link =
                    inner
                        .hover_probe
                        .resolve(&self.session, &snap, col, row, &cwd, rules, now);
            }
            if hover_link.is_none() {
                let wake = self.viewport.notifier();
                hover_link = inner
                    .hover_probe
                    .poll(&self.session, &snap, &cwd, now, &wake);
            }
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
        use std::sync::atomic::Ordering;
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
        match self.session.debug_modes() {
            Some((bits, alt)) => {
                format!("modes={bits:#x} alt={alt} pinned={pinned} origin={origin} count={count}")
            }
            None => format!("modes=busy pinned={pinned} origin={origin} count={count}"),
        }
    }

    fn drain_viewport(&self) -> (bool, bool) {
        #[cfg(debug_assertions)]
        let started = Instant::now();
        let previous = self.snap.get_untracked();
        match self.viewport.take_latest() {
            Some(frame) => {
                {
                    let mut inner = self.inner.borrow_mut();
                    inner.applied_seq = frame.seq;
                    inner.window.follow(
                        frame.count,
                        frame.rows,
                        frame.cols,
                        frame.alternate,
                        Some(frame.origin),
                    );
                    inner.window.origin = frame.origin;
                    inner.window.pinned = frame.pinned;
                    if frame.reveal_origin.is_some() {
                        inner.window.wheel_frac = 0.0;
                    }
                    #[cfg(debug_assertions)]
                    {
                        inner.stats.attempted += 1;
                        if frame.render_held {
                            inner.held_since.get_or_insert_with(Instant::now);
                        } else {
                            if let Some(since) = inner.held_since.take() {
                                let held_ns =
                                    Instant::now().duration_since(since).as_nanos() as u64;
                                inner.stats.hold_ns_max = inner.stats.hold_ns_max.max(held_ns);
                            }
                            inner.held_run = 0;
                        }
                    }
                }
                if let Some(hits) = frame.output_hits
                    && *self.output_hits.get_untracked() != hits
                {
                    self.output_hits.set(Arc::new(hits));
                }
                let changed =
                    frame.snap.frame_id != previous.frame_id || frame.snap.count != previous.count;
                self.snap.set(frame.snap);
                #[cfg(debug_assertions)]
                {
                    let total = started.elapsed();
                    let mut inner = self.inner.borrow_mut();
                    inner.stats.capture_ns += total.as_nanos() as u64;
                    inner.stats.capture_max_ns =
                        inner.stats.capture_max_ns.max(total.as_nanos() as u64);
                    inner.stats.fresh += 1;
                    inner.stats.published += 1;
                }
                (changed, true)
            }
            None => (false, false),
        }
    }
}

#[cfg(test)]
mod tests;
