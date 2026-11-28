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
        if state.active < self.limit {
            state.waiting.retain(|(wid, _)| *wid != id);
            state.active += 1;
            return true;
        }
        if let Some((_, existing)) = state.waiting.iter_mut().find(|(wid, _)| *wid == id) {
            existing.clone_from(waker);
        } else {
            state.waiting.push_back((id, waker.clone()));
        }
        false
    }

    pub(crate) fn remove_waiter(&self, id: u64) {
        let mut state = self.lock();
        state.waiting.retain(|(wid, _)| *wid != id);
    }

    pub(crate) fn release(&self) {
        let next = {
            let mut state = self.lock();
            state.active = state.active.saturating_sub(1);
            state.waiting.pop_front().map(|(_, waker)| waker)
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
