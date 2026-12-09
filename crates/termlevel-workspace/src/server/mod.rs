//! Async `tokio` + `tonic` gRPC services exposing `termlevel-workspace` inside `termleveld`.
#![allow(clippy::result_large_err)]

mod discovery_search_svc;
mod files_svc;
mod git_ops_svc;
mod git_svc;
mod search_svc;
mod transfer_svc;

use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};
use termlevel_protocol::{
    MAX_GRPC_MESSAGE_BYTES,
    pb::{
        file_search_service_server::FileSearchServiceServer,
        files_service_server::FilesServiceServer,
        git_discovery_service_server::GitDiscoveryServiceServer,
        git_ops_service_server::GitOpsServiceServer, git_service_server::GitServiceServer,
        transfer_service_server::TransferServiceServer,
        workspace_lifecycle_service_server::WorkspaceLifecycleServiceServer,
    },
};
use tokio::sync::Notify;
use tonic::{codec::CompressionEncoding, transport::server::Router};

#[derive(Default)]
struct ClientResources {
    git_leases: HashSet<u32>,
    discovery_subs: HashSet<u32>,
}

/// Tracks attached workspace clients so Git read leases and GitDiscovery
/// subscriptions are automatically cleaned up on client disconnect or daemon stop.
pub struct WorkspaceHost {
    next_client: AtomicU64,
    clients: Mutex<HashMap<String, ClientResources>>,
    stopping: AtomicBool,
    stop_notify: Arc<Notify>,
}

impl Default for WorkspaceHost {
    fn default() -> Self {
        Self::new()
    }
}

impl WorkspaceHost {
    pub fn new() -> Self {
        Self {
            next_client: AtomicU64::new(1),
            clients: Mutex::new(HashMap::new()),
            stopping: AtomicBool::new(false),
            stop_notify: Arc::new(Notify::new()),
        }
    }

    pub(super) fn register_client(&self) -> String {
        let id = format!(
            "ws-client-{}",
            self.next_client.fetch_add(1, Ordering::Relaxed)
        );
        self.clients
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.clone(), ClientResources::default());
        id
    }

    pub(super) fn track_git_lease(&self, client_id: Option<&str>, lease_id: u32) {
        let Some(client_id) = client_id else {
            return;
        };
        if let Some(entry) = self
            .clients
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_mut(client_id)
        {
            entry.git_leases.insert(lease_id);
        }
    }

    pub(super) fn untrack_git_lease(&self, lease_id: u32) {
        let mut clients = self.clients.lock().unwrap_or_else(|e| e.into_inner());
        for entry in clients.values_mut() {
            if entry.git_leases.remove(&lease_id) {
                break;
            }
        }
    }

    pub(super) fn track_discovery(&self, client_id: Option<&str>, sub_id: u32) {
        let Some(client_id) = client_id else {
            return;
        };
        if let Some(entry) = self
            .clients
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_mut(client_id)
        {
            entry.discovery_subs.insert(sub_id);
        }
    }

    pub(super) fn untrack_discovery(&self, sub_id: u32) {
        let mut clients = self.clients.lock().unwrap_or_else(|e| e.into_inner());
        for entry in clients.values_mut() {
            if entry.discovery_subs.remove(&sub_id) {
                break;
            }
        }
    }

    pub(super) fn release_client(&self, client_id: &str) {
        let removed = self
            .clients
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(client_id);
        if let Some(resources) = removed {
            release_resources(resources);
        }
    }

    pub fn shutdown(&self) {
        if !self.stopping.swap(true, Ordering::AcqRel) {
            let drained: Vec<_> = self
                .clients
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .drain()
                .map(|(_, res)| res)
                .collect();
            for resources in drained {
                release_resources(resources);
            }
            self.stop_notify.notify_waiters();
        }
    }

    pub(super) async fn stopped(&self) {
        let notified = self.stop_notify.notified();
        if self.stopping.load(Ordering::Acquire) {
            return;
        }
        notified.await;
    }

    /// Captures a lightweight point-in-time snapshot of active workspace
    /// subscriptions, OS watchers, admission pools, and caches.
    pub fn diagnostics(&self) -> termlevel_protocol::pb::WorkspaceDiagnostics {
        let active_clients = self.clients.lock().unwrap_or_else(|e| e.into_inner()).len() as u32;
        let (active_git_leases, (git_read_active, git_read_waiting)) =
            crate::git::requests::diagnostics();
        let (active_discovery_subs, active_discovery_scopes) = crate::git_discovery::diagnostics();
        let (
            (files_interactive_active, files_interactive_waiting),
            (files_background_active, files_background_waiting),
        ) = crate::files::pool_stats();
        let (
            (search_active, search_waiting),
            (path_search_active, path_search_waiting),
            path_cache_entries,
        ) = crate::search::diagnostics();
        let ((symbol_search_active, symbol_search_waiting), symbol_cache_entries) =
            crate::symbols::diagnostics();
        let (os_watched_paths, watcher_subscriptions) = crate::fs_watch::shared_watcher_stats();
        termlevel_protocol::pb::WorkspaceDiagnostics {
            active_clients,
            active_git_leases,
            active_discovery_subs,
            active_discovery_scopes,
            active_dir_watches: crate::files::watch::active_count(),
            active_file_watches: crate::files::file_watch::active_count(),
            os_watched_paths,
            watcher_subscriptions,
            git_read_active,
            git_read_waiting,
            files_interactive_active,
            files_interactive_waiting,
            files_background_active,
            files_background_waiting,
            search_active,
            search_waiting,
            path_search_active,
            path_search_waiting,
            path_cache_entries,
            symbol_search_active,
            symbol_search_waiting,
            symbol_cache_entries,
        }
    }
}

fn release_resources(resources: ClientResources) {
    for lease in resources.git_leases {
        crate::git::requests::GitQueries::close(lease);
    }
    for sub in resources.discovery_subs {
        crate::git_discovery::GitDiscovery::cancel(sub);
    }
}

/// Mount all workspace gRPC services onto an existing `tonic` `Router` (typically
/// `termlevel_core::server::build_router`).
pub fn add_services(router: Router, host: Arc<WorkspaceHost>) -> Router {
    let lifecycle = WorkspaceLifecycleServiceServer::new(
        discovery_search_svc::WorkspaceLifecycleSvc(host.clone()),
    )
    .accept_compressed(CompressionEncoding::Zstd)
    .send_compressed(CompressionEncoding::Zstd);

    let files = FilesServiceServer::new(files_svc::FilesSvc(host.clone()))
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd);

    let git = GitServiceServer::new(git_svc::GitSvc(host.clone()))
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd);

    let git_ops = GitOpsServiceServer::new(git_ops_svc::GitOpsSvc)
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd);

    let discovery = GitDiscoveryServiceServer::new(discovery_search_svc::GitDiscoverySvc(host))
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd);

    let search = FileSearchServiceServer::new(search_svc::FileSearchSvc)
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd);

    let transfer = TransferServiceServer::new(transfer_svc::TransferSvc)
        .max_decoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .max_encoding_message_size(MAX_GRPC_MESSAGE_BYTES)
        .accept_compressed(CompressionEncoding::Zstd)
        .send_compressed(CompressionEncoding::Zstd);

    router
        .add_service(lifecycle)
        .add_service(files)
        .add_service(git)
        .add_service(git_ops)
        .add_service(discovery)
        .add_service(search)
        .add_service(transfer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostics_reflects_client_registrations_and_cleanup() {
        let host = WorkspaceHost::new();
        assert_eq!(host.diagnostics().active_clients, 0);
        let client_id = host.register_client();
        assert_eq!(host.diagnostics().active_clients, 1);
        host.release_client(&client_id);
        assert_eq!(host.diagnostics().active_clients, 0);
    }
}
