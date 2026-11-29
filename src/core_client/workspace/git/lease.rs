//! Per-lease cancellation ordering for `GitService` RPCs.
//!
//! Fire-and-forget `cancel_lease` / `cancel_read` RPCs record a synchronous
//! barrier on the local lease entry before returning to JS. Any subsequent read
//! on the same lease (or channel) awaits that barrier before sending its gRPC
//! request so a delayed cancel can never overtake and abort a newer read on
//! `termleveld`.

use crate::core_client::{
    host_client, normalize_host_id,
    timeout::{CONTROL_RPC_TIMEOUT, block_on_opt},
    transport::git_client,
};
use std::{
    collections::HashMap,
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicU32, Ordering},
    },
};
use termlevel_protocol::pb::{GitCancelReadRequest, GitOpenLeaseRequest, U32Value};
use tokio::sync::watch;

pub(super) type BarrierRx = watch::Receiver<bool>;

struct LeaseBinding {
    host_id: String,
    remote_id: u32,
    lease_barrier: Option<BarrierRx>,
    channel_barriers: HashMap<String, BarrierRx>,
}

static NEXT_LOCAL_LEASE: AtomicU32 = AtomicU32::new(1);
static LEASE_HOSTS: OnceLock<Mutex<HashMap<u32, LeaseBinding>>> = OnceLock::new();

fn lease_table() -> &'static Mutex<HashMap<u32, LeaseBinding>> {
    LEASE_HOSTS.get_or_init(Default::default)
}

pub(super) async fn await_barriers(barriers: Vec<BarrierRx>) {
    for mut rx in barriers {
        if !*rx.borrow() {
            let _ = rx.wait_for(|done| *done).await;
        }
    }
}

pub(super) fn resolve_read(owner: u32, channel: &str) -> (Option<String>, u32, Vec<BarrierRx>) {
    if owner == 0 {
        return (None, 0, Vec::new());
    }
    let mut guard = lease_table().lock().unwrap_or_else(|e| e.into_inner());
    match guard.get_mut(&owner) {
        Some(binding) => {
            let mut barriers = Vec::new();
            if let Some(rx) = &binding.lease_barrier {
                if *rx.borrow() {
                    binding.lease_barrier = None;
                } else {
                    barriers.push(rx.clone());
                }
            }
            if let Some(rx) = binding.channel_barriers.get(channel) {
                if *rx.borrow() {
                    binding.channel_barriers.remove(channel);
                } else {
                    barriers.push(rx.clone());
                }
            }
            (Some(binding.host_id.clone()), binding.remote_id, barriers)
        }
        None => (None, owner, Vec::new()),
    }
}

fn register_lease_cancel(
    id: u32,
) -> (
    Option<String>,
    u32,
    Option<watch::Sender<bool>>,
    Option<BarrierRx>,
) {
    if id == 0 {
        return (None, 0, None, None);
    }
    let mut guard = lease_table().lock().unwrap_or_else(|e| e.into_inner());
    match guard.get_mut(&id) {
        Some(binding) => {
            let (tx, rx) = watch::channel(false);
            let prev = binding.lease_barrier.replace(rx);
            (
                Some(binding.host_id.clone()),
                binding.remote_id,
                Some(tx),
                prev,
            )
        }
        None => (None, id, None, None),
    }
}

fn register_channel_cancel(
    id: u32,
    channel: &str,
) -> (
    Option<String>,
    u32,
    Option<watch::Sender<bool>>,
    Option<BarrierRx>,
) {
    if id == 0 {
        return (None, 0, None, None);
    }
    let mut guard = lease_table().lock().unwrap_or_else(|e| e.into_inner());
    match guard.get_mut(&id) {
        Some(binding) => {
            let (tx, rx) = watch::channel(false);
            let prev = binding.channel_barriers.insert(channel.to_owned(), rx);
            (
                Some(binding.host_id.clone()),
                binding.remote_id,
                Some(tx),
                prev,
            )
        }
        None => (None, id, None, None),
    }
}

pub(crate) fn open_lease(host_id: Option<String>) -> u32 {
    let key = normalize_host_id(host_id.as_deref()).to_owned();
    let Ok(cli) = host_client(Some(&key)) else {
        return 0;
    };
    let Ok((ch, client_id)) = cli.workspace_channel() else {
        return 0;
    };
    let remote_id = block_on_opt(cli.runtime(), CONTROL_RPC_TIMEOUT, async move {
        git_client(ch)
            .open_lease(GitOpenLeaseRequest { client_id })
            .await
            .map(|r| r.into_inner().value)
            .unwrap_or(0)
    })
    .unwrap_or(0);
    if remote_id == 0 {
        return 0;
    }
    let local_id = NEXT_LOCAL_LEASE.fetch_add(1, Ordering::Relaxed);
    lease_table()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(
            local_id,
            LeaseBinding {
                host_id: key,
                remote_id,
                lease_barrier: None,
                channel_barriers: HashMap::new(),
            },
        );
    local_id
}

pub(crate) fn cancel_lease(id: u32) {
    let (host_id, remote_id, tx, prev) = register_lease_cancel(id);
    let Ok(cli) = host_client(host_id.as_deref()) else {
        if let Some(tx) = tx {
            let _ = tx.send(true);
        }
        return;
    };
    let Ok((ch, _)) = cli.workspace_channel() else {
        if let Some(tx) = tx {
            let _ = tx.send(true);
        }
        return;
    };
    cli.runtime().spawn(async move {
        let _ = tokio::time::timeout(
            CONTROL_RPC_TIMEOUT,
            git_client(ch).cancel_lease(U32Value { value: remote_id }),
        )
        .await;
        if let Some(prev) = prev {
            await_barriers(vec![prev]).await;
        }
        if let Some(tx) = tx {
            let _ = tx.send(true);
        }
    });
}

pub(crate) fn cancel_read(id: u32, channel: String) {
    let (host_id, remote_id, tx, prev) = register_channel_cancel(id, &channel);
    let Ok(cli) = host_client(host_id.as_deref()) else {
        if let Some(tx) = tx {
            let _ = tx.send(true);
        }
        return;
    };
    let Ok((ch, _)) = cli.workspace_channel() else {
        if let Some(tx) = tx {
            let _ = tx.send(true);
        }
        return;
    };
    cli.runtime().spawn(async move {
        let _ = tokio::time::timeout(
            CONTROL_RPC_TIMEOUT,
            git_client(ch).cancel_read(GitCancelReadRequest {
                owner: remote_id,
                channel,
            }),
        )
        .await;
        if let Some(prev) = prev {
            await_barriers(vec![prev]).await;
        }
        if let Some(tx) = tx {
            let _ = tx.send(true);
        }
    });
}

pub(crate) fn close_lease(id: u32) {
    let binding = lease_table()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id);
    let (host_id, remote_id) = match binding {
        Some(b) => (Some(b.host_id), b.remote_id),
        None => (None, id),
    };
    let Ok(cli) = host_client(host_id.as_deref()) else {
        return;
    };
    let Ok((ch, _)) = cli.workspace_channel() else {
        return;
    };
    cli.runtime().spawn(async move {
        let _ = tokio::time::timeout(
            CONTROL_RPC_TIMEOUT,
            git_client(ch).close_lease(U32Value { value: remote_id }),
        )
        .await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn insert_test_lease() -> u32 {
        let local_id = NEXT_LOCAL_LEASE.fetch_add(1, Ordering::Relaxed);
        lease_table()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                local_id,
                LeaseBinding {
                    host_id: "local".to_owned(),
                    remote_id: local_id,
                    lease_barrier: None,
                    channel_barriers: HashMap::new(),
                },
            );
        local_id
    }

    #[test]
    fn channel_cancel_blocks_only_same_channel_until_completed() {
        let id = insert_test_lease();
        let (_, _, tx, prev) = register_channel_cancel(id, "commit");
        assert!(prev.is_none());
        let tx = tx.expect("barrier sender");

        let (_, _, commit_barriers) = resolve_read(id, "commit");
        let (_, _, log_barriers) = resolve_read(id, "log");
        assert_eq!(commit_barriers.len(), 1);
        assert!(log_barriers.is_empty());

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async move {
            let mut wait = Box::pin(await_barriers(commit_barriers));
            assert!(
                tokio::time::timeout(std::time::Duration::from_millis(15), &mut wait)
                    .await
                    .is_err(),
                "subsequent commit read must wait for in-flight channel cancel"
            );
            let _ = tx.send(true);
            wait.await;
        });

        let (_, _, after_barriers) = resolve_read(id, "commit");
        assert!(after_barriers.is_empty());
        lease_table().lock().unwrap().remove(&id);
    }

    #[test]
    fn lease_cancel_blocks_every_channel_until_completed() {
        let id = insert_test_lease();
        let (_, _, tx, prev) = register_lease_cancel(id);
        assert!(prev.is_none());
        let tx = tx.expect("barrier sender");

        let (_, _, status_barriers) = resolve_read(id, "status");
        let (_, _, commit_barriers) = resolve_read(id, "commit");
        assert_eq!(status_barriers.len(), 1);
        assert_eq!(commit_barriers.len(), 1);

        let _ = tx.send(true);
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async move {
            await_barriers(status_barriers).await;
            await_barriers(commit_barriers).await;
        });

        let (_, _, after_barriers) = resolve_read(id, "status");
        assert!(after_barriers.is_empty());
        lease_table().lock().unwrap().remove(&id);
    }
}
