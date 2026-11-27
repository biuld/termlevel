//! NotificationService (with push streaming) and reverse HostBridgeService (OSC 52 clipboard).

use super::CoreHost;
use crate::bridge::HostBridge;
use std::{
    collections::HashMap,
    pin::Pin,
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use termlevel_protocol::pb::{
    DismissNoticeRequest, Empty, HostRequest, HostResponse, NoticeList, ReportGitNoticeRequest,
    ReportNoticeRequest, U64Value, host_bridge_service_server::HostBridgeService,
    host_request::Payload as HostReqPayload, notification_service_server::NotificationService,
};
use tokio::sync::mpsc;
use tokio_stream::{Stream, StreamExt, wrappers::ReceiverStream};
use tonic::{Request, Response, Status, Streaming};

pub(super) struct NoticeSvc(pub(super) Arc<CoreHost>);

#[tonic::async_trait]
impl NotificationService for NoticeSvc {
    type WatchNotificationsStream = Pin<Box<dyn Stream<Item = Result<NoticeList, Status>> + Send>>;

    async fn get_revision(&self, _req: Request<Empty>) -> Result<Response<U64Value>, Status> {
        Ok(Response::new(U64Value {
            value: self.0.notifications.revision(),
        }))
    }

    async fn list(&self, _req: Request<Empty>) -> Result<Response<NoticeList>, Status> {
        let (revision, notices) = self.0.notifications.snapshot();
        Ok(Response::new(NoticeList { revision, notices }))
    }

    async fn watch_notifications(
        &self,
        _req: Request<Empty>,
    ) -> Result<Response<Self::WatchNotificationsStream>, Status> {
        let (tx, rx) = mpsc::channel(16);
        let host = self.0.clone();
        tokio::spawn(async move {
            let notifier = host.notifications.notifier();
            let (mut last_rev, notices) = host.notifications.snapshot();
            if tx
                .send(Ok(NoticeList {
                    revision: last_rev,
                    notices,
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
                let (rev, notices) = host.notifications.snapshot();
                if rev != last_rev {
                    last_rev = rev;
                    if tx
                        .send(Ok(NoticeList {
                            revision: rev,
                            notices,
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
                    _ = &mut notified => {}
                }
            }
        });
        Ok(Response::new(Box::pin(ReceiverStream::new(rx))))
    }

    async fn read_all(&self, _req: Request<Empty>) -> Result<Response<Empty>, Status> {
        self.0.notifications.read_all();
        Ok(Response::new(Empty {}))
    }

    async fn clear(&self, _req: Request<Empty>) -> Result<Response<Empty>, Status> {
        self.0.notifications.clear();
        Ok(Response::new(Empty {}))
    }

    async fn dismiss(&self, req: Request<DismissNoticeRequest>) -> Result<Response<Empty>, Status> {
        self.0.notifications.dismiss(&req.into_inner().id);
        Ok(Response::new(Empty {}))
    }

    async fn report(&self, req: Request<ReportNoticeRequest>) -> Result<Response<Empty>, Status> {
        let req = req.into_inner();
        self.0
            .notifications
            .report(&req.level, &req.title, &req.body);
        Ok(Response::new(Empty {}))
    }

    async fn report_git(
        &self,
        req: Request<ReportGitNoticeRequest>,
    ) -> Result<Response<Empty>, Status> {
        let req = req.into_inner();
        self.0.notifications.report_git(
            &req.level,
            &req.action,
            &req.group_id,
            &req.repo,
            req.branch.as_deref(),
            &req.title,
            &req.body,
        );
        Ok(Response::new(Empty {}))
    }
}

type HostWaiter = Arc<(Mutex<Option<HostResponse>>, Condvar)>;

struct GrpcClientBridge {
    tx: mpsc::UnboundedSender<Result<HostRequest, Status>>,
    next_id: AtomicU64,
    pending: Mutex<HashMap<u64, HostWaiter>>,
    closed: AtomicBool,
}

impl GrpcClientBridge {
    fn new(tx: mpsc::UnboundedSender<Result<HostRequest, Status>>) -> Self {
        Self {
            tx,
            next_id: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
            closed: AtomicBool::new(false),
        }
    }

    fn complete(&self, resp: HostResponse) {
        if let Some(waiter) = self.pending.lock().unwrap().remove(&resp.id) {
            let (lock, cvar) = &*waiter;
            *lock.lock().unwrap() = Some(resp);
            cvar.notify_all();
        }
    }

    fn close(&self) {
        self.closed.store(true, Ordering::Release);
        let pending = std::mem::take(&mut *self.pending.lock().unwrap());
        for (id, waiter) in pending {
            let (lock, cvar) = &*waiter;
            *lock.lock().unwrap() = Some(HostResponse {
                id,
                ok: false,
                error: "client disconnected".into(),
                clipboard_text: None,
            });
            cvar.notify_all();
        }
    }

    fn call(&self, payload: HostReqPayload) -> Result<HostResponse, String> {
        if self.closed.load(Ordering::Acquire) {
            return Err("client disconnected".into());
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let waiter: HostWaiter = Arc::new((Mutex::new(None), Condvar::new()));
        self.pending.lock().unwrap().insert(id, waiter.clone());
        if self
            .tx
            .send(Ok(HostRequest {
                id,
                payload: Some(payload),
            }))
            .is_err()
        {
            self.pending.lock().unwrap().remove(&id);
            return Err("host bridge closed".into());
        }
        let (lock, cvar) = &*waiter;
        let mut guard = lock.lock().unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        while guard.is_none() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                drop(guard);
                self.pending.lock().unwrap().remove(&id);
                return Err("timed out waiting for client host bridge".into());
            }
            let (next, result) = cvar.wait_timeout(guard, remaining).unwrap();
            guard = next;
            if result.timed_out() && guard.is_none() {
                drop(guard);
                self.pending.lock().unwrap().remove(&id);
                return Err("timed out waiting for client host bridge".into());
            }
        }
        let resp = guard.take().unwrap();
        if resp.ok { Ok(resp) } else { Err(resp.error) }
    }
}

impl HostBridge for GrpcClientBridge {
    fn clipboard_read(&self, granted: bool) -> Result<String, String> {
        let resp = self.call(HostReqPayload::ClipboardReadGranted(granted))?;
        resp.clipboard_text
            .ok_or_else(|| "missing clipboard text".to_owned())
    }

    fn clipboard_write(&self, text: &str) -> Result<(), String> {
        self.call(HostReqPayload::ClipboardWriteText(text.to_owned()))?;
        Ok(())
    }
}

pub(super) struct HostBridgeSvc(pub(super) Arc<CoreHost>);

#[tonic::async_trait]
impl HostBridgeService for HostBridgeSvc {
    type AttachStream = Pin<Box<dyn Stream<Item = Result<HostRequest, Status>> + Send>>;

    async fn attach(
        &self,
        req: Request<Streaming<HostResponse>>,
    ) -> Result<Response<Self::AttachStream>, Status> {
        let mut incoming = req.into_inner();
        let (tx, rx) = mpsc::unbounded_channel();
        let bridge = Arc::new(GrpcClientBridge::new(tx));
        let cid = self.0.clipboard.register(bridge.clone());
        let host = self.0.clone();

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = host.stopped() => break,
                    item = incoming.next() => match item {
                        Some(Ok(resp)) => bridge.complete(resp),
                        Some(Err(_)) | None => break,
                    }
                }
            }
            bridge.close();
            host.clipboard.unregister(cid);
        });

        let out = tokio_stream::wrappers::UnboundedReceiverStream::new(rx);
        Ok(Response::new(Box::pin(out)))
    }
}
