//! `GroupService` gRPC implementation with revisioned `WatchGroups` streaming.

use super::CoreHost;
use std::{pin::Pin, sync::Arc};
use termlevel_protocol::pb::{
    Empty, GroupId, GroupInfo, GroupList, SetSessionGroupRequest,
    group_service_server::GroupService,
};
use tokio::sync::mpsc;
use tokio_stream::{Stream, wrappers::ReceiverStream};
use tonic::{Request, Response, Status};

pub(super) struct GroupSvc(pub(super) Arc<CoreHost>);

#[tonic::async_trait]
impl GroupService for GroupSvc {
    type WatchGroupsStream = Pin<Box<dyn Stream<Item = Result<GroupList, Status>> + Send>>;

    async fn list(&self, _req: Request<Empty>) -> Result<Response<GroupList>, Status> {
        let (revision, groups) = self.0.sessions.lock().unwrap().groups_snapshot();
        Ok(Response::new(GroupList { revision, groups }))
    }

    async fn watch_groups(
        &self,
        _req: Request<Empty>,
    ) -> Result<Response<Self::WatchGroupsStream>, Status> {
        let (tx, rx) = mpsc::channel(16);
        let host = self.0.clone();
        tokio::spawn(async move {
            let (notifier, mut last_rev, initial_groups) = {
                let mgr = host.sessions.lock().unwrap();
                let (rev, groups) = mgr.groups_snapshot();
                (mgr.group_notifier(), rev, groups)
            };
            if tx
                .send(Ok(GroupList {
                    revision: last_rev,
                    groups: initial_groups,
                }))
                .await
                .is_err()
            {
                return;
            }
            loop {
                let notified = notifier.notified();
                tokio::pin!(notified);
                notified.as_mut().enable();
                let (rev, groups) = host.sessions.lock().unwrap().groups_snapshot();
                if rev != last_rev {
                    last_rev = rev;
                    if tx
                        .send(Ok(GroupList {
                            revision: rev,
                            groups,
                        }))
                        .await
                        .is_err()
                    {
                        break;
                    }
                    continue;
                }
                tokio::select! {
                    _ = host.stopped() => break,
                    _ = notified => {}
                }
            }
        });
        Ok(Response::new(Box::pin(ReceiverStream::new(rx))))
    }

    async fn upsert(&self, req: Request<GroupInfo>) -> Result<Response<GroupInfo>, Status> {
        let group = self
            .0
            .sessions
            .lock()
            .unwrap()
            .upsert_group(req.into_inner())
            .map_err(Status::invalid_argument)?;
        Ok(Response::new(group))
    }

    async fn remove(&self, req: Request<GroupId>) -> Result<Response<Empty>, Status> {
        let affected = self
            .0
            .sessions
            .lock()
            .unwrap()
            .remove_group(&req.into_inner().group_id);
        for session in affected {
            session.set_group_id(None);
        }
        Ok(Response::new(Empty {}))
    }

    async fn set_session_group(
        &self,
        req: Request<SetSessionGroupRequest>,
    ) -> Result<Response<Empty>, Status> {
        let SetSessionGroupRequest {
            session_id,
            group_id,
        } = req.into_inner();
        let session = self
            .0
            .sessions
            .lock()
            .unwrap()
            .set_entry_group(&session_id, group_id.clone());
        if let Some(session) = session {
            session.set_group_id(group_id);
        }
        Ok(Response::new(Empty {}))
    }
}
