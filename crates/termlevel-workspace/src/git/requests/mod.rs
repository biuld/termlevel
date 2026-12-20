//! View-owned Git reads backed by bounded FIFO admission and isolated blocking work.
use super::*;
use crate::admission::{Permit, Pool};
use std::{
    cell::RefCell,
    collections::HashMap,
    future::Future,
    pin::Pin,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    task::{Context, Poll, Waker},
};

const READERS: usize = 4;
static NEXT: AtomicU32 = AtomicU32::new(1);
static OWNERS: OnceLock<Mutex<HashMap<u32, Arc<Owner>>>> = OnceLock::new();
static POOL: Pool = Pool::new(READERS);

pub(crate) fn diagnostics() -> (u32, (u32, u32)) {
    let leases = OWNERS.get().map_or(0, |map| lock_unpoison(map).len()) as u32;
    (leases, POOL.stats())
}
thread_local! { static EXTERNAL: RefCell<Option<Arc<AtomicBool>>> = const { RefCell::new(None) }; }
thread_local! { static CURRENT: RefCell<Option<Arc<Token>>> = const { RefCell::new(None) }; }

fn owners() -> &'static Mutex<HashMap<u32, Arc<Owner>>> {
    OWNERS.get_or_init(Default::default)
}

fn lock_unpoison<'a, T>(mutex: &'a Mutex<T>) -> std::sync::MutexGuard<'a, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Default)]
pub(super) struct Owner {
    jobs: Mutex<HashMap<&'static str, Arc<Token>>>,
    pub graph: Mutex<super::graph::HistoryGraph>,
    pub branches: Mutex<Option<super::refs::BranchSnapshot>>,
}

// Move large caches off the caller thread on drop so closing a view never blocks
// freeing tens of thousands of refs.
type Retired = Box<dyn Send>;
static RETIRED: OnceLock<std::sync::mpsc::Sender<Retired>> = OnceLock::new();
pub(crate) fn release(value: impl Send + 'static) {
    let sender = RETIRED.get_or_init(|| {
        let (sender, receiver) = std::sync::mpsc::channel();
        std::thread::Builder::new()
            .name("git-cache-release".into())
            .spawn(move || {
                for retired in receiver {
                    drop(retired);
                }
            })
            .expect("Git cache cleanup thread");
        sender
    });
    let _ = sender.send(Box::new(value));
}

impl Drop for Owner {
    fn drop(&mut self) {
        let graph = std::mem::take(
            self.graph
                .get_mut()
                .unwrap_or_else(|error| error.into_inner()),
        );
        let branches = self
            .branches
            .get_mut()
            .unwrap_or_else(|error| error.into_inner())
            .take();
        if !graph.loaded.is_empty() || branches.is_some() {
            release((graph, branches));
        }
    }
}

struct Token {
    id: u32,
    cancelled: AtomicBool,
    waiter: Mutex<Option<Waker>>,
}

impl Token {
    fn cancel(&self) {
        self.cancelled.store(true, Ordering::Relaxed);
        if let Some(waker) = lock_unpoison(&self.waiter).take() {
            waker.wake();
        }
    }

    fn check(&self) -> Result<(), String> {
        if self.cancelled.load(Ordering::Relaxed) {
            Err("Git query cancelled.".into())
        } else {
            Ok(())
        }
    }
}

/// Read leases are independent of session/process lifetime and Git mutations.
pub struct GitQueries;

impl GitQueries {
    /// Creates an independent view-owned read lease.
    pub fn open() -> u32 {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        lock_unpoison(owners()).insert(id, Arc::new(Owner::default()));
        id
    }

    /// Cancels all reads owned by a view; the lease can be reused for another repository.
    pub fn cancel(id: u32) {
        if let Some(owner) = lock_unpoison(owners()).get(&id).cloned() {
            cancel_owner(&owner);
        }
    }

    /// Cancels one superseded selection without interrupting the other reads.
    pub fn cancel_read(id: u32, channel: String) {
        if let Some(owner) = lock_unpoison(owners()).get(&id).cloned()
            && let Some(token) = lock_unpoison(&owner.jobs).remove(channel.as_str())
        {
            token.cancel();
        }
    }

    /// Cancels reads and releases cached history/refs on unmount.
    pub fn close(id: u32) {
        if let Some(owner) = lock_unpoison(owners()).remove(&id) {
            cancel_owner(&owner);
        }
    }
}

fn cancel_owner(owner: &Owner) {
    let tokens: Vec<_> = lock_unpoison(&owner.jobs)
        .drain()
        .map(|(_, token)| token)
        .collect();
    for token in tokens {
        token.cancel();
    }
}

struct Admission(Arc<Token>);

impl Future for Admission {
    type Output = Result<Permit, String>;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let wid = u64::from(self.0.id);
        // Register before checking cancellation so a concurrent cancel cannot miss us.
        *lock_unpoison(&self.0.waiter) = Some(cx.waker().clone());
        if let Err(error) = self.0.check() {
            POOL.remove_waiter(wid);
            return Poll::Ready(Err(error));
        }
        if POOL.try_acquire_or_queue(wid, cx.waker()) {
            Poll::Ready(Ok(Permit::new(&POOL)))
        } else {
            Poll::Pending
        }
    }
}

impl Drop for Admission {
    fn drop(&mut self) {
        POOL.remove_waiter(u64::from(self.0.id));
    }
}

struct Job {
    owner: Arc<Owner>,
    channel: &'static str,
    token: Arc<Token>,
}

impl Drop for Job {
    fn drop(&mut self) {
        self.token.cancel();
        let mut jobs = lock_unpoison(&self.owner.jobs);
        if jobs
            .get(self.channel)
            .is_some_and(|next| Arc::ptr_eq(next, &self.token))
        {
            jobs.remove(self.channel);
        }
    }
}

struct Current(Option<Arc<Token>>);
impl Drop for Current {
    fn drop(&mut self) {
        CURRENT.with(|current| current.replace(self.0.take()));
    }
}

pub(super) async fn run<R: Send + 'static>(
    id: u32,
    channel: &'static str,
    f: impl FnOnce(&Owner) -> R + Send + 'static,
) -> Result<R, String> {
    let owner = lock_unpoison(owners())
        .get(&id)
        .cloned()
        .ok_or("Git view closed.")?;
    let token = Arc::new(Token {
        id: NEXT.fetch_add(1, Ordering::Relaxed),
        cancelled: AtomicBool::new(false),
        waiter: Mutex::new(None),
    });
    if let Some(previous) = lock_unpoison(&owner.jobs).insert(channel, token.clone()) {
        previous.cancel();
    }
    let _job = Job {
        owner: owner.clone(),
        channel,
        token: token.clone(),
    };
    let permit = Admission(token.clone()).await?;
    crate::runtime::spawn_blocking(move || {
        let _permit = permit;
        let _current = Current(CURRENT.with(|current| current.replace(Some(token.clone()))));
        token.check()?;
        let result = f(&owner);
        token.check()?;
        Ok(result)
    })
    .await
    .map_err(|_| "Git read task failed.".to_string())?
}

pub(crate) fn check() -> Result<(), String> {
    if EXTERNAL.with(|current| {
        current
            .borrow()
            .as_ref()
            .is_some_and(|cancel| cancel.load(Ordering::Relaxed))
    }) {
        return Err("Git query cancelled.".into());
    }
    CURRENT.with(|current| {
        current
            .borrow()
            .as_ref()
            .map_or(Ok(()), |token| token.check())
    })
}

/// Version initialization must not cache a cancelled caller's error in OnceLock.
pub(super) fn uncancelled<R>(f: impl FnOnce() -> R) -> R {
    let _current = Current(CURRENT.with(|current| current.replace(None)));
    cancellable(Arc::new(AtomicBool::new(false)), f)
}

/// Captures the active read cancellation token so scoped helper threads share
/// the exact same cancellation checks and child-process termination.
#[derive(Clone)]
pub(super) struct CancelContext {
    token: Option<Arc<Token>>,
    external: Option<Arc<AtomicBool>>,
}

impl CancelContext {
    pub(super) fn capture() -> Self {
        Self {
            token: CURRENT.with(|current| current.borrow().clone()),
            external: EXTERNAL.with(|current| current.borrow().clone()),
        }
    }

    pub(super) fn run<R>(&self, f: impl FnOnce() -> R) -> R {
        struct RestoreExternal(Option<Arc<AtomicBool>>);
        impl Drop for RestoreExternal {
            fn drop(&mut self) {
                EXTERNAL.with(|slot| slot.replace(self.0.take()));
            }
        }
        let _cur = Current(CURRENT.with(|slot| slot.replace(self.token.clone())));
        let _ext = RestoreExternal(EXTERNAL.with(|slot| slot.replace(self.external.clone())));
        f()
    }
}

/// The catalog has its own bounded worker, but uses the same process cancellation checks.
pub(crate) fn cancellable<R>(cancel: Arc<AtomicBool>, f: impl FnOnce() -> R) -> R {
    struct Restore(Option<Arc<AtomicBool>>);
    impl Drop for Restore {
        fn drop(&mut self) {
            EXTERNAL.with(|slot| slot.replace(self.0.take()));
        }
    }
    let _restore = Restore(EXTERNAL.with(|slot| slot.replace(Some(cancel))));
    f()
}

#[cfg(test)]
mod tests;
