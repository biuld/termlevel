//! Tracks active AppKit `NSMenu` tracking sessions so JS defers `Tray.set`
//! while a menu bar dropdown is open or its chosen action is still in flight.
//!
//! `nsh-js` immediately discards previous tray menu item callbacks on every
//! `Tray.set` call. Rebuilding the tray while AppKit is tracking an open
//! `NSStatusItem` menu (or before the chosen item's `EventKind::Menu` event
//! reaches the engine thread) silently drops clicks on every item in that menu.

use std::sync::{
    OnceLock,
    atomic::{AtomicU64, AtomicUsize, Ordering},
};
use std::time::Instant;

/// Keep the tray menu callbacks intact briefly after tracking ends so the
/// chosen `NSMenuItem` action dispatched over the engine channel resolves.
pub(crate) const MENU_END_GRACE_MS: u64 = 300;

struct MenuTrackingState {
    depth: AtomicUsize,
    /// `0` means no menu has closed yet; otherwise `elapsed_ms + 1`.
    last_end_ms: AtomicU64,
}

impl MenuTrackingState {
    const fn new() -> Self {
        Self {
            depth: AtomicUsize::new(0),
            last_end_ms: AtomicU64::new(0),
        }
    }

    fn on_begin(&self) {
        self.depth.fetch_add(1, Ordering::AcqRel);
    }

    fn on_end(&self, now_ms: u64) {
        let mut current = self.depth.load(Ordering::Acquire);
        while current > 0 {
            match self.depth.compare_exchange_weak(
                current,
                current - 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => break,
                Err(next) => current = next,
            }
        }
        self.last_end_ms
            .store(now_ms.saturating_add(1), Ordering::Release);
    }

    fn is_busy(&self, now_ms: u64) -> bool {
        if self.depth.load(Ordering::Acquire) > 0 {
            return true;
        }
        let closed = self.last_end_ms.load(Ordering::Acquire);
        closed != 0 && now_ms.saturating_sub(closed - 1) < MENU_END_GRACE_MS
    }
}

static STATE: MenuTrackingState = MenuTrackingState::new();
static EPOCH: OnceLock<Instant> = OnceLock::new();

fn monotonic_ms() -> u64 {
    let start = EPOCH.get_or_init(Instant::now);
    start.elapsed().as_millis().min(u64::MAX as u128 - 1) as u64
}

/// Ensures the macOS `NSMenu` tracking notification observer is installed.
pub(crate) async fn install() {
    #[cfg(target_os = "macos")]
    macos::ensure_installed().await;
}

/// Returns `true` while an AppKit menu is open or within the post-close action
/// delivery grace window. Always `false` on non-macOS platforms.
pub(crate) fn is_busy() -> bool {
    #[cfg(target_os = "macos")]
    {
        STATE.is_busy(monotonic_ms())
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ptr::NonNull;
    use std::sync::atomic::{AtomicBool, Ordering};

    use block2::RcBlock;
    use nsh_core::prelude::run_on_main_thread;
    use objc2_app_kit::{NSMenuDidBeginTrackingNotification, NSMenuDidEndTrackingNotification};
    use objc2_foundation::{NSNotification, NSNotificationCenter};

    use super::{STATE, monotonic_ms};

    static INSTALLED: AtomicBool = AtomicBool::new(false);

    pub(super) async fn ensure_installed() {
        if INSTALLED
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return;
        }
        // Register once on the AppKit main thread with `queue = None` so the
        // atomic state flips synchronously before AppKit enters menu tracking.
        let _ = run_on_main_thread(|| {
            let begin = RcBlock::new(|_: NonNull<NSNotification>| {
                STATE.on_begin();
            });
            let end = RcBlock::new(|_: NonNull<NSNotification>| {
                STATE.on_end(monotonic_ms());
            });
            // SAFETY: immutable AppKit notification constants; blocks run
            // synchronously on the posting main thread and live for the process.
            unsafe {
                let center = NSNotificationCenter::defaultCenter();
                let begin_observer = center.addObserverForName_object_queue_usingBlock(
                    Some(NSMenuDidBeginTrackingNotification),
                    None,
                    None,
                    &begin,
                );
                let end_observer = center.addObserverForName_object_queue_usingBlock(
                    Some(NSMenuDidEndTrackingNotification),
                    None,
                    None,
                    &end,
                );
                std::mem::forget(begin_observer);
                std::mem::forget(end_observer);
            }
        })
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracks_nested_menu_sessions_and_post_close_grace_window() {
        let state = MenuTrackingState::new();
        assert!(!state.is_busy(0));

        state.on_begin();
        assert!(state.is_busy(10));

        // Submenu opens and closes while root menu stays open.
        state.on_begin();
        assert!(state.is_busy(20));
        state.on_end(30);
        assert!(state.is_busy(500));

        // Root menu closes at t = 1000: stays busy during grace window.
        state.on_end(1000);
        assert!(state.is_busy(1000));
        assert!(state.is_busy(1000 + MENU_END_GRACE_MS - 1));
        assert!(!state.is_busy(1000 + MENU_END_GRACE_MS));

        // Extra end notification does not underflow.
        state.on_end(2000);
        assert!(state.is_busy(2100));
        assert!(!state.is_busy(2000 + MENU_END_GRACE_MS));
    }

    #[test]
    fn handles_close_at_zero_ms() {
        let state = MenuTrackingState::new();
        state.on_begin();
        state.on_end(0);
        assert!(state.is_busy(0));
        assert!(state.is_busy(MENU_END_GRACE_MS - 1));
        assert!(!state.is_busy(MENU_END_GRACE_MS));
    }
}
