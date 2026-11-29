//! Generic registry for host-scoped bidirectional command/event gRPC Watch streams.

use super::{WatchBuffer, WatchQueue, lock};
use crate::core_client::host_client;
use std::{
    collections::HashMap,
    future::Future,
    pin::Pin,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, AtomicU64, Ordering},
    },
};
use tokio::{
    sync::{mpsc, oneshot},
    task::JoinHandle,
};
use tonic::transport::Channel;

/// Resource definition for a host-scoped bidirectional command/event Watch stream.
pub(crate) trait BidiResource: Send + Sync + 'static {
    type Spec: Clone + Send + 'static;
    type Command: Send + 'static;
    type Ack: Default + Send + 'static;
    type Buffer: WatchBuffer;

    const LABEL: &'static str;

    fn build_command(request_id: u64, spec: Self::Spec) -> Self::Command;

    fn open_stream(
        channel: Channel,
        cmd_rx: mpsc::UnboundedReceiver<Self::Command>,
        pending_acks: Arc<Mutex<HashMap<u64, oneshot::Sender<Self::Ack>>>>,
        queue: Arc<WatchQueue<Self::Buffer>>,
    ) -> Pin<Box<dyn Future<Output = Result<JoinHandle<()>, String>> + Send>>;
}

struct ActiveBidiStream<R: BidiResource> {
    tx: mpsc::UnboundedSender<R::Command>,
    pending_acks: Arc<Mutex<HashMap<u64, oneshot::Sender<R::Ack>>>>,
    reader: JoinHandle<()>,
}

impl<R: BidiResource> Drop for ActiveBidiStream<R> {
    fn drop(&mut self) {
        self.reader.abort();
        lock(&self.pending_acks).clear();
    }
}

struct BidiSlot<R: BidiResource> {
    host_id: Option<String>,
    next_req: AtomicU64,
    queue: Arc<WatchQueue<R::Buffer>>,
    stream: Mutex<Option<ActiveBidiStream<R>>>,
}

/// Registry managing host-scoped bidirectional Watch streams for one resource type.
pub(crate) struct BidiWatchRegistry<R: BidiResource> {
    next_id: AtomicU32,
    slots: Mutex<HashMap<u32, Arc<BidiSlot<R>>>>,
}

impl<R: BidiResource> Default for BidiWatchRegistry<R> {
    fn default() -> Self {
        Self {
            next_id: AtomicU32::new(1),
            slots: Mutex::new(HashMap::new()),
        }
    }
}

impl<R: BidiResource> BidiWatchRegistry<R> {
    pub(crate) fn open(&self, host_id: Option<String>) -> u32 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        lock(&self.slots).insert(
            id,
            Arc::new(BidiSlot {
                host_id,
                next_req: AtomicU64::new(1),
                queue: Arc::new(WatchQueue::default()),
                stream: Mutex::new(None),
            }),
        );
        id
    }

    pub(crate) fn close(&self, id: u32) {
        let Some(slot) = lock(&self.slots).remove(&id) else {
            return;
        };
        slot.queue.close();
        lock(&slot.stream).take();
    }

    pub(crate) async fn set(&self, id: u32, spec: R::Spec) -> Result<R::Ack, String> {
        let Some(slot) = lock(&self.slots).get(&id).cloned() else {
            return Ok(R::Ack::default());
        };
        if slot.queue.is_closed() {
            return Ok(R::Ack::default());
        }

        let req_id = slot.next_req.fetch_add(1, Ordering::Relaxed);
        let (ack_tx, ack_rx) = oneshot::channel();
        let sent = {
            let mut guard = lock(&slot.stream);
            if let Some(stream) = guard.as_ref() {
                lock(&stream.pending_acks).insert(req_id, ack_tx);
                if stream
                    .tx
                    .send(R::build_command(req_id, spec.clone()))
                    .is_ok()
                {
                    true
                } else {
                    lock(&stream.pending_acks).remove(&req_id);
                    guard.take();
                    false
                }
            } else {
                false
            }
        };

        if sent && let Ok(ack) = ack_rx.await {
            return Ok(ack);
        }
        if slot.queue.is_closed() {
            return Ok(R::Ack::default());
        }

        let cli = host_client(slot.host_id.as_deref())?;
        let (ch, _) = cli.workspace_channel_async().await?;
        let slot_for_open = slot.clone();
        let (open_tx, open_rx) = oneshot::channel();
        cli.runtime().spawn(async move {
            let res = open_bidi_stream_and_send::<R>(ch, slot_for_open, spec).await;
            let _ = open_tx.send(res);
        });
        open_rx
            .await
            .map_err(|_| format!("{} stream failed.", R::LABEL))?
    }

    pub(crate) async fn next(&self, id: u32) -> Result<<R::Buffer as WatchBuffer>::Batch, String> {
        let Some(slot) = lock(&self.slots).get(&id).cloned() else {
            return Ok(<R::Buffer as WatchBuffer>::Batch::default());
        };
        Ok(slot.queue.next().await)
    }
}

async fn open_bidi_stream_and_send<R: BidiResource>(
    ch: Channel,
    slot: Arc<BidiSlot<R>>,
    spec: R::Spec,
) -> Result<R::Ack, String> {
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let pending_acks: Arc<Mutex<HashMap<u64, oneshot::Sender<R::Ack>>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let reader = R::open_stream(ch, cmd_rx, pending_acks.clone(), slot.queue.clone()).await?;

    if slot.queue.is_closed() {
        reader.abort();
        return Ok(R::Ack::default());
    }

    let req_id = slot.next_req.fetch_add(1, Ordering::Relaxed);
    let (ack_tx, ack_rx) = oneshot::channel();
    lock(&pending_acks).insert(req_id, ack_tx);
    let send_ok = cmd_tx.send(R::build_command(req_id, spec)).is_ok();

    *lock(&slot.stream) = Some(ActiveBidiStream {
        tx: cmd_tx,
        pending_acks,
        reader,
    });

    if !send_ok {
        return Err(format!("{} stream closed.", R::LABEL));
    }
    ack_rx
        .await
        .map_err(|_| format!("{} stream disconnected.", R::LABEL))
}
