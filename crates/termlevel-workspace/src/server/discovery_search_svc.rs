//! `GitDiscoveryService`, `FileSearchService`, and `WorkspaceLifecycleService`
//! gRPC implementations.

use super::WorkspaceHost;
use crate::{
    git_discovery::{self, GitDiscovery},
    search::{Search, SearchOptions},
};
use std::{pin::Pin, sync::Arc};
use termlevel_protocol::pb::{
    ContextRoot, Empty, FileSearchMatch, FileSearchRange, FileSearchRequest, FileSearchResults,
    GitDiscoveryPollRequest, GitDiscoveryStartRequest, GitDiscoveryUpdateRequest,
    GitDiscoveryWatchRequest, Repositories, Repository, U32Value, WorkspaceClientAttached,
    file_search_service_server::FileSearchService,
    git_discovery_service_server::GitDiscoveryService,
    workspace_lifecycle_service_server::WorkspaceLifecycleService,
};
use tokio::sync::mpsc;
use tokio_stream::{Stream, wrappers::UnboundedReceiverStream};
use tonic::{Request, Response, Status};

pub(super) struct WorkspaceLifecycleSvc(pub(super) Arc<WorkspaceHost>);
pub(super) struct GitDiscoverySvc(pub(super) Arc<WorkspaceHost>);
pub(super) struct FileSearchSvc;

struct ClientSessionGuard {
    host: Arc<WorkspaceHost>,
    client_id: String,
}

impl Drop for ClientSessionGuard {
    fn drop(&mut self) {
        self.host.release_client(&self.client_id);
    }
}

#[tonic::async_trait]
impl WorkspaceLifecycleService for WorkspaceLifecycleSvc {
    type AttachStream = Pin<Box<dyn Stream<Item = Result<WorkspaceClientAttached, Status>> + Send>>;

    async fn attach(&self, _req: Request<Empty>) -> Result<Response<Self::AttachStream>, Status> {
        let host = self.0.clone();
        let client_id = host.register_client();
        let (tx, rx) = mpsc::unbounded_channel();
        let _ = tx.send(Ok(WorkspaceClientAttached {
            client_id: client_id.clone(),
        }));
        tokio::spawn(async move {
            let _guard = ClientSessionGuard {
                host: host.clone(),
                client_id,
            };
            tokio::select! {
                () = tx.closed() => {}
                () = host.stopped() => {}
            }
        });
        Ok(Response::new(Box::pin(UnboundedReceiverStream::new(rx))))
    }
}

fn to_pb_repositories(repos: git_discovery::Repositories) -> Repositories {
    Repositories {
        paths: repos.paths,
        context_roots: repos
            .context_roots
            .into_iter()
            .map(|c| ContextRoot {
                path: c.path,
                root: c.root,
            })
            .collect(),
        repositories: repos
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
        revision: repos.revision,
        total: repos.total,
        reset: repos.reset,
        scanning: repos.scanning,
        done: repos.done,
        preferred_root: repos.preferred_root,
        error: repos.error,
    }
}

struct DiscoveryWatchGuard {
    host: Arc<WorkspaceHost>,
    id: u32,
}

impl Drop for DiscoveryWatchGuard {
    fn drop(&mut self) {
        self.host.untrack_discovery(self.id);
        GitDiscovery::cancel(self.id);
    }
}

#[tonic::async_trait]
impl GitDiscoveryService for GitDiscoverySvc {
    async fn start(
        &self,
        req: Request<GitDiscoveryStartRequest>,
    ) -> Result<Response<U32Value>, Status> {
        let req = req.into_inner();
        let value = GitDiscovery::start(req.root, req.contexts);
        self.0.track_discovery(req.client_id.as_deref(), value);
        Ok(Response::new(U32Value { value }))
    }

    async fn poll(
        &self,
        req: Request<GitDiscoveryPollRequest>,
    ) -> Result<Response<Repositories>, Status> {
        let req = req.into_inner();
        Ok(Response::new(to_pb_repositories(GitDiscovery::poll(
            req.id,
            req.revision,
            req.offset,
        ))))
    }

    type WatchStream = Pin<Box<dyn Stream<Item = Result<Repositories, Status>> + Send>>;

    async fn watch(
        &self,
        req: Request<GitDiscoveryWatchRequest>,
    ) -> Result<Response<Self::WatchStream>, Status> {
        let req = req.into_inner();
        let host = self.0.clone();
        let id = GitDiscovery::start(req.root, req.contexts);
        host.track_discovery(req.client_id.as_deref(), id);
        let (tx, rx) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            let _guard = DiscoveryWatchGuard {
                host: host.clone(),
                id,
            };
            let mut last_revision = 0u32;
            loop {
                tokio::select! {
                    biased;
                    () = host.stopped() => break,
                    () = tx.closed() => break,
                    update = GitDiscovery::watch_next(id, last_revision) => {
                        let Some(repos) = update else { break };
                        last_revision = repos.revision;
                        if tx.send(Ok(to_pb_repositories(repos))).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        Ok(Response::new(Box::pin(UnboundedReceiverStream::new(rx))))
    }

    async fn update(
        &self,
        req: Request<GitDiscoveryUpdateRequest>,
    ) -> Result<Response<Empty>, Status> {
        let req = req.into_inner();
        GitDiscovery::update(req.id, req.contexts);
        Ok(Response::new(Empty {}))
    }

    async fn refresh(&self, req: Request<U32Value>) -> Result<Response<Empty>, Status> {
        GitDiscovery::refresh(req.into_inner().value);
        Ok(Response::new(Empty {}))
    }

    async fn cancel(&self, req: Request<U32Value>) -> Result<Response<Empty>, Status> {
        let id = req.into_inner().value;
        self.0.untrack_discovery(id);
        GitDiscovery::cancel(id);
        Ok(Response::new(Empty {}))
    }
}

#[tonic::async_trait]
impl FileSearchService for FileSearchSvc {
    async fn query(
        &self,
        req: Request<FileSearchRequest>,
    ) -> Result<Response<FileSearchResults>, Status> {
        let req = req.into_inner();
        let opts = req.options.unwrap_or_default();
        let results = Search::query(
            req.root,
            req.query,
            SearchOptions {
                regex: opts.regex,
                case_sensitive: opts.case_sensitive,
                whole_word: opts.whole_word,
                include_hidden: opts.include_hidden,
                include_ignored: opts.include_ignored,
            },
        )
        .await
        .map_err(Status::failed_precondition)?;
        Ok(Response::new(FileSearchResults {
            matches: results
                .matches
                .into_iter()
                .map(|m| FileSearchMatch {
                    path: m.path,
                    line: m.line,
                    column: m.column,
                    text: m.text,
                    ranges: m
                        .ranges
                        .into_iter()
                        .map(|r| FileSearchRange {
                            start: r.start,
                            end: r.end,
                        })
                        .collect(),
                })
                .collect(),
            files: results.files,
            truncated: results.truncated,
            timed_out: results.timed_out,
        }))
    }
}
