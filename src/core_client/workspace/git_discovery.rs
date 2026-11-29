//! `GitDiscoveryService` gRPC calls.

use crate::{
    core_client::{
        host_client, normalize_host_id,
        timeout::{CONTROL_RPC_TIMEOUT, block_on_opt, block_on_result},
        transport::git_discovery_client,
    },
    git_discovery::{ContextRoot, Repositories, Repository},
};
use std::{
    collections::HashMap,
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicU32, Ordering},
    },
};
use termlevel_protocol::pb::{
    self, GitDiscoveryPollRequest, GitDiscoveryStartRequest, GitDiscoveryUpdateRequest, U32Value,
};

struct DiscoveryBinding {
    host_id: String,
    remote_id: u32,
}

static NEXT_LOCAL_DISCOVERY: AtomicU32 = AtomicU32::new(1);
static DISCOVERY_HOSTS: OnceLock<Mutex<HashMap<u32, DiscoveryBinding>>> = OnceLock::new();

fn discovery_table() -> &'static Mutex<HashMap<u32, DiscoveryBinding>> {
    DISCOVERY_HOSTS.get_or_init(Default::default)
}

fn resolve_discovery(id: u32) -> (Option<String>, u32) {
    let guard = discovery_table().lock().unwrap_or_else(|e| e.into_inner());
    match guard.get(&id) {
        Some(binding) => (Some(binding.host_id.clone()), binding.remote_id),
        None => (None, id),
    }
}

fn from_pb(pb: pb::Repositories) -> Repositories {
    Repositories {
        paths: pb.paths,
        context_roots: pb
            .context_roots
            .into_iter()
            .map(|c| ContextRoot {
                path: c.path,
                root: c.root,
            })
            .collect(),
        repositories: pb
            .repositories
            .into_iter()
            .map(|r| Repository {
                id: r.id,
                root: r.root,
                git_dir: r.git_dir,
                common_dir: r.common_dir,
                label: r.label,
                kind: r.kind,
            })
            .collect(),
        revision: pb.revision,
        total: pb.total,
        reset: pb.reset,
        scanning: pb.scanning,
        done: pb.done,
        preferred_root: pb.preferred_root,
        error: pb.error,
    }
}

pub(crate) fn start(root: String, contexts: Vec<String>, host_id: Option<String>) -> u32 {
    let key = normalize_host_id(host_id.as_deref()).to_owned();
    let Ok(cli) = host_client(Some(&key)) else {
        return 0;
    };
    let Ok((ch, client_id)) = cli.workspace_channel() else {
        return 0;
    };
    let remote_id = block_on_opt(cli.runtime(), CONTROL_RPC_TIMEOUT, async move {
        git_discovery_client(ch)
            .start(GitDiscoveryStartRequest {
                root,
                contexts,
                client_id,
            })
            .await
            .map(|r| r.into_inner().value)
            .unwrap_or(0)
    })
    .unwrap_or(0);
    if remote_id == 0 {
        return 0;
    }
    let local_id = NEXT_LOCAL_DISCOVERY.fetch_add(1, Ordering::Relaxed);
    discovery_table()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(
            local_id,
            DiscoveryBinding {
                host_id: key,
                remote_id,
            },
        );
    local_id
}

pub(crate) fn poll(id: u32, revision: u32, offset: u32) -> Repositories {
    let (host_id, remote_id) = resolve_discovery(id);
    let Ok(cli) = host_client(host_id.as_deref()) else {
        return Repositories {
            done: true,
            error: Some("Repository catalog host is unavailable.".into()),
            ..Default::default()
        };
    };
    let Ok((ch, _)) = cli.workspace_channel() else {
        return Repositories {
            done: true,
            error: Some("Repository catalog is unavailable.".into()),
            ..Default::default()
        };
    };
    block_on_result(cli.runtime(), CONTROL_RPC_TIMEOUT, async move {
        git_discovery_client(ch)
            .poll(GitDiscoveryPollRequest {
                id: remote_id,
                revision,
                offset,
            })
            .await
            .map(|r| from_pb(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .unwrap_or_else(|error| Repositories {
        done: true,
        error: Some(error),
        ..Default::default()
    })
}

pub(crate) fn update(id: u32, contexts: Vec<String>) {
    let (host_id, remote_id) = resolve_discovery(id);
    let Ok(cli) = host_client(host_id.as_deref()) else {
        return;
    };
    let Ok((ch, _)) = cli.workspace_channel() else {
        return;
    };
    cli.runtime().spawn(async move {
        let _ = git_discovery_client(ch)
            .update(GitDiscoveryUpdateRequest {
                id: remote_id,
                contexts,
            })
            .await;
    });
}

pub(crate) fn refresh(id: u32) {
    let (host_id, remote_id) = resolve_discovery(id);
    let Ok(cli) = host_client(host_id.as_deref()) else {
        return;
    };
    let Ok((ch, _)) = cli.workspace_channel() else {
        return;
    };
    cli.runtime().spawn(async move {
        let _ = git_discovery_client(ch)
            .refresh(U32Value { value: remote_id })
            .await;
    });
}

pub(crate) fn cancel(id: u32) {
    let binding = discovery_table()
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
        let _ = git_discovery_client(ch)
            .cancel(U32Value { value: remote_id })
            .await;
    });
}
