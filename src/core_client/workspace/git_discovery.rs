//! `GitDiscoveryService` gRPC calls.

use crate::{
    core_client::{client, transport::git_discovery_client},
    git_discovery::{ContextRoot, Repositories, Repository},
};
use termlevel_protocol::pb::{
    self, GitDiscoveryPollRequest, GitDiscoveryStartRequest, GitDiscoveryUpdateRequest, U32Value,
};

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

pub(crate) fn start(root: String, contexts: Vec<String>) -> u32 {
    let Ok((ch, client_id)) = client().workspace_channel() else {
        return 0;
    };
    client().runtime().block_on(async move {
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
}

pub(crate) fn poll(id: u32, revision: u32, offset: u32) -> Repositories {
    let Ok((ch, _)) = client().workspace_channel() else {
        return Repositories {
            done: true,
            error: Some("Repository catalog is unavailable.".into()),
            ..Default::default()
        };
    };
    client().runtime().block_on(async move {
        git_discovery_client(ch)
            .poll(GitDiscoveryPollRequest {
                id,
                revision,
                offset,
            })
            .await
            .map(|r| from_pb(r.into_inner()))
            .unwrap_or_else(|e| Repositories {
                done: true,
                error: Some(e.message().to_owned()),
                ..Default::default()
            })
    })
}

pub(crate) fn update(id: u32, contexts: Vec<String>) {
    let Ok((ch, _)) = client().workspace_channel() else {
        return;
    };
    client().runtime().spawn(async move {
        let _ = git_discovery_client(ch)
            .update(GitDiscoveryUpdateRequest { id, contexts })
            .await;
    });
}

pub(crate) fn refresh(id: u32) {
    let Ok((ch, _)) = client().workspace_channel() else {
        return;
    };
    client().runtime().spawn(async move {
        let _ = git_discovery_client(ch)
            .refresh(U32Value { value: id })
            .await;
    });
}

pub(crate) fn cancel(id: u32) {
    let Ok((ch, _)) = client().workspace_channel() else {
        return;
    };
    client().runtime().spawn(async move {
        let _ = git_discovery_client(ch)
            .cancel(U32Value { value: id })
            .await;
    });
}
