//! Unit tests for `WatchQueue` / `WatchHub` and multi-client integration tests
//! for the `watch::daemon` Watch resource and remote notification aggregation.

use super::{SetBuffer, WatchHub, WatchQueue, daemon};
use crate::core_client::{
    qualify_session_id, registry, shared_runtime, split_session_id, tests::IsolatedDaemon,
};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};

#[test]
fn watch_queue_coalesces_duplicates_and_wakes_waiter_on_close() {
    shared_runtime().block_on(async {
        let queue = Arc::new(WatchQueue::<SetBuffer>::default());
        queue.update(|buf| buf.extend(["b".into(), "a".into(), "b".into()]));
        let first = tokio::time::timeout(Duration::from_secs(1), queue.next())
            .await
            .expect("immediate batch");
        assert_eq!(first, vec!["a", "b"]);

        let closer = Arc::clone(&queue);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(20)).await;
            closer.close();
        });
        let closed = tokio::time::timeout(Duration::from_secs(1), queue.next())
            .await
            .expect("close wakes waiter");
        assert!(closed.is_empty());
    });
}

#[test]
fn watch_hub_fans_out_independently_and_isolates_closed_subscribers() {
    shared_runtime().block_on(async {
        let hub = WatchHub::<SetBuffer>::default();
        let a = hub.open();
        let b = hub.open();
        hub.broadcast(|buf| buf.extend(["x".into()]));
        hub.close(b);
        hub.broadcast(|buf| buf.extend(["y".into()]));

        assert_eq!(hub.next(a).await, vec!["x", "y"]);
        assert!(hub.next(b).await.is_empty());
        hub.close(a);
        assert!(hub.next(a).await.is_empty());
    });
}

async fn wait_watch_until(
    watch_id: u32,
    timeout: Duration,
    mut predicate: impl FnMut(&daemon::SyncBatch) -> bool,
) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        match tokio::time::timeout(remaining, daemon::next(watch_id)).await {
            Ok(batch) => {
                if predicate(&batch) {
                    return true;
                }
            }
            Err(_) => return false,
        }
    }
    false
}

#[test]
fn daemon_watch_pushes_cross_client_group_session_and_remote_notification_events() {
    let isolated = IsolatedDaemon::spawn("tl-sync-watch");
    let host_a = format!("test-sync-a-{}", std::process::id());
    let host_b = format!("test-sync-b-{}", std::process::id());
    isolated.register_proxy(&host_a);
    isolated.register_proxy(&host_b);

    shared_runtime()
        .block_on(registry::connect_host(host_a.clone()))
        .expect("connect client A");
    shared_runtime()
        .block_on(registry::connect_host(host_b.clone()))
        .expect("connect client B");

    let cli_a = registry::host_client(Some(&host_a)).expect("client A");
    let cli_b = registry::host_client(Some(&host_b)).expect("client B");

    let watch_id = daemon::open();

    // 1. Client A upserts a group -> watch emits groups_changed for client B.
    let tmp_dir = isolated.tmp().to_string_lossy().into_owned();
    cli_a.upsert_group(
        "rg-sync".into(),
        "Sync Group".into(),
        tmp_dir.clone(),
        "green".into(),
    );
    assert!(
        shared_runtime().block_on(wait_watch_until(watch_id, Duration::from_secs(3), |b| {
            b.groups_changed.iter().any(|h| h == &host_b)
                && cli_b.cached_groups().iter().any(|g| g.id == "rg-sync")
        })),
        "expected groups_changed for host B after group upsert"
    );

    // 2. Client A opens a session in rg-sync -> watch emits sessions_upserted for client B.
    let opened = cli_a
        .open_session(termlevel_protocol::pb::SessionOpenRequest {
            cwd: tmp_dir,
            shell: Some("/bin/sh".into()),
            group_id: Some("rg-sync".into()),
            ..Default::default()
        })
        .expect("open session on client A");
    let (_, raw_id) = split_session_id(&opened.id);
    let qualified_b = qualify_session_id(&host_b, raw_id);
    assert!(
        shared_runtime().block_on(wait_watch_until(watch_id, Duration::from_secs(3), |b| {
            b.sessions_upserted
                .iter()
                .any(|s| s.id == qualified_b && s.group_id.as_deref() == Some("rg-sync"))
        })),
        "expected sessions_upserted for newly opened session in rg-sync on client B"
    );

    // 3. Client A unassigns the session from rg-sync -> watch emits sessions_upserted with group_id=None.
    cli_a.set_session_group(raw_id.to_owned(), None);
    assert!(
        shared_runtime().block_on(wait_watch_until(watch_id, Duration::from_secs(3), |b| {
            b.sessions_upserted
                .iter()
                .any(|s| s.id == qualified_b && s.group_id.is_none())
        })),
        "expected sessions_upserted with group_id=None after set_session_group"
    );

    // 4. Client A reports a notification on the remote daemon -> watch emits notifications_changed
    //    and client B's notification cache exposes it with a host-qualified ID.
    let notice_rev_before = daemon::notifications_revision();
    cli_a.notifications_report("info", "Remote build done".into(), "All green".into());
    assert!(
        shared_runtime().block_on(wait_watch_until(watch_id, Duration::from_secs(3), |b| {
            b.notifications_changed
                && cli_b.notifications_list().iter().any(|n| {
                    n.title == "Remote build done" && n.id.starts_with(&format!("{host_b}::"))
                })
        })),
        "expected notifications_changed with qualified remote notice on client B"
    );
    assert!(daemon::notifications_revision() > notice_rev_before);

    // 5. Client A closes the session -> watch emits sessions_removed for client B even without a mounted handle.
    cli_a.close_session(raw_id.to_owned());
    assert!(
        shared_runtime().block_on(wait_watch_until(watch_id, Duration::from_secs(3), |b| {
            b.sessions_removed.iter().any(|id| id == &qualified_b)
        })),
        "expected sessions_removed for unmounted session on client B"
    );

    // 6. Client A removes the group -> watch emits groups_changed and client B's cache becomes empty.
    cli_a.remove_group("rg-sync".into());
    assert!(
        shared_runtime().block_on(wait_watch_until(watch_id, Duration::from_secs(3), |b| {
            b.groups_changed.iter().any(|h| h == &host_b) && cli_b.cached_groups().is_empty()
        })),
        "expected groups_changed with empty cached_groups on client B after remove_group"
    );

    // 7. Closing the watch wakes any pending waiter immediately with an empty batch.
    daemon::close(watch_id);
    let closed_batch = shared_runtime().block_on(daemon::next(watch_id));
    assert!(closed_batch.hosts_changed.is_empty());
    assert!(closed_batch.groups_changed.is_empty());
    assert!(closed_batch.sessions_removed.is_empty());
    assert!(closed_batch.sessions_upserted.is_empty());
    assert!(!closed_batch.notifications_changed);

    registry::disconnect_host(&host_a).expect("disconnect A");
    registry::disconnect_host(&host_b).expect("disconnect B");
    let _ = registry::remove_host(&host_a);
    let _ = registry::remove_host(&host_b);
}
