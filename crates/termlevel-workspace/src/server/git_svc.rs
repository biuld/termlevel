//! `GitService` gRPC implementation forwarding read-only queries and read-lease
//! management to `crate::git`.

use super::WorkspaceHost;
use crate::git::{self, Git, requests::GitQueries, worktree_watch};
use std::{pin::Pin, sync::Arc};
use termlevel_protocol::pb::{
    BlameCommit, BlameSpan, BoolValue, Empty, GitBlameRequest, GitBranchPageRequest,
    GitBranchesRequest, GitCancelReadRequest, GitCommitFileDiffRequest, GitCommitRequest,
    GitDiffRequest, GitFormatPatchRequest, GitIgnoredRequest, GitLogRequest, GitMatchRefsRequest,
    GitOpenLeaseRequest, GitResumeHistoryRequest, GitRootOwnerRequest, GitWorktreeCompareRequest,
    GraphEdge, GraphRow, RepoBlame, RepoBranch, RepoBranches, RepoCommit, RepoCommitDetail,
    RepoCommitFile, RepoEntry, RepoLog, RepoStatus, RepoWorktree, RepoWorktreeCompare,
    RepoWorktreeOverview, RepoWorktreeSummary, RepoWorktrees, StringList, StringValue, U32Value,
    WorktreeWatchCommand, WorktreeWatchEvent, git_service_server::GitService,
    worktree_watch_event::Payload as WorktreeWatchPayload,
};
use tokio::sync::mpsc;
use tokio_stream::{Stream, StreamExt, wrappers::UnboundedReceiverStream};
use tonic::{Request, Response, Status, Streaming};

pub(super) struct GitSvc(pub(super) Arc<WorkspaceHost>);

fn to_status(error: String) -> Status {
    Status::failed_precondition(error)
}

fn to_pb_status(status: git::RepoStatus) -> RepoStatus {
    RepoStatus {
        repo: status.repo,
        root: status.root,
        branch: status.branch,
        detached: status.detached,
        upstream: status.upstream,
        ahead: status.ahead,
        behind: status.behind,
        operation: status.operation,
        changes: status
            .changes
            .into_iter()
            .map(|e| RepoEntry {
                path: e.path,
                old_path: e.old_path,
                status: e.status,
                staged: e.staged,
                unstaged: e.unstaged,
                untracked: e.untracked,
                conflicted: e.conflicted,
                kind: e.kind,
            })
            .collect(),
        truncated: status.truncated,
        error: status.error,
    }
}

fn to_pb_branches(branches: git::RepoBranches) -> RepoBranches {
    RepoBranches {
        revision: branches.revision,
        unchanged: branches.unchanged,
        total: branches.total,
        branches: branches
            .branches
            .into_iter()
            .map(|b| RepoBranch {
                name: b.name,
                full_name: b.full_name,
                kind: b.kind,
                current: b.current,
                upstream: b.upstream,
                target: b.target,
                commit_target: b.commit_target,
            })
            .collect(),
        error: branches.error,
    }
}

fn to_pb_worktrees(worktrees: git::RepoWorktrees) -> RepoWorktrees {
    RepoWorktrees {
        worktrees: worktrees
            .worktrees
            .into_iter()
            .map(|w| RepoWorktree {
                path: w.path,
                branch: w.branch,
                head: w.head,
                bare: w.bare,
                detached: w.detached,
                locked: w.locked,
                prunable: w.prunable,
                main: w.main,
                current: w.current,
            })
            .collect(),
        error: worktrees.error,
    }
}

fn to_pb_worktree_overview(overview: git::RepoWorktreeOverview) -> RepoWorktreeOverview {
    RepoWorktreeOverview {
        repo_root: overview.repo_root,
        common_dir: overview.common_dir,
        worktrees: overview
            .worktrees
            .into_iter()
            .map(|w| RepoWorktreeSummary {
                path: w.path,
                branch: w.branch,
                head: w.head,
                bare: w.bare,
                detached: w.detached,
                locked: w.locked,
                prunable: w.prunable,
                main: w.main,
                current: w.current,
                staged: w.staged,
                unstaged: w.unstaged,
                untracked: w.untracked,
                conflicted: w.conflicted,
                operation: w.operation,
                ahead_main: w.ahead_main,
                behind_main: w.behind_main,
                head_subject: w.head_subject,
                head_timestamp: w.head_timestamp,
                summary_omitted: w.summary_omitted,
                summary_error: w.summary_error,
            })
            .collect(),
        error: overview.error,
    }
}

struct WorktreeWatchGuard(u32);
impl Drop for WorktreeWatchGuard {
    fn drop(&mut self) {
        worktree_watch::close(self.0);
    }
}

fn to_pb_worktree_compare(compare: git::RepoWorktreeCompare) -> RepoWorktreeCompare {
    RepoWorktreeCompare {
        base_oid: compare.base_oid,
        commits: compare.commits.into_iter().map(to_pb_commit).collect(),
        files: compare
            .files
            .into_iter()
            .map(|f| RepoCommitFile {
                path: f.path,
                old_path: f.old_path,
                status: f.status,
                additions: f.additions,
                deletions: f.deletions,
                binary: f.binary,
            })
            .collect(),
        additions: compare.additions,
        deletions: compare.deletions,
        truncated: compare.truncated,
        error: compare.error,
    }
}

fn to_pb_commit(c: git::RepoCommit) -> RepoCommit {
    RepoCommit {
        oid: c.oid,
        short: c.short,
        parents: c.parents,
        author: c.author,
        email: c.email,
        timestamp: c.timestamp,
        refs: c.refs,
        ref_count: c.ref_count,
        subject: c.subject,
    }
}

fn to_pb_log(log: git::RepoLog) -> RepoLog {
    RepoLog {
        graph: log
            .graph
            .into_iter()
            .map(|row| GraphRow {
                incoming: row.incoming,
                lane: row.lane,
                through: row.through,
                edges: row
                    .edges
                    .into_iter()
                    .map(|e| GraphEdge {
                        from: e.from,
                        to: e.to,
                    })
                    .collect(),
            })
            .collect(),
        graph_max_lanes: log.graph_max_lanes,
        graph_clipped: log.graph_clipped,
        commits: log.commits.into_iter().map(to_pb_commit).collect(),
        has_more: log.has_more,
        truncated: log.truncated,
        error: log.error,
    }
}

fn to_pb_commit_detail(detail: git::RepoCommitDetail) -> RepoCommitDetail {
    RepoCommitDetail {
        commit: Some(to_pb_commit(detail.commit)),
        body: detail.body,
        files: detail
            .files
            .into_iter()
            .map(|f| RepoCommitFile {
                path: f.path,
                old_path: f.old_path,
                status: f.status,
                additions: f.additions,
                deletions: f.deletions,
                binary: f.binary,
            })
            .collect(),
        additions: detail.additions,
        deletions: detail.deletions,
        patch: detail.patch,
        truncated: detail.truncated,
        error: detail.error,
    }
}

fn to_pb_blame(blame: git::RepoBlame) -> RepoBlame {
    RepoBlame {
        commits: blame
            .commits
            .into_iter()
            .map(|c| BlameCommit {
                oid: c.oid,
                short: c.short,
                author: c.author,
                email: c.email,
                author_time: c.author_time,
                summary: c.summary,
                uncommitted: c.uncommitted,
                previous_oid: c.previous_oid,
                previous_path: c.previous_path,
            })
            .collect(),
        spans: blame
            .spans
            .into_iter()
            .map(|s| BlameSpan {
                start_line: s.start_line,
                line_count: s.line_count,
                commit_index: s.commit_index,
                orig_line: s.orig_line,
            })
            .collect(),
        oldest_time: blame.oldest_time,
        newest_time: blame.newest_time,
        truncated: blame.truncated,
        error: blame.error,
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
        Ok(Response::new(to_pb_log(
            Git::log(req.root, req.scope, req.limit, req.skip, req.owner).await,
        )))
    }

    async fn resume_history(
        &self,
        req: Request<GitResumeHistoryRequest>,
    ) -> Result<Response<BoolValue>, Status> {
        let req = req.into_inner();
        let value = Git::resume_history(req.root, req.scope, req.count, req.owner).await;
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
        let value = Git::commit_file_diff(
            req.root,
            req.oid,
            req.path,
            req.parent_index,
            req.owner,
        )
        .await
        .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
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
            Git::blame(req.root, req.path, req.ignore_whitespace, req.owner).await,
        )))
    }
}
