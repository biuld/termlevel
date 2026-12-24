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
    transport::{RpcChannel, git_client},
};
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU32, Ordering},
    },
};
use termlevel_protocol::pb::{GitCancelReadRequest, GitOpenLeaseRequest, U32Value};
use tokio::sync::watch;

pub(super) type BarrierRx = watch::Receiver<bool>;

struct LeaseBinding {
    host_id: String,
    remote_id: u32,
    connect_epoch: u64,
    reopen: Arc<tokio::sync::Mutex<()>>,
    lease_barrier: Option<BarrierRx>,
    channel_barriers: HashMap<String, BarrierRx>,
}

pub(super) struct ResolvedRead {
    pub(super) host_id: String,
    pub(super) remote_id: u32,
    pub(super) connect_epoch: u64,
    pub(super) reopen: Arc<tokio::sync::Mutex<()>>,
    pub(super) barriers: Vec<BarrierRx>,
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

pub(super) fn resolve_read(owner: u32, channel: &str) -> Result<ResolvedRead, String> {
    if owner == 0 {
        return Err("Git view closed.".into());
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
            Ok(ResolvedRead {
                host_id: binding.host_id.clone(),
                remote_id: binding.remote_id,
                connect_epoch: binding.connect_epoch,
                reopen: binding.reopen.clone(),
                barriers,
            })
        }
        None => Err("Git view closed.".into()),
    }
}

/// Ensures `owner` has a live remote lease on `conn_epoch`, transparently
/// reopening it once per connection epoch after a daemon reconnect or restart.
pub(super) async fn ensure_remote_owner(
    owner: u32,
    ch: &RpcChannel,
    client_id: Option<String>,
    conn_epoch: u64,
    resolved: &ResolvedRead,
) -> Result<u32, String> {
    if resolved.connect_epoch == conn_epoch && resolved.remote_id != 0 {
        return Ok(resolved.remote_id);
    }
    let _guard = resolved.reopen.lock().await;
    {
        let table = lease_table().lock().unwrap_or_else(|e| e.into_inner());
        let Some(binding) = table.get(&owner) else {
            return Err("Git view closed.".into());
        };
        if binding.connect_epoch == conn_epoch && binding.remote_id != 0 {
            return Ok(binding.remote_id);
        }
    }
    let opened = tokio::time::timeout(
        CONTROL_RPC_TIMEOUT,
        git_client(ch.clone()).open_lease(GitOpenLeaseRequest { client_id }),
    )
    .await
    .map_err(|_| "Timed out reopening Git lease.".to_owned())?
    .map_err(|e| e.message().to_owned())?
    .into_inner()
    .value;
    if opened == 0 {
        return Err("Git service is unavailable.".into());
    }
    let still_open = {
        let mut table = lease_table().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(binding) = table.get_mut(&owner) {
            binding.remote_id = opened;
            binding.connect_epoch = conn_epoch;
            true
        } else {
            false
        }
    };
    if !still_open {
        let ch = ch.clone();
        tokio::spawn(async move {
            let _ = tokio::time::timeout(
                CONTROL_RPC_TIMEOUT,
                git_client(ch).close_lease(U32Value { value: opened }),
            )
            .await;
        });
        return Err("Git view closed.".into());
    }
    Ok(opened)
}

type RegisteredCancel = (String, u32, u64, watch::Sender<bool>, Option<BarrierRx>);

fn register_lease_cancel(id: u32) -> Option<RegisteredCancel> {
    if id == 0 {
        return None;
    }
    let mut guard = lease_table().lock().unwrap_or_else(|e| e.into_inner());
    let binding = guard.get_mut(&id)?;
    let (tx, rx) = watch::channel(false);
    let prev = binding.lease_barrier.replace(rx);
    Some((
        binding.host_id.clone(),
        binding.remote_id,
        binding.connect_epoch,
        tx,
        prev,
    ))
}

fn register_channel_cancel(id: u32, channel: &str) -> Option<RegisteredCancel> {
    if id == 0 {
        return None;
    }
    let mut guard = lease_table().lock().unwrap_or_else(|e| e.into_inner());
    let binding = guard.get_mut(&id)?;
    let (tx, rx) = watch::channel(false);
    let prev = binding.channel_barriers.insert(channel.to_owned(), rx);
    Some((
        binding.host_id.clone(),
        binding.remote_id,
        binding.connect_epoch,
        tx,
        prev,
    ))
}

pub(crate) fn open_lease(host_id: Option<String>) -> u32 {
    let key = normalize_host_id(host_id.as_deref()).to_owned();
    let Ok(cli) = host_client(Some(&key)) else {
        return 0;
    };
    let Ok((ch, client_id, connect_epoch)) = cli.workspace_channel_with_epoch() else {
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
                connect_epoch,
                reopen: Arc::new(tokio::sync::Mutex::new(())),
                lease_barrier: None,
                channel_barriers: HashMap::new(),
            },
        );
    local_id
}

fn finish_cancel_without_rpc(
    cli: &crate::core_client::CoreClient,
    tx: watch::Sender<bool>,
    prev: Option<BarrierRx>,
) {
    if let Some(prev) = prev {
        cli.runtime().spawn(async move {
            await_barriers(vec![prev]).await;
            let _ = tx.send(true);
        });
    } else {
        let _ = tx.send(true);
    }
}

pub(crate) fn cancel_lease(id: u32) {
    let Some((host_id, remote_id, binding_epoch, tx, prev)) = register_lease_cancel(id) else {
        return;
    };
    let Ok(cli) = host_client(Some(&host_id)) else {
        let _ = tx.send(true);
        return;
    };
    let Ok((ch, _, conn_epoch)) = cli.workspace_channel_with_epoch() else {
        finish_cancel_without_rpc(&cli, tx, prev);
        return;
    };
    if binding_epoch != conn_epoch {
        finish_cancel_without_rpc(&cli, tx, prev);
        return;
    }
    cli.runtime().spawn(async move {
        let _ = tokio::time::timeout(
            CONTROL_RPC_TIMEOUT,
            git_client(ch).cancel_lease(U32Value { value: remote_id }),
        )
        .await;
        if let Some(prev) = prev {
            await_barriers(vec![prev]).await;
        }
        let _ = tx.send(true);
    });
}

pub(crate) fn cancel_read(id: u32, channel: String) {
    let Some((host_id, remote_id, binding_epoch, tx, prev)) = register_channel_cancel(id, &channel)
    else {
        return;
    };
    let Ok(cli) = host_client(Some(&host_id)) else {
        let _ = tx.send(true);
        return;
    };
    let Ok((ch, _, conn_epoch)) = cli.workspace_channel_with_epoch() else {
        finish_cancel_without_rpc(&cli, tx, prev);
        return;
    };
    if binding_epoch != conn_epoch {
        finish_cancel_without_rpc(&cli, tx, prev);
        return;
    }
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
        let _ = tx.send(true);
    });
}

pub(crate) fn close_lease(id: u32) {
    if id == 0 {
        return;
    }
    let Some(binding) = lease_table()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id)
    else {
        return;
    };
    let Ok(cli) = host_client(Some(&binding.host_id)) else {
        return;
    };
    let Ok((ch, _, conn_epoch)) = cli.workspace_channel_with_epoch() else {
        return;
    };
    if binding.connect_epoch != conn_epoch {
        return;
    }
    let remote_id = binding.remote_id;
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
                    connect_epoch: 1,
                    reopen: Arc::new(tokio::sync::Mutex::new(())),
                    lease_barrier: None,
                    channel_barriers: HashMap::new(),
                },
            );
        local_id
    }

    #[test]
    fn zero_or_unknown_lease_returns_closed_error() {
        assert_eq!(
            resolve_read(0, "status").err().as_deref(),
            Some("Git view closed.")
        );
        assert_eq!(
            resolve_read(u32::MAX, "status").err().as_deref(),
            Some("Git view closed.")
        );
    }

    #[test]
    fn channel_cancel_blocks_only_same_channel_until_completed() {
        let id = insert_test_lease();
        let (_, _, _, tx, prev) = register_channel_cancel(id, "commit").expect("registered");
        assert!(prev.is_none());

        let commit_barriers = resolve_read(id, "commit").unwrap().barriers;
        let log_barriers = resolve_read(id, "log").unwrap().barriers;
        assert_eq!(commit_barriers.len(), 1);
        assert!(log_barriers.is_empty());

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async move {
            let mut wait = std::pin::pin!(await_barriers(commit_barriers));
            assert!(
                tokio::time::timeout(std::time::Duration::from_millis(15), &mut wait)
                    .await
                    .is_err(),
                "subsequent commit read must wait for in-flight channel cancel"
            );
            let _ = tx.send(true);
            wait.await;
        });

        let after_barriers = resolve_read(id, "commit").unwrap().barriers;
        assert!(after_barriers.is_empty());
        lease_table().lock().unwrap().remove(&id);
    }

    #[test]
    fn lease_cancel_blocks_every_channel_until_completed() {
        let id = insert_test_lease();
        let (_, _, _, tx, prev) = register_lease_cancel(id).expect("registered");
        assert!(prev.is_none());

        let status_barriers = resolve_read(id, "status").unwrap().barriers;
        let commit_barriers = resolve_read(id, "commit").unwrap().barriers;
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

        let after_barriers = resolve_read(id, "status").unwrap().barriers;
        assert!(after_barriers.is_empty());
        lease_table().lock().unwrap().remove(&id);
    }

    #[test]
    fn remote_git_lease_reopens_transparently_across_reconnect() {
        use crate::core_client::{registry, shared_runtime, tests::IsolatedDaemon, workspace::git};

        let daemon = IsolatedDaemon::spawn("tl-git-lease");
        let host_id = format!("test-git-lease-{}", std::process::id());
        daemon.register_proxy(&host_id);
        let root = daemon.tmp().to_string_lossy().into_owned();
        assert!(
            std::process::Command::new("git")
                .args(["init", "-q"])
                .current_dir(daemon.tmp())
                .status()
                .expect("git init")
                .success()
        );

        // While disconnected, opening a lease returns 0 rather than a broken binding.
        assert_eq!(open_lease(Some(host_id.clone())), 0);

        shared_runtime()
            .block_on(registry::connect_host(host_id.clone()))
            .expect("initial connect");
        let lease = open_lease(Some(host_id.clone()));
        assert!(lease > 0);
        let before = shared_runtime().block_on(git::status(root.clone(), lease));
        assert!(before.error.is_none(), "initial status: {:?}", before.error);

        // Disconnect closes the daemon-side lease via WorkspaceLifecycleService.
        registry::disconnect_host(&host_id).expect("disconnect");
        assert_eq!(open_lease(Some(host_id.clone())), 0);

        // Reconnect: a cancel + concurrent reads on the existing lease must reopen
        // transparently on the new connection epoch without "Git view closed.".
        shared_runtime()
            .block_on(registry::connect_host(host_id.clone()))
            .expect("reconnect");
        cancel_lease(lease);
        let (status_after, worktrees_after) = shared_runtime().block_on(async {
            tokio::join!(
                git::status(root.clone(), lease),
                git::worktrees(root.clone(), lease),
            )
        });
        assert!(
            status_after.error.is_none(),
            "status after reconnect: {:?}",
            status_after.error
        );
        assert!(
            worktrees_after.error.is_none(),
            "worktrees after reconnect: {:?}",
            worktrees_after.error
        );

        close_lease(lease);
        assert_eq!(
            resolve_read(lease, "status").err().as_deref(),
            Some("Git view closed.")
        );
        registry::disconnect_host(&host_id).expect("final disconnect");
        let _ = registry::remove_host(&host_id);
    }
}
