//! Bounded synchronous RPC helpers so stalled remote SSH tunnels cannot freeze
//! the UI engine thread indefinitely.

use std::{future::Future, time::Duration};
use tokio::runtime::Runtime;

/// Interactive input-adjacent RPCs (mouse reporting, drag-drop negotiation).
pub(crate) const INTERACTIVE_RPC_TIMEOUT: Duration = Duration::from_millis(800);
/// Selection copy, quick search/focus clear, and debug probes.
pub(crate) const SELECTION_RPC_TIMEOUT: Duration = Duration::from_secs(2);
/// Bounded terminal search and output search requests.
pub(crate) const SEARCH_RPC_TIMEOUT: Duration = Duration::from_secs(5);
/// Control-plane session, group, notification, and workspace lease/discovery RPCs.
pub(crate) const CONTROL_RPC_TIMEOUT: Duration = Duration::from_secs(5);

/// Runs `fut` on `runtime` up to `timeout`, returning `None` if it times out.
pub(crate) fn block_on_opt<F, T>(runtime: &Runtime, timeout: Duration, fut: F) -> Option<T>
where
    F: Future<Output = T>,
{
    runtime
        .block_on(async move { tokio::time::timeout(timeout, fut).await })
        .ok()
}

/// Runs a fallible future on `runtime` up to `timeout`, mapping expiry to an error string.
pub(crate) fn block_on_result<F, T>(
    runtime: &Runtime,
    timeout: Duration,
    fut: F,
) -> Result<T, String>
where
    F: Future<Output = Result<T, String>>,
{
    runtime
        .block_on(async move { tokio::time::timeout(timeout, fut).await })
        .map_err(|_| "Daemon RPC timed out.".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core_client::shared_runtime;

    #[test]
    fn block_on_helpers_return_fast_values_and_expire_stalled_futures() {
        let rt = shared_runtime();

        assert_eq!(
            block_on_opt(rt, Duration::from_millis(200), async { 42 }),
            Some(42)
        );
        assert_eq!(
            block_on_result(rt, Duration::from_millis(200), async {
                Ok::<_, String>("ok".to_owned())
            }),
            Ok("ok".to_owned())
        );

        let expired_opt: Option<u32> =
            block_on_opt(rt, Duration::from_millis(25), std::future::pending());
        assert_eq!(expired_opt, None);

        let expired_res: Result<u32, String> =
            block_on_result(rt, Duration::from_millis(25), std::future::pending());
        assert!(expired_res.is_err());
        assert!(expired_res.unwrap_err().contains("timed out"));
    }
}
