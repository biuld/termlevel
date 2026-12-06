//! `GitService` gRPC implementation forwarding read-only queries and read-lease
//! management to `crate::git`.

use super::WorkspaceHost;
use crate::git::{self, Git, requests::GitQueries};
use std::sync::Arc;
use termlevel_protocol::pb::{
    BlameCommit, BlameSpan, BoolValue, Empty, GitBlameRequest, GitBranchPageRequest,
    GitBranchesRequest, GitCancelReadRequest, GitCommitFileDiffRequest, GitCommitRequest,
    GitDiffRequest, GitFormatPatchRequest, GitIgnoredRequest, GitLogRequest, GitMatchRefsRequest,
    GitOpenLeaseRequest, GitResumeHistoryRequest, GitRootOwnerRequest, GraphEdge, GraphRow,
    RepoBlame, RepoBranch, RepoBranches, RepoCommit, RepoCommitDetail, RepoCommitFile, RepoEntry,
    RepoLog, RepoStatus, RepoWorktree, RepoWorktrees, StringList, StringValue, U32Value,
    git_service_server::GitService,
};
use tonic::{Request, Response, Status};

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
            Git::commit(req.root, req.oid, req.owner).await,
        )))
    }

    async fn commit_file_diff(
        &self,
        req: Request<GitCommitFileDiffRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = Git::commit_file_diff(req.root, req.oid, req.path, req.owner)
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
