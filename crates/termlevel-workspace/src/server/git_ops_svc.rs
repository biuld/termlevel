//! `GitOpsService` gRPC implementation forwarding explicit Git mutations.

use crate::git_ops::GitOps;
use termlevel_protocol::pb::{
    GitAddWorktreeRequest, GitApplyPatchRequest, GitBranchNameRequest, GitCommitOidRequest,
    GitCommitWriteRequest, GitCreateBranchRequest, GitCreateTagRequest, GitDiscardPathsRequest,
    GitPathsRequest, GitRenameBranchRequest, GitRootRequest, GitStashEntryRequest,
    GitStashPushRequest, GitTagNameRequest, GitWorktreePathRequest, StringValue,
    git_ops_service_server::GitOpsService,
};
use tonic::{Request, Response, Status};

pub(super) struct GitOpsSvc;

fn to_status(error: String) -> Status {
    Status::failed_precondition(error)
}

#[tonic::async_trait]
impl GitOpsService for GitOpsSvc {
    async fn fetch(&self, req: Request<GitRootRequest>) -> Result<Response<StringValue>, Status> {
        let value = GitOps::fetch(req.into_inner().root)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn pull(&self, req: Request<GitRootRequest>) -> Result<Response<StringValue>, Status> {
        let value = GitOps::pull(req.into_inner().root)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn push(&self, req: Request<GitRootRequest>) -> Result<Response<StringValue>, Status> {
        let value = GitOps::push(req.into_inner().root)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn checkout(
        &self,
        req: Request<GitBranchNameRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::checkout(req.root, req.name)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn smart_checkout(
        &self,
        req: Request<GitBranchNameRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::smart_checkout(req.root, req.name)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn create_branch(
        &self,
        req: Request<GitCreateBranchRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::create_branch(req.root, req.name, req.start, req.checkout)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn rename_branch(
        &self,
        req: Request<GitRenameBranchRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::rename_branch(req.root, req.old_name, req.new_name)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn delete_branch(
        &self,
        req: Request<GitBranchNameRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::delete_branch(req.root, req.name, req.force)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn add_worktree(
        &self,
        req: Request<GitAddWorktreeRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::add_worktree(req.root, req.path, req.branch)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn remove_worktree(
        &self,
        req: Request<GitWorktreePathRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::remove_worktree(req.root, req.path)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn lock_worktree(
        &self,
        req: Request<GitWorktreePathRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::lock_worktree(req.root, req.path)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn unlock_worktree(
        &self,
        req: Request<GitWorktreePathRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::unlock_worktree(req.root, req.path)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn prune_worktrees(
        &self,
        req: Request<GitRootRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let value = GitOps::prune_worktrees(req.into_inner().root)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn stage_paths(
        &self,
        req: Request<GitPathsRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::stage_paths(req.root, req.paths)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn unstage_paths(
        &self,
        req: Request<GitPathsRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::unstage_paths(req.root, req.paths)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn discard_paths(
        &self,
        req: Request<GitDiscardPathsRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::discard_paths(req.root, req.paths, req.include_untracked)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn apply_patch(
        &self,
        req: Request<GitApplyPatchRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::apply_patch(req.root, req.patch, req.cached, req.reverse)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn commit_changes(
        &self,
        req: Request<GitCommitWriteRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::commit_changes(req.root, req.message, req.amend)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn stash_push(
        &self,
        req: Request<GitStashPushRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::stash_push(req.root, req.message, req.include_untracked)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn stash_apply(
        &self,
        req: Request<GitStashEntryRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::stash_apply(req.root, req.index)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn stash_pop(
        &self,
        req: Request<GitStashEntryRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::stash_pop(req.root, req.index)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn stash_drop(
        &self,
        req: Request<GitStashEntryRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::stash_drop(req.root, req.index)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn create_tag(
        &self,
        req: Request<GitCreateTagRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::create_tag(req.root, req.name, req.target, req.message)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn delete_tag(
        &self,
        req: Request<GitTagNameRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::delete_tag(req.root, req.name)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn push_tag(
        &self,
        req: Request<GitTagNameRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::push_tag(req.root, req.name)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn cherry_pick(
        &self,
        req: Request<GitCommitOidRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::cherry_pick(req.root, req.oid)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn revert_commit(
        &self,
        req: Request<GitCommitOidRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::revert_commit(req.root, req.oid)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }

    async fn abort_operation(
        &self,
        req: Request<GitRootRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let value = GitOps::abort_operation(req.into_inner().root)
            .await
            .map_err(to_status)?;
        Ok(Response::new(StringValue { value }))
    }
}
