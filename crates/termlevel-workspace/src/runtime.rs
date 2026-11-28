//! Isolated Tokio runtime for workspace blocking I/O and filesystem watch timers.
//!
//! Running workspace blocking tasks and watch coalescers on a dedicated runtime
//! keeps directory scans, Git subprocesses, and file searches from contending
//! with `termlevel-core` terminal PTY / `WatchViewport` scheduling.

use std::sync::OnceLock;
use tokio::runtime::{Builder, Runtime};

static RUNTIME: OnceLock<Runtime> = OnceLock::new();

#[cfg(unix)]
const TARGET_NOFILE: libc::rlim_t = 8192;

#[cfg(unix)]
pub(crate) fn ensure_nofile_limit() {
    static RAISED: std::sync::Once = std::sync::Once::new();
    RAISED.call_once(|| {
        let mut limit = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        // SAFETY: `limit` is a valid mutable `libc::rlimit` pointer.
        if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
            return;
        }
        let desired = TARGET_NOFILE.min(limit.rlim_max);
        if limit.rlim_cur < desired {
            limit.rlim_cur = desired;
            // SAFETY: `limit` holds a soft limit <= `rlim_max`.
            let _ = unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &limit) };
        }
    });
}

pub(crate) fn runtime() -> &'static Runtime {
    RUNTIME.get_or_init(|| {
        #[cfg(unix)]
        ensure_nofile_limit();
        Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("termlevel-workspace")
            .enable_time()
            .build()
            .expect("create termlevel workspace tokio runtime")
    })
}

pub(crate) async fn spawn_blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, tokio::task::JoinError> {
    runtime().spawn_blocking(work).await
}
