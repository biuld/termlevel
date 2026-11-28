//! Bidirectional gRPC `WatchDirs` and `WatchFiles` client stream management.
//!
//! Dropping or closing a subscription tears down its gRPC stream, causing
//! `termleveld` to drop the underlying OS watcher immediately.

use crate::{
    core_client::{host_client, transport::files_client},
    files::WatchNote,
};
use std::{
    collections::{BTreeSet, HashMap},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
    },
};
use termlevel_protocol::pb::{
    DirWatchCommand, FileWatchCommand, dir_watch_event::Payload as DirPayload,
    file_watch_event::Payload as FilePayload,
};
use tokio::{
    sync::{Notify, mpsc, oneshot},
    task::JoinHandle,
};
use tokio_stream::{StreamExt, wrappers::UnboundedReceiverStream};

fn lock<'a, T>(mutex: &'a Mutex<T>) -> std::sync::MutexGuard<'a, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct DirStream {
    tx: mpsc::UnboundedSender<DirWatchCommand>,
    pending_acks: Arc<Mutex<HashMap<u64, oneshot::Sender<Vec<WatchNote>>>>>,
    reader: JoinHandle<()>,
}

impl Drop for DirStream {
    fn drop(&mut self) {
        self.reader.abort();
        lock(&self.pending_acks).clear();
    }
}

struct DirSlot {
    host_id: Option<String>,
    closed: AtomicBool,
    next_req: AtomicU64,
    ready: Arc<Mutex<BTreeSet<String>>>,
    notify: Arc<Notify>,
    stream: Mutex<Option<DirStream>>,
}

struct FileStream {
    tx: mpsc::UnboundedSender<FileWatchCommand>,
    pending_acks: Arc<Mutex<HashMap<u64, oneshot::Sender<()>>>>,
    reader: JoinHandle<()>,
}

impl Drop for FileStream {
    fn drop(&mut self) {
        self.reader.abort();
        lock(&self.pending_acks).clear();
    }
}

struct FileSlot {
    host_id: Option<String>,
    closed: AtomicBool,
    next_req: AtomicU64,
    ready: Arc<Mutex<BTreeSet<String>>>,
    notify: Arc<Notify>,
    stream: Mutex<Option<FileStream>>,
}

static NEXT_DIR_ID: AtomicU32 = AtomicU32::new(1);
static DIR_SLOTS: OnceLock<Mutex<HashMap<u32, Arc<DirSlot>>>> = OnceLock::new();
static NEXT_FILE_ID: AtomicU32 = AtomicU32::new(1);
static FILE_SLOTS: OnceLock<Mutex<HashMap<u32, Arc<FileSlot>>>> = OnceLock::new();

fn dir_slots() -> &'static Mutex<HashMap<u32, Arc<DirSlot>>> {
    DIR_SLOTS.get_or_init(Default::default)
}

fn file_slots() -> &'static Mutex<HashMap<u32, Arc<FileSlot>>> {
    FILE_SLOTS.get_or_init(Default::default)
}

pub(crate) fn dir_open(host_id: Option<String>) -> u32 {
    let id = NEXT_DIR_ID.fetch_add(1, Ordering::Relaxed);
    lock(dir_slots()).insert(
        id,
        Arc::new(DirSlot {
            host_id,
            closed: AtomicBool::new(false),
            next_req: AtomicU64::new(1),
            ready: Arc::new(Mutex::new(BTreeSet::new())),
            notify: Arc::new(Notify::new()),
            stream: Mutex::new(None),
        }),
    );
    id
}

pub(crate) fn dir_close(id: u32) {
    let Some(slot) = lock(dir_slots()).remove(&id) else {
        return;
    };
    slot.closed.store(true, Ordering::Release);
    lock(&slot.stream).take();
    lock(&slot.ready).clear();
    slot.notify.notify_waiters();
}

pub(crate) async fn dir_set(
    id: u32,
    root: String,
    directories: Vec<String>,
) -> Result<Vec<WatchNote>, String> {
    let Some(slot) = lock(dir_slots()).get(&id).cloned() else {
        return Ok(Vec::new());
    };
    if slot.closed.load(Ordering::Acquire) {
        return Ok(Vec::new());
    }
    let req_id = slot.next_req.fetch_add(1, Ordering::Relaxed);
    let (ack_tx, ack_rx) = oneshot::channel();

    let sent = {
        let mut guard = lock(&slot.stream);
        if let Some(stream) = guard.as_ref() {
            lock(&stream.pending_acks).insert(req_id, ack_tx);
            if stream
                .tx
                .send(DirWatchCommand {
                    request_id: req_id,
                    root: root.clone(),
                    directories: directories.clone(),
                })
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

    if sent && let Ok(notes) = ack_rx.await {
        return Ok(notes);
    }
    if slot.closed.load(Ordering::Acquire) {
        return Ok(Vec::new());
    }

    let cli = host_client(slot.host_id.as_deref())?;
    let (ch, _) = cli.workspace_channel_async().await?;
    let slot_for_open = slot.clone();
    let (open_tx, open_rx) = oneshot::channel();
    cli.runtime().spawn(async move {
        let res = open_dir_stream_and_send(ch, slot_for_open, root, directories).await;
        let _ = open_tx.send(res);
    });
    open_rx
        .await
        .map_err(|_| "Directory watch stream failed.".to_owned())?
}

async fn open_dir_stream_and_send(
    ch: tonic::transport::Channel,
    slot: Arc<DirSlot>,
    root: String,
    directories: Vec<String>,
) -> Result<Vec<WatchNote>, String> {
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let resp = files_client(ch)
        .watch_dirs(UnboundedReceiverStream::new(cmd_rx))
        .await
        .map_err(|e| e.message().to_owned())?;
    let mut inbound = resp.into_inner();

    let pending_acks: Arc<Mutex<HashMap<u64, oneshot::Sender<Vec<WatchNote>>>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let reader_acks = pending_acks.clone();
    let reader_ready = slot.ready.clone();
    let reader_notify = slot.notify.clone();
    let reader = tokio::spawn(async move {
        while let Some(Ok(event)) = inbound.next().await {
            match event.payload {
                Some(DirPayload::Ack(ack)) => {
                    let notes = ack
                        .notes
                        .into_iter()
                        .map(|n| WatchNote {
                            directory: n.directory,
                            message: n.message,
                        })
                        .collect();
                    if let Some(tx) = lock(&reader_acks).remove(&ack.request_id) {
                        let _ = tx.send(notes);
                    }
                }
                Some(DirPayload::Changed(list)) if !list.values.is_empty() => {
                    lock(&reader_ready).extend(list.values);
                    reader_notify.notify_waiters();
                }
                _ => {}
            }
        }
        lock(&reader_acks).clear();
    });

    if slot.closed.load(Ordering::Acquire) {
        reader.abort();
        return Ok(Vec::new());
    }

    let req_id = slot.next_req.fetch_add(1, Ordering::Relaxed);
    let (ack_tx, ack_rx) = oneshot::channel();
    lock(&pending_acks).insert(req_id, ack_tx);
    let send_ok = cmd_tx
        .send(DirWatchCommand {
            request_id: req_id,
            root,
            directories,
        })
        .is_ok();

    *lock(&slot.stream) = Some(DirStream {
        tx: cmd_tx,
        pending_acks,
        reader,
    });

    if !send_ok {
        return Err("Directory watch stream closed.".into());
    }
    ack_rx
        .await
        .map_err(|_| "Directory watch stream disconnected.".to_owned())
}

pub(crate) async fn dir_next(id: u32) -> Result<Vec<String>, String> {
    let Some(slot) = lock(dir_slots()).get(&id).cloned() else {
        return Ok(Vec::new());
    };
    Ok(await_ready(&slot.closed, &slot.ready, &slot.notify).await)
}

pub(crate) fn file_open(host_id: Option<String>) -> u32 {
    let id = NEXT_FILE_ID.fetch_add(1, Ordering::Relaxed);
    lock(file_slots()).insert(
        id,
        Arc::new(FileSlot {
            host_id,
            closed: AtomicBool::new(false),
            next_req: AtomicU64::new(1),
            ready: Arc::new(Mutex::new(BTreeSet::new())),
            notify: Arc::new(Notify::new()),
            stream: Mutex::new(None),
        }),
    );
    id
}

pub(crate) fn file_close(id: u32) {
    let Some(slot) = lock(file_slots()).remove(&id) else {
        return;
    };
    slot.closed.store(true, Ordering::Release);
    lock(&slot.stream).take();
    lock(&slot.ready).clear();
    slot.notify.notify_waiters();
}

pub(crate) async fn file_set(id: u32, root: String, paths: Vec<String>) -> Result<(), String> {
    let Some(slot) = lock(file_slots()).get(&id).cloned() else {
        return Ok(());
    };
    if slot.closed.load(Ordering::Acquire) {
        return Ok(());
    }
    let req_id = slot.next_req.fetch_add(1, Ordering::Relaxed);
    let (ack_tx, ack_rx) = oneshot::channel();

    let sent = {
        let mut guard = lock(&slot.stream);
        if let Some(stream) = guard.as_ref() {
            lock(&stream.pending_acks).insert(req_id, ack_tx);
            if stream
                .tx
                .send(FileWatchCommand {
                    request_id: req_id,
                    root: root.clone(),
                    paths: paths.clone(),
                })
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

    if sent && ack_rx.await.is_ok() {
        return Ok(());
    }
    if slot.closed.load(Ordering::Acquire) {
        return Ok(());
    }

    let cli = host_client(slot.host_id.as_deref())?;
    let (ch, _) = cli.workspace_channel_async().await?;
    let slot_for_open = slot.clone();
    let (open_tx, open_rx) = oneshot::channel();
    cli.runtime().spawn(async move {
        let res = open_file_stream_and_send(ch, slot_for_open, root, paths).await;
        let _ = open_tx.send(res);
    });
    open_rx
        .await
        .map_err(|_| "File watch stream failed.".to_owned())?
}

async fn open_file_stream_and_send(
    ch: tonic::transport::Channel,
    slot: Arc<FileSlot>,
    root: String,
    paths: Vec<String>,
) -> Result<(), String> {
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let resp = files_client(ch)
        .watch_files(UnboundedReceiverStream::new(cmd_rx))
        .await
        .map_err(|e| e.message().to_owned())?;
    let mut inbound = resp.into_inner();

    let pending_acks: Arc<Mutex<HashMap<u64, oneshot::Sender<()>>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let reader_acks = pending_acks.clone();
    let reader_ready = slot.ready.clone();
    let reader_notify = slot.notify.clone();
    let reader = tokio::spawn(async move {
        while let Some(Ok(event)) = inbound.next().await {
            match event.payload {
                Some(FilePayload::AckRequestId(ack_id)) => {
                    if let Some(tx) = lock(&reader_acks).remove(&ack_id) {
                        let _ = tx.send(());
                    }
                }
                Some(FilePayload::Changed(list)) if !list.values.is_empty() => {
                    lock(&reader_ready).extend(list.values);
                    reader_notify.notify_waiters();
                }
                _ => {}
            }
        }
        lock(&reader_acks).clear();
    });

    if slot.closed.load(Ordering::Acquire) {
        reader.abort();
        return Ok(());
    }

    let req_id = slot.next_req.fetch_add(1, Ordering::Relaxed);
    let (ack_tx, ack_rx) = oneshot::channel();
    lock(&pending_acks).insert(req_id, ack_tx);
    let send_ok = cmd_tx
        .send(FileWatchCommand {
            request_id: req_id,
            root,
            paths,
        })
        .is_ok();

    *lock(&slot.stream) = Some(FileStream {
        tx: cmd_tx,
        pending_acks,
        reader,
    });

    if !send_ok {
        return Err("File watch stream closed.".into());
    }
    ack_rx
        .await
        .map_err(|_| "File watch stream disconnected.".to_owned())
}

pub(crate) async fn file_next(id: u32) -> Result<Vec<String>, String> {
    let Some(slot) = lock(file_slots()).get(&id).cloned() else {
        return Ok(Vec::new());
    };
    Ok(await_ready(&slot.closed, &slot.ready, &slot.notify).await)
}

async fn await_ready(
    closed: &AtomicBool,
    ready: &Mutex<BTreeSet<String>>,
    notify: &Notify,
) -> Vec<String> {
    loop {
        let notified = notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        {
            let mut set = lock(ready);
            if !set.is_empty() {
                return std::mem::take(&mut *set).into_iter().collect();
            }
        }
        if closed.load(Ordering::Acquire) {
            return Vec::new();
        }
        notified.await;
    }
}
