//! Push-driven bidirectional `WatchViewport` client subscription: applies row
//! deltas, reconstructs accessible text locally, caches Kitty image pixels, and
//! sends `AckSeq` credit backpressure off the UI thread.

use super::{SessionHandle, convert_hits};
use crate::{
    core_client::{CoreClient, RpcChannel, convert, viewport_client},
    terminal::{FrameMeta, GridRun, SearchHit, WindowSnap, build_accessible_text_rows},
};
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};
use termlevel_protocol::{
    ImageKey, Rgb,
    delta::apply_delta_arc,
    input::{Cursor, ImagePlacement},
    pb::{
        ViewportCommand, ViewportSeek, ViewportSubscribe, ViewportUpdate, viewport_command::Payload,
    },
};
use tokio::{
    sync::{Notify, mpsc, oneshot},
    task::JoinHandle,
};
use tokio_stream::{StreamExt, wrappers::UnboundedReceiverStream};

pub(crate) struct ViewportFrame {
    pub(crate) seq: u64,
    pub(crate) snap: Arc<WindowSnap>,
    pub(crate) origin: usize,
    pub(crate) pinned: bool,
    pub(crate) count: usize,
    pub(crate) rows: usize,
    pub(crate) cols: u16,
    pub(crate) alternate: bool,
    pub(crate) render_held: bool,
    pub(crate) output_hits: Option<Vec<SearchHit>>,
    pub(crate) reveal_origin: Option<usize>,
}

struct SharedState {
    seq: AtomicU64,
    next_frame_seq: AtomicU64,
    closed: AtomicBool,
    latest: Mutex<Option<ViewportFrame>>,
    frame_notify: Arc<Notify>,
}

struct ActiveStream {
    cmd_tx: mpsc::UnboundedSender<ViewportCommand>,
    task: JoinHandle<()>,
    conn_epoch: u64,
    session_gen: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ReattachState {
    Unchanged,
    Resumed,
    HostReconnected,
}

pub(crate) struct ViewportSubscription {
    session: Arc<SessionHandle>,
    shared: Arc<SharedState>,
    active: Mutex<ActiveStream>,
}

impl Drop for ViewportSubscription {
    fn drop(&mut self) {
        self.active.lock().unwrap().task.abort();
    }
}

impl ViewportSubscription {
    pub(crate) fn notifier(&self) -> Arc<Notify> {
        self.shared.frame_notify.clone()
    }

    pub(crate) fn wake(&self) {
        self.shared.frame_notify.notify_one();
    }

    pub(crate) fn has_unread(&self, applied_seq: u64) -> bool {
        self.shared.seq.load(Ordering::Acquire) > applied_seq
    }

    pub(crate) fn take_latest(&self) -> Option<ViewportFrame> {
        self.shared.latest.lock().unwrap().take()
    }

    pub(crate) fn seek(&self, origin: usize, pinned: bool, user: bool) {
        let _ = self.active.lock().unwrap().cmd_tx.send(ViewportCommand {
            payload: Some(Payload::Seek(ViewportSeek {
                origin: origin as u64,
                pinned,
                user,
            })),
        });
    }

    pub(crate) fn tick_images(&self, elapsed_ms: u64) {
        let _ = self.active.lock().unwrap().cmd_tx.send(ViewportCommand {
            payload: Some(Payload::TickImagesMs(elapsed_ms)),
        });
    }

    /// Stops the background `WatchViewport` stream while the terminal surface is
    /// hidden, dropping buffered frames until `ensure_subscribed` resumes it.
    pub(crate) fn pause(&self) {
        let active = self.active.lock().unwrap();
        if self.shared.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        active.task.abort();
        *self.shared.latest.lock().unwrap() = None;
    }

    /// Re-subscribes `WatchViewport` non-blockingly when the owning host has
    /// reconnected (new `connect_epoch`) or the stream was previously paused/closed,
    /// while the session is still live on that daemon.
    pub(crate) fn ensure_subscribed(&self, origin: usize, pinned: bool) -> ReattachState {
        if !self.session.is_host_connected() {
            return ReattachState::Unchanged;
        }
        let epoch = self.session.host_connect_epoch();
        let session_gen = self.session.session_generation();
        let mut active = self.active.lock().unwrap();
        let closed = self.shared.closed.load(Ordering::Acquire);
        let host_changed = active.conn_epoch != epoch || active.session_gen != session_gen;
        if !closed && !host_changed {
            return ReattachState::Unchanged;
        }
        if !self.session.is_session_live() {
            return ReattachState::Unchanged;
        }
        let Ok(channel) = self.session.client.live_channel() else {
            return ReattachState::Unchanged;
        };
        active.task.abort();
        self.shared.closed.store(false, Ordering::Release);

        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel::<ViewportCommand>();
        let _ = cmd_tx.send(ViewportCommand {
            payload: Some(Payload::Subscribe(ViewportSubscribe {
                session_id: self.session.id.clone(),
                origin: origin as u64,
                pinned,
            })),
        });
        let handle = self.session.clone();
        let ack_tx = cmd_tx.clone();
        let bg_shared = self.shared.clone();
        let task = self.session.client.runtime().spawn(async move {
            run_viewport_loop(handle, channel, cmd_rx, ack_tx, bg_shared, None).await;
        });
        active.cmd_tx = cmd_tx;
        active.task = task;
        active.conn_epoch = epoch;
        active.session_gen = session_gen;
        if host_changed {
            ReattachState::HostReconnected
        } else {
            ReattachState::Resumed
        }
    }
}

impl SessionHandle {
    pub(crate) fn subscribe_viewport(
        self: &Arc<Self>,
    ) -> Result<(ViewportSubscription, ViewportFrame), String> {
        let channel = self.client.live_channel()?;
        let conn_epoch = self.host_connect_epoch();
        let session_gen = self.session_generation();
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel::<ViewportCommand>();
        let _ = cmd_tx.send(ViewportCommand {
            payload: Some(Payload::Subscribe(ViewportSubscribe {
                session_id: self.id.clone(),
                origin: 0,
                pinned: true,
            })),
        });

        let shared = Arc::new(SharedState {
            seq: AtomicU64::new(0),
            next_frame_seq: AtomicU64::new(0),
            closed: AtomicBool::new(false),
            latest: Mutex::new(None),
            frame_notify: Arc::new(Notify::new()),
        });
        let (init_tx, init_rx) = oneshot::channel::<Result<ViewportFrame, String>>();

        let handle = self.clone();
        let ack_tx = cmd_tx.clone();
        let bg_shared = shared.clone();
        let task = self.client.runtime().spawn(async move {
            run_viewport_loop(handle, channel, cmd_rx, ack_tx, bg_shared, Some(init_tx)).await;
        });

        let initial = self.client.runtime().block_on(async move {
            match tokio::time::timeout(Duration::from_secs(5), init_rx).await {
                Ok(Ok(res)) => res,
                Ok(Err(_)) => Err("Viewport stream closed before initial snapshot".into()),
                Err(_) => Err("Timed out waiting for initial viewport snapshot".into()),
            }
        });

        match initial {
            Ok(frame) => Ok((
                ViewportSubscription {
                    session: self.clone(),
                    shared,
                    active: Mutex::new(ActiveStream {
                        cmd_tx,
                        task,
                        conn_epoch,
                        session_gen,
                    }),
                },
                frame,
            )),
            Err(err) => {
                task.abort();
                Err(err)
            }
        }
    }
}

async fn run_viewport_loop(
    session: Arc<SessionHandle>,
    channel: RpcChannel,
    cmd_rx: mpsc::UnboundedReceiver<ViewportCommand>,
    ack_tx: mpsc::UnboundedSender<ViewportCommand>,
    shared: Arc<SharedState>,
    mut init_tx: Option<oneshot::Sender<Result<ViewportFrame, String>>>,
) {
    let resp = match viewport_client(channel.clone())
        .watch_viewport(UnboundedReceiverStream::new(cmd_rx))
        .await
    {
        Ok(r) => r,
        Err(status) => {
            shared.closed.store(true, Ordering::Release);
            if let Some(tx) = init_tx.take() {
                let _ = tx.send(Err(status.message().to_owned()));
            }
            return;
        }
    };

    let mut stream = resp.into_inner();
    let mut local_rows: Vec<Arc<[GridRun]>> = Vec::new();
    while let Some(item) = stream.next().await {
        let update = match item {
            Ok(u) => u,
            Err(status) => {
                shared.closed.store(true, Ordering::Release);
                if let Some(tx) = init_tx.take() {
                    let _ = tx.send(Err(status.message().to_owned()));
                }
                return;
            }
        };

        let server_seq = update.seq;
        let mut frame = decode_frame(
            &session.client,
            &channel,
            &session.id,
            &mut local_rows,
            update,
        )
        .await;
        session
            .render_held
            .store(frame.render_held, Ordering::Release);
        session
            .mouse_enabled
            .store(frame.mouse_enabled_flag, Ordering::Release);
        session
            .mouse_shift_capture
            .store(frame.mouse_shift_capture_flag, Ordering::Release);

        // Immediately send credit ACK using the server's stream sequence number.
        let _ = ack_tx.send(ViewportCommand {
            payload: Some(Payload::AckSeq(server_seq)),
        });

        // Client-side monotonic frame sequence stays increasing across reconnects.
        let client_seq = shared.next_frame_seq.fetch_add(1, Ordering::AcqRel) + 1;
        frame.frame.seq = client_seq;

        if let Some(tx) = init_tx.take() {
            shared.seq.store(client_seq, Ordering::Release);
            let _ = tx.send(Ok(frame.frame));
        } else {
            *shared.latest.lock().unwrap() = Some(frame.frame);
            shared.seq.store(client_seq, Ordering::Release);
            shared.frame_notify.notify_one();
        }
    }
    shared.closed.store(true, Ordering::Release);
    shared.frame_notify.notify_one();
}

struct DecodedFrame {
    frame: ViewportFrame,
    render_held: bool,
    mouse_enabled_flag: bool,
    mouse_shift_capture_flag: bool,
}

async fn decode_frame(
    client: &CoreClient,
    channel: &RpcChannel,
    session_id: &str,
    local_rows: &mut Vec<Arc<[GridRun]>>,
    update: ViewportUpdate,
) -> DecodedFrame {
    *local_rows = apply_delta_arc(
        local_rows,
        update.rows as usize,
        &update.styles,
        update.delta.as_ref(),
        convert::to_grid_run,
    );
    let text = build_accessible_text_rows(local_rows, update.cols as usize);

    let mut images = Vec::with_capacity(update.images.len());
    for p in update.images {
        let key = ImageKey {
            id: p.id,
            generation: p.generation,
        };
        if let Some(pixels) = client
            .resolve_image_async(channel.clone(), session_id.to_owned(), key)
            .await
        {
            images.push(ImagePlacement {
                id: p.id,
                generation: p.generation,
                layer: p.layer,
                z: p.z,
                column: p.column,
                row: p.row,
                columns: p.columns,
                rows: p.rows,
                offset_x: p.offset_x,
                offset_y: p.offset_y,
                width: p.width,
                height: p.height,
                source_x: p.source_x,
                source_y: p.source_y,
                source_width: p.source_width,
                source_height: p.source_height,
                pixels,
            });
        }
    }

    let rows = local_rows.clone();

    let c = update.cursor.unwrap_or_default();
    let cursor = Cursor {
        visible: c.visible,
        blinking: c.blinking,
        style: c.style,
        position: c.has_position.then_some((c.col as u16, c.row as u16)),
        password_input: c.password_input,
        wide_tail: c.wide_tail,
    };
    let cursor_color = c.color.map(|rgb| Rgb {
        r: rgb.r as u8,
        g: rgb.g as u8,
        b: rgb.b as u8,
    });

    let snap = Arc::new(WindowSnap {
        frame_id: update.frame_id,
        frame: FrameMeta {
            cols: update.cols as u16,
            rows: update.rows as u16,
            cursor,
            cursor_color,
        },
        origin: update.origin as usize,
        count: update.count as usize,
        alternate: update.alternate,
        rows,
        images,
        text,
    });

    DecodedFrame {
        render_held: update.render_held,
        mouse_enabled_flag: update.mouse_enabled,
        mouse_shift_capture_flag: update.mouse_shift_capture,
        frame: ViewportFrame {
            seq: update.seq,
            snap,
            origin: update.origin as usize,
            pinned: update.pinned,
            count: update.count as usize,
            rows: update.rows as usize,
            cols: update.cols as u16,
            alternate: update.alternate,
            render_held: update.render_held,
            output_hits: update.output_hits.map(|list| convert_hits(list.hits)),
            reveal_origin: update.reveal_origin.map(|v| v as usize),
        },
    }
}
