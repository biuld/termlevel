//! Cross-host runtime policy store and connection-time synchronization.
//!
//! Global runtime policies (`clipboard_read`, `scrollback`) live here as a
//! single source of truth. Changing a policy updates every currently connected
//! daemon and stores the active value so any host that connects or reconnects
//! later receives the exact same policy automatically.

use crate::core_client::{connected_clients, transport};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use termlevel_protocol::pb::{ClipboardPolicy, ScrollbackValue};
use tonic::transport::Channel;

static CLIPBOARD_READ: AtomicBool = AtomicBool::new(false);
static SCROLLBACK_SET: AtomicBool = AtomicBool::new(false);
static SCROLLBACK_LINES: AtomicU64 = AtomicU64::new(0);

/// Sets whether terminal programs may read the system clipboard via OSC 52,
/// updating both the local clipboard guard and every connected daemon.
pub(crate) fn set_clipboard_read(allow: bool) {
    CLIPBOARD_READ.store(allow, Ordering::Release);
    crate::clipboard::allow_read(allow);
    for cli in connected_clients() {
        cli.set_clipboard_read(allow);
    }
}

/// Returns the active OSC 52 clipboard read policy.
pub(crate) fn clipboard_read_allowed() -> bool {
    CLIPBOARD_READ.load(Ordering::Acquire)
}

/// Sets the scrollback limit across all currently connected daemons and records
/// it for future host connections and reconnects.
pub(crate) fn set_scrollback(lines: u64) {
    SCROLLBACK_LINES.store(lines, Ordering::Release);
    SCROLLBACK_SET.store(true, Ordering::Release);
    for cli in connected_clients() {
        cli.set_scrollback(lines);
    }
}

/// Returns the explicitly configured scrollback limit, if any.
pub(crate) fn configured_scrollback() -> Option<u64> {
    SCROLLBACK_SET
        .load(Ordering::Acquire)
        .then(|| SCROLLBACK_LINES.load(Ordering::Acquire))
}

/// Applies all active global policies to a newly established or reconnected
/// daemon channel so late-connecting remote hosts never drift from UI settings.
pub(crate) async fn apply_to_channel(channel: Channel) {
    let allow_read = clipboard_read_allowed();
    let _ = transport::daemon_client(channel.clone())
        .set_clipboard_read(ClipboardPolicy { allow_read })
        .await;
    if let Some(lines) = configured_scrollback() {
        let _ = transport::daemon_client(channel)
            .set_scrollback(ScrollbackValue { lines })
            .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn policy_store_tracks_clipboard_and_scrollback_values() {
        let prev_clip = clipboard_read_allowed();
        let prev_set = SCROLLBACK_SET.load(Ordering::Acquire);
        let prev_lines = SCROLLBACK_LINES.load(Ordering::Acquire);

        CLIPBOARD_READ.store(true, Ordering::Release);
        assert!(clipboard_read_allowed());
        CLIPBOARD_READ.store(false, Ordering::Release);
        assert!(!clipboard_read_allowed());

        SCROLLBACK_LINES.store(25_000, Ordering::Release);
        SCROLLBACK_SET.store(true, Ordering::Release);
        assert_eq!(configured_scrollback(), Some(25_000));

        // Restore prior process-wide test state.
        CLIPBOARD_READ.store(prev_clip, Ordering::Release);
        SCROLLBACK_LINES.store(prev_lines, Ordering::Release);
        SCROLLBACK_SET.store(prev_set, Ordering::Release);
    }

    #[test]
    fn late_connecting_remote_host_receives_active_policies() {
        use crate::core_client::{registry, shared_runtime, tests::IsolatedDaemon};

        let prev_clip = clipboard_read_allowed();
        let prev_set = SCROLLBACK_SET.load(Ordering::Acquire);
        let prev_lines = SCROLLBACK_LINES.load(Ordering::Acquire);

        let daemon = IsolatedDaemon::spawn("tl-policy-sync");
        let host_id = format!("test-policy-{}", std::process::id());
        daemon.register_proxy(&host_id);

        // Configure policies BEFORE the remote host connects.
        CLIPBOARD_READ.store(true, Ordering::Release);
        SCROLLBACK_LINES.store(17_000, Ordering::Release);
        SCROLLBACK_SET.store(true, Ordering::Release);

        let status = shared_runtime()
            .block_on(registry::connect_host(host_id.clone()))
            .expect("connect test proxy host");
        assert_eq!(status.state, "connected");

        let cli = registry::host_client(Some(&host_id)).expect("host client");
        let ch = cli.live_channel().expect("live channel");
        let scrollback = shared_runtime().block_on(async move {
            transport::daemon_client(ch)
                .get_scrollback(termlevel_protocol::pb::Empty {})
                .await
                .expect("get_scrollback")
                .into_inner()
                .lines
        });
        assert_eq!(scrollback, 17_000);

        registry::disconnect_host(&host_id).expect("disconnect");
        let _ = registry::remove_host(&host_id);

        // Restore prior process-wide test state.
        CLIPBOARD_READ.store(prev_clip, Ordering::Release);
        SCROLLBACK_LINES.store(prev_lines, Ordering::Release);
        SCROLLBACK_SET.store(prev_set, Ordering::Release);
    }
}
