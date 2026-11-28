//! `GitOpsService` gRPC implementation forwarding explicit Git mutations.

use crate::git_ops::GitOps;
use termlevel_protocol::pb::{
    GitAddWorktreeRequest, GitBranchNameRequest, GitCreateBranchRequest, GitRootRequest,
    GitWorktreePathRequest, StringValue, git_ops_service_server::GitOpsService,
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

    async fn delete_branch(
        &self,
        req: Request<GitBranchNameRequest>,
    ) -> Result<Response<StringValue>, Status> {
        let req = req.into_inner();
        let value = GitOps::delete_branch(req.root, req.name)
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
}
