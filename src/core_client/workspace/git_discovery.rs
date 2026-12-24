//! `GitDiscoveryService` gRPC calls.

use crate::{
    core_client::{
        host_client, normalize_host_id,
        timeout::{CONTROL_RPC_TIMEOUT, block_on_opt, block_on_result},
        transport::git_discovery_client,
        watch::{WatchBuffer, WatchQueue},
    },
    git_discovery::{ContextRoot, Repositories, Repository},
};
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU32, Ordering},
    },
};
use termlevel_protocol::pb::{
    self, GitDiscoveryPollRequest, GitDiscoveryStartRequest, GitDiscoveryUpdateRequest,
    GitDiscoveryWatchRequest, U32Value,
};
use tokio::task::JoinHandle;
use tokio_stream::StreamExt;

#[derive(Default)]
struct LatestRepoBuffer {
    latest: Option<Repositories>,
}

impl WatchBuffer for LatestRepoBuffer {
    type Batch = Option<Repositories>;

    fn is_empty(&self) -> bool {
        self.latest.is_none()
    }

    fn take_batch(&mut self) -> Option<Repositories> {
        self.latest.take()
    }

    fn clear(&mut self) {
        self.latest = None;
    }
}

struct DiscoveryBinding {
    host_id: String,
    remote_id: u32,
    connect_epoch: u64,
    watch_queue: Arc<WatchQueue<LatestRepoBuffer>>,
    watch_task: Mutex<Option<JoinHandle<()>>>,
}

impl DiscoveryBinding {
    fn stop_watch(&self) {
        self.watch_queue.close();
        if let Some(task) = self
            .watch_task
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            task.abort();
        }
    }
}

static NEXT_LOCAL_DISCOVERY: AtomicU32 = AtomicU32::new(1);
static DISCOVERY_HOSTS: OnceLock<Mutex<HashMap<u32, Arc<DiscoveryBinding>>>> = OnceLock::new();

fn discovery_table() -> &'static Mutex<HashMap<u32, Arc<DiscoveryBinding>>> {
    DISCOVERY_HOSTS.get_or_init(Default::default)
}

fn lookup_discovery(id: u32) -> Option<Arc<DiscoveryBinding>> {
    discovery_table()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&id)
        .cloned()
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
    let Ok((ch, client_id, connect_epoch)) = cli.workspace_channel_with_epoch() else {
        return 0;
    };
    let start_ch = ch.clone();
    let start_root = root.clone();
    let start_contexts = contexts.clone();
    let start_client_id = client_id.clone();
    let remote_id = block_on_opt(cli.runtime(), CONTROL_RPC_TIMEOUT, async move {
        git_discovery_client(start_ch)
            .start(GitDiscoveryStartRequest {
                root: start_root,
                contexts: start_contexts,
                client_id: start_client_id,
            })
            .await
            .map(|r| r.into_inner().value)
            .unwrap_or(0)
    })
    .unwrap_or(0);
    if remote_id == 0 {
        return 0;
    }
    let watch_queue = Arc::new(WatchQueue::<LatestRepoBuffer>::default());
    let bg_queue = watch_queue.clone();
    let watch_task = cli.runtime().spawn(async move {
        let req = GitDiscoveryWatchRequest {
            root,
            contexts,
            client_id,
            id: Some(remote_id),
        };
        if let Ok(resp) = git_discovery_client(ch).watch(req).await {
            let mut stream = resp.into_inner();
            while let Some(Ok(repos)) = stream.next().await {
                bg_queue.update(|buf| buf.latest = Some(from_pb(repos)));
            }
        }
        bg_queue.close();
    });
    let local_id = NEXT_LOCAL_DISCOVERY.fetch_add(1, Ordering::Relaxed);
    discovery_table()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(
            local_id,
            Arc::new(DiscoveryBinding {
                host_id: key,
                remote_id,
                connect_epoch,
                watch_queue,
                watch_task: Mutex::new(Some(watch_task)),
            }),
        );
    local_id
}

pub(crate) async fn watch_next(id: u32) -> Option<Repositories> {
    if id == 0 {
        return None;
    }
    let binding = lookup_discovery(id)?;
    binding.watch_queue.next().await
}

pub(crate) fn poll(id: u32, revision: u32, offset: u32) -> Repositories {
    if id == 0 {
        return Repositories {
            done: true,
            error: Some("Repository catalog is unavailable.".into()),
            ..Default::default()
        };
    }
    let Some(binding) = lookup_discovery(id) else {
        return Repositories {
            done: true,
            error: Some("Repository catalog is unavailable.".into()),
            ..Default::default()
        };
    };
    let Ok(cli) = host_client(Some(&binding.host_id)) else {
        return Repositories {
            done: true,
            error: Some("Repository catalog host is unavailable.".into()),
            ..Default::default()
        };
    };
    let Ok((ch, _, conn_epoch)) = cli.workspace_channel_with_epoch() else {
        return Repositories {
            done: true,
            error: Some("Repository catalog is unavailable.".into()),
            ..Default::default()
        };
    };
    if binding.connect_epoch != conn_epoch {
        return Repositories {
            done: true,
            error: Some("Repository catalog reconnected.".into()),
            ..Default::default()
        };
    }
    let remote_id = binding.remote_id;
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
    if id == 0 {
        return;
    }
    let Some(binding) = lookup_discovery(id) else {
        return;
    };
    if binding.watch_queue.is_closed() {
        return;
    }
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
        let _ = git_discovery_client(ch)
            .update(GitDiscoveryUpdateRequest {
                id: remote_id,
                contexts,
            })
            .await;
    });
}

pub(crate) fn refresh(id: u32) {
    if id == 0 {
        return;
    }
    let Some(binding) = lookup_discovery(id) else {
        return;
    };
    if binding.watch_queue.is_closed() {
        return;
    }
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
        let _ = git_discovery_client(ch)
            .refresh(U32Value { value: remote_id })
            .await;
    });
}

pub(crate) fn cancel(id: u32) {
    if id == 0 {
        return;
    }
    let Some(binding) = discovery_table()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id)
    else {
        return;
    };
    binding.stop_watch();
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
        let _ = git_discovery_client(ch)
            .cancel(U32Value { value: remote_id })
            .await;
    });
}
