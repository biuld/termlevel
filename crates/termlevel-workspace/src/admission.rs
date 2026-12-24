//! Shared async FIFO admission pool for bounded background work.
//!
//! Queued callers yield on the engine thread without consuming a blocking-pool
//! thread, and releasing a permit wakes only the next queued waiter in FIFO order.

use std::{
    collections::VecDeque,
    future::Future,
    pin::Pin,
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
    task::{Context, Poll, Waker},
};

static NEXT_WAITER: AtomicU64 = AtomicU64::new(1);

struct State {
    active: usize,
    waiting: VecDeque<(u64, Waker)>,
    /// Waiter IDs popped and woken by `release()` that have not polled yet.
    /// If one is cancelled/dropped before acquiring, `remove_waiter` forwards
    /// its wakeup to the next queued waiter so permits are never stranded.
    notified: Vec<u64>,
}

pub(crate) struct Pool {
    limit: usize,
    state: Mutex<State>,
}

impl Pool {
    pub(crate) const fn new(limit: usize) -> Self {
        Self {
            limit,
            state: Mutex::new(State {
                active: 0,
                waiting: VecDeque::new(),
                notified: Vec::new(),
            }),
        }
    }

    pub(crate) fn acquire(&'static self) -> Acquire {
        Acquire {
            pool: self,
            id: NEXT_WAITER.fetch_add(1, Ordering::Relaxed),
            queued: false,
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) fn try_acquire_or_queue(&self, id: u64, waker: &Waker) -> bool {
        let mut state = self.lock();
        let was_notified = if let Some(pos) = state.notified.iter().position(|&wid| wid == id) {
            state.notified.swap_remove(pos);
            true
        } else {
            false
        };
        if state.active < self.limit {
            state.waiting.retain(|(wid, _)| *wid != id);
            state.active += 1;
            return true;
        }
        if let Some((_, existing)) = state.waiting.iter_mut().find(|(wid, _)| *wid == id) {
            existing.clone_from(waker);
        } else if was_notified {
            state.waiting.push_front((id, waker.clone()));
        } else {
            state.waiting.push_back((id, waker.clone()));
        }
        false
    }

    pub(crate) fn remove_waiter(&self, id: u64) {
        let next = {
            let mut state = self.lock();
            state.waiting.retain(|(wid, _)| *wid != id);
            let was_notified = if let Some(pos) = state.notified.iter().position(|&wid| wid == id) {
                state.notified.swap_remove(pos);
                true
            } else {
                false
            };
            if was_notified && state.active < self.limit {
                state.waiting.pop_front().map(|(nid, waker)| {
                    state.notified.push(nid);
                    waker
                })
            } else {
                None
            }
        };
        if let Some(waker) = next {
            waker.wake();
        }
    }

    pub(crate) fn release(&self) {
        let next = {
            let mut state = self.lock();
            state.active = state.active.saturating_sub(1);
            state.waiting.pop_front().map(|(id, waker)| {
                state.notified.push(id);
                waker
            })
        };
        if let Some(waker) = next {
            waker.wake();
        }
    }

    pub(crate) fn stats(&self) -> (u32, u32) {
        let state = self.lock();
        (state.active as u32, state.waiting.len() as u32)
    }
}

pub(crate) struct Permit {
    pool: &'static Pool,
}

impl Permit {
    pub(crate) fn new(pool: &'static Pool) -> Self {
        Self { pool }
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        self.pool.release();
    }
}

pub(crate) struct Acquire {
    pool: &'static Pool,
    id: u64,
    queued: bool,
}

impl Future for Acquire {
    type Output = Permit;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        if self.pool.try_acquire_or_queue(self.id, cx.waker()) {
            self.queued = false;
            Poll::Ready(Permit { pool: self.pool })
        } else {
            self.queued = true;
            Poll::Pending
        }
    }
}

impl Drop for Acquire {
    fn drop(&mut self) {
        if self.queued {
            self.pool.remove_waiter(self.id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, atomic::AtomicUsize};
    use std::task::Wake;

    struct CountWaker(AtomicUsize);
    impl Wake for CountWaker {
        fn wake(self: Arc<Self>) {
            self.0.fetch_add(1, Ordering::Relaxed);
        }
        fn wake_by_ref(self: &Arc<Self>) {
            self.0.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn counting_waker() -> (Arc<CountWaker>, Waker) {
        let counter = Arc::new(CountWaker(AtomicUsize::new(0)));
        let waker = Waker::from(Arc::clone(&counter));
        (counter, waker)
    }

    #[test]
    fn cancelled_notified_waiter_forwards_wakeup_to_next_waiter() {
        static TEST_POOL: Pool = Pool::new(1);

        let (c0, w0) = counting_waker();
        let mut cx0 = Context::from_waker(&w0);
        let mut f0 = std::pin::pin!(TEST_POOL.acquire());
        let Poll::Ready(p0) = f0.as_mut().poll(&mut cx0) else {
            panic!("first acquire should succeed immediately");
        };
        assert_eq!(c0.0.load(Ordering::Relaxed), 0);

        let (c1, w1) = counting_waker();
        let mut cx1 = Context::from_waker(&w1);
        let mut f1 = Box::pin(TEST_POOL.acquire());
        assert!(matches!(f1.as_mut().poll(&mut cx1), Poll::Pending));

        let (c2, w2) = counting_waker();
        let mut cx2 = Context::from_waker(&w2);
        let mut f2 = Box::pin(TEST_POOL.acquire());
        assert!(matches!(f2.as_mut().poll(&mut cx2), Poll::Pending));

        let (c3, w3) = counting_waker();
        let mut cx3 = Context::from_waker(&w3);
        let mut f3 = std::pin::pin!(TEST_POOL.acquire());
        assert!(matches!(f3.as_mut().poll(&mut cx3), Poll::Pending));

        // Releasing p0 wakes f1.
        drop(p0);
        assert_eq!(c1.0.load(Ordering::Relaxed), 1);
        assert_eq!(c2.0.load(Ordering::Relaxed), 0);
        assert_eq!(c3.0.load(Ordering::Relaxed), 0);

        // Dropping f1 before it polls must forward the wakeup to f2.
        drop(f1);
        assert_eq!(c2.0.load(Ordering::Relaxed), 1);
        assert_eq!(c3.0.load(Ordering::Relaxed), 0);

        // Dropping f2 before it polls must forward the wakeup to f3.
        drop(f2);
        assert_eq!(c3.0.load(Ordering::Relaxed), 1);

        // f3 can now acquire the permit cleanly.
        let Poll::Ready(p3) = f3.as_mut().poll(&mut cx3) else {
            panic!("f3 should acquire permit after chained cancellations");
        };
        assert_eq!(TEST_POOL.stats(), (1, 0));
        drop(p3);
        assert_eq!(TEST_POOL.stats(), (0, 0));
    }
}
