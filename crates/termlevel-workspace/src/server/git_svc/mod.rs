//! `GitService` gRPC implementation forwarding read-only queries and read-lease
//! management to `crate::git`.

mod convert;

use super::WorkspaceHost;
use crate::git::{Git, requests::GitQueries, worktree_watch};
use convert::{
    from_pb_log_filter, to_pb_blame, to_pb_branches, to_pb_commit_detail, to_pb_diff_content,
    to_pb_log, to_pb_revision_compare, to_pb_stashes, to_pb_status, to_pb_worktree_compare,
    to_pb_worktree_overview, to_pb_worktrees,
};
use std::{pin::Pin, sync::Arc};
use termlevel_protocol::pb::{
    BoolValue, Empty, GitBlameRequest, GitBranchPageRequest, GitBranchesRequest,
    GitCancelReadRequest, GitCommitFileDiffRequest, GitCommitRequest, GitCompareFileRequest,
    GitCompareRevisionsRequest, GitDiffContent, GitDiffRequest, GitFormatPatchRequest,
    GitIgnoredRequest, GitLogRequest, GitMatchRefsRequest, GitOpenLeaseRequest,
    GitResumeHistoryRequest, GitRevisionFileRequest, GitRootOwnerRequest,
    GitWorktreeCompareRequest, RepoBlame, RepoBranches, RepoCommitDetail, RepoLog,
    RepoRevisionCompare, RepoStashes, RepoStatus, RepoWorktreeCompare, RepoWorktreeOverview,
    RepoWorktrees, StringList, StringValue, U32Value, WorktreeWatchCommand, WorktreeWatchEvent,
    git_service_server::GitService, worktree_watch_event::Payload as WorktreeWatchPayload,
};
use tokio::sync::mpsc;
use tokio_stream::{Stream, StreamExt, wrappers::UnboundedReceiverStream};
use tonic::{Request, Response, Status, Streaming};

pub(super) struct GitSvc(pub(super) Arc<WorkspaceHost>);

fn to_status(error: String) -> Status {
    Status::failed_precondition(error)
}

struct WorktreeWatchGuard(u32);
impl Drop for WorktreeWatchGuard {
    fn drop(&mut self) {
        worktree_watch::close(self.0);
    }
}

#[tonic::async_trait]
impl GitService for GitSvc {
    type WatchWorktreesStream =
        Pin<Box<dyn Stream<Item = Result<WorktreeWatchEvent, Status>> + Send>>;

    async fn open_lease(
        &self,
        req: Request<GitOpenLeaseRequest>,
    ) -> Result<Response<U32Value>, Status> {
        let client_id = req.into_inner().client_id;
        let value = GitQueries::open();
        self.0.track_git_lease(client_id.as_deref(), value);
        Ok(Response::new(U32Value { value }))
    }

    async fn cancel_lease(&self, req: Request<U32Value>) -> Result<Response<Empty>, Status> {
        GitQueries::cancel(req.into_inner().value);
        Ok(Response::new(Empty {}))
    }

    async fn cancel_read(
        &self,
        req: Request<GitCancelReadRequest>,
    ) -> Result<Response<Empty>, Status> {
        let req = req.into_inner();
        GitQueries::cancel_read(req.owner, req.channel);
        Ok(Response::new(Empty {}))
    }

    async fn close_lease(&self, req: Request<U32Value>) -> Result<Response<Empty>, Status> {
        let id = req.into_inner().value;
        self.0.untrack_git_lease(id);
        GitQueries::close(id);
        Ok(Response::new(Empty {}))
    }

    async fn status(
        &self,
        req: Request<GitRootOwnerRequest>,
    ) -> Result<Response<RepoStatus>, Status> {
        let req = req.into_inner();
        Ok(Response::new(to_pb_status(
            Git::status(req.root, req.owner).await,
        )))
    }

    async fn ignored(
        &self,
        req: Request<GitIgnoredRequest>,
    ) -> Result<Response<StringList>, Status> {
        let req = req.into_inner();
        let values = Git::ignored(req.root, req.paths, req.owner)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringList { values }))
    }

    async fn diff(&self, req: Request<GitDiffRequest>) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = Git::diff(req.root, req.path, req.mode, req.owner)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn diff_content(
        &self,
        req: Request<GitDiffRequest>,
    ) -> Result<Response<GitDiffContent>, Status> {
        let req = req.into_inner();
        let value = Git::diff_content(req.root, req.path, req.mode, req.owner)
            .await
            .map_err(to_status)?;
        Ok(Response::new(to_pb_diff_content(value)))
    }

    async fn branches(
        &self,
        req: Request<GitBranchesRequest>,
    ) -> Result<Response<RepoBranches>, Status> {
        let req = req.into_inner();
        Ok(Response::new(to_pb_branches(
            Git::branches(req.root, req.revision, req.owner).await,
        )))
    }

    async fn branch_page(
        &self,
        req: Request<GitBranchPageRequest>,
    ) -> Result<Response<RepoBranches>, Status> {
        let req = req.into_inner();
        Ok(Response::new(to_pb_branches(
            Git::branch_page(req.revision, req.offset, req.owner).await,
        )))
    }

    async fn worktrees(
        &self,
        req: Request<GitRootOwnerRequest>,
    ) -> Result<Response<RepoWorktrees>, Status> {
        let req = req.into_inner();
        Ok(Response::new(to_pb_worktrees(
            Git::worktrees(req.root, req.owner).await,
        )))
    }

    async fn worktree_overview(
        &self,
        req: Request<GitRootOwnerRequest>,
    ) -> Result<Response<RepoWorktreeOverview>, Status> {
        let req = req.into_inner();
        Ok(Response::new(to_pb_worktree_overview(
            Git::worktree_overview(req.root, req.owner).await,
        )))
    }

    async fn worktree_compare(
        &self,
        req: Request<GitWorktreeCompareRequest>,
    ) -> Result<Response<RepoWorktreeCompare>, Status> {
        let req = req.into_inner();
        Ok(Response::new(to_pb_worktree_compare(
            Git::worktree_compare(req.root, req.base_ref, req.owner).await,
        )))
    }

    async fn watch_worktrees(
        &self,
        req: Request<Streaming<WorktreeWatchCommand>>,
    ) -> Result<Response<Self::WatchWorktreesStream>, Status> {
        let host = self.0.clone();
        let mut inbound = req.into_inner();
        let watch_id = worktree_watch::open();
        let (tx, rx) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            let _guard = WorktreeWatchGuard(watch_id);
            loop {
                tokio::select! {
                    biased;
                    () = host.stopped() => break,
                    () = tx.closed() => break,
                    cmd = inbound.next() => {
                        match cmd {
                            Some(Ok(cmd)) => {
                                let _ = worktree_watch::set(watch_id, cmd.root).await;
                                let event = WorktreeWatchEvent {
                                    payload: Some(WorktreeWatchPayload::AckRequestId(cmd.request_id)),
                                };
                                if tx.send(Ok(event)).is_err() {
                                    break;
                                }
                            }
                            Some(Err(_)) | None => break,
                        }
                    }
                    changed = worktree_watch::next(watch_id) => {
                        if changed.is_empty() {
                            break;
                        }
                        let event = WorktreeWatchEvent {
                            payload: Some(WorktreeWatchPayload::Changed(StringList { values: changed })),
                        };
                        if tx.send(Ok(event)).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        Ok(Response::new(Box::pin(UnboundedReceiverStream::new(rx))))
    }

    async fn log(&self, req: Request<GitLogRequest>) -> Result<Response<RepoLog>, Status> {
        let req = req.into_inner();
        let filter = from_pb_log_filter(req.filter);
        Ok(Response::new(to_pb_log(
            Git::log(req.root, req.scope, filter, req.limit, req.skip, req.owner).await,
        )))
    }

    async fn resume_history(
        &self,
        req: Request<GitResumeHistoryRequest>,
    ) -> Result<Response<BoolValue>, Status> {
        let req = req.into_inner();
        let filter = from_pb_log_filter(req.filter);
        let value = Git::resume_history(req.root, req.scope, filter, req.count, req.owner).await;
        Ok(Response::new(BoolValue { value }))
    }

    async fn match_refs(
        &self,
        req: Request<GitMatchRefsRequest>,
    ) -> Result<Response<StringList>, Status> {
        let req = req.into_inner();
        let values = Git::match_refs(req.query, req.owner)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringList { values }))
    }

    async fn commit(
        &self,
        req: Request<GitCommitRequest>,
    ) -> Result<Response<RepoCommitDetail>, Status> {
        let req = req.into_inner();
        Ok(Response::new(to_pb_commit_detail(
            Git::commit(req.root, req.oid, req.parent_index, req.owner).await,
        )))
    }

    async fn commit_file_diff(
        &self,
        req: Request<GitCommitFileDiffRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = Git::commit_file_diff(req.root, req.oid, req.path, req.parent_index, req.owner)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn commit_file_content(
        &self,
        req: Request<GitCommitFileDiffRequest>,
    ) -> Result<Response<GitDiffContent>, Status> {
        let req = req.into_inner();
        let value =
            Git::commit_file_content(req.root, req.oid, req.path, req.parent_index, req.owner)
                .await
                .map_err(to_status)?;
        Ok(Response::new(to_pb_diff_content(value)))
    }

    async fn format_patch(
        &self,
        req: Request<GitFormatPatchRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = Git::format_patch(req.root, req.oids, req.owner)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn blame(&self, req: Request<GitBlameRequest>) -> Result<Response<RepoBlame>, Status> {
        let req = req.into_inner();
        Ok(Response::new(to_pb_blame(
            Git::blame(
                req.root,
                req.path,
                req.ignore_whitespace,
                req.revision,
                req.owner,
            )
            .await,
        )))
    }

    async fn compare_revisions(
        &self,
        req: Request<GitCompareRevisionsRequest>,
    ) -> Result<Response<RepoRevisionCompare>, Status> {
        let req = req.into_inner();
        Ok(Response::new(to_pb_revision_compare(
            Git::compare_revisions(req.root, req.base_ref, req.head_ref, req.owner).await,
        )))
    }

    async fn compare_file_content(
        &self,
        req: Request<GitCompareFileRequest>,
    ) -> Result<Response<GitDiffContent>, Status> {
        let req = req.into_inner();
        let value =
            Git::compare_file_content(req.root, req.base_ref, req.head_ref, req.path, req.owner)
                .await
                .map_err(to_status)?;
        Ok(Response::new(to_pb_diff_content(value)))
    }

    async fn read_revision_text(
        &self,
        req: Request<GitRevisionFileRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = Git::read_revision_text(req.root, req.revision, req.path, req.owner)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn stashes(
        &self,
        req: Request<GitRootOwnerRequest>,
    ) -> Result<Response<RepoStashes>, Status> {
        let req = req.into_inner();
        Ok(Response::new(to_pb_stashes(
            Git::stashes(req.root, req.owner).await,
        )))
    }
}
