//! Push-driven bidirectional `WatchViewport` client subscription: applies row
//! deltas, reconstructs accessible text locally, caches Kitty image pixels, and
//! sends `AckSeq` credit backpressure off the UI thread.

use super::{SessionHandle, convert_hits};
use crate::{
    core_client::{CoreClient, convert, viewport_client},
    terminal::{FrameMeta, SearchHit, WindowSnap},
};
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use termlevel_ghostty_vt::{Color as Rgb, Cursor, ImagePlacement};
use termlevel_protocol::{
    GridRun as ProtoGridRun, ImageKey,
    delta::{apply_delta, build_accessible_text},
    pb::{
        ViewportCommand, ViewportSeek, ViewportSubscribe, ViewportUpdate, viewport_command::Payload,
    },
};
use tokio::{
    sync::{mpsc, oneshot},
    task::JoinHandle,
};
use tokio_stream::{StreamExt, wrappers::UnboundedReceiverStream};
use tonic::transport::Channel;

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
    latest: Mutex<Option<ViewportFrame>>,
    error: Mutex<Option<String>>,
}

pub(crate) struct ViewportSubscription {
    cmd_tx: mpsc::UnboundedSender<ViewportCommand>,
    shared: Arc<SharedState>,
    task: JoinHandle<()>,
}

impl Drop for ViewportSubscription {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl ViewportSubscription {
    pub(crate) fn has_unread(&self, applied_seq: u64) -> bool {
        self.shared.seq.load(Ordering::Acquire) > applied_seq
    }

    pub(crate) fn take_latest(&self) -> Result<Option<ViewportFrame>, String> {
        if let Some(frame) = self.shared.latest.lock().unwrap().take() {
            return Ok(Some(frame));
        }
        if let Some(err) = self.shared.error.lock().unwrap().take() {
            return Err(err);
        }
        Ok(None)
    }

    pub(crate) fn seek(&self, origin: usize, pinned: bool, user: bool) {
        let _ = self.cmd_tx.send(ViewportCommand {
            payload: Some(Payload::Seek(ViewportSeek {
                origin: origin as u64,
                pinned,
                user,
            })),
        });
    }

    pub(crate) fn tick_images(&self, elapsed_ms: u64) {
        let _ = self.cmd_tx.send(ViewportCommand {
            payload: Some(Payload::TickImagesMs(elapsed_ms)),
        });
    }
}

impl SessionHandle {
    pub(crate) fn subscribe_viewport(
        self: &Arc<Self>,
    ) -> Result<(ViewportSubscription, ViewportFrame), String> {
        let channel = self.client.channel()?;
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
            latest: Mutex::new(None),
            error: Mutex::new(None),
        });
        let (init_tx, init_rx) = oneshot::channel::<Result<ViewportFrame, String>>();

        let handle = self.clone();
        let ack_tx = cmd_tx.clone();
        let bg_shared = shared.clone();
        let task = self.client.runtime().spawn(async move {
            run_viewport_loop(handle, channel, cmd_rx, ack_tx, bg_shared, init_tx).await;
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
                    cmd_tx,
                    shared,
                    task,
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
    channel: Channel,
    cmd_rx: mpsc::UnboundedReceiver<ViewportCommand>,
    ack_tx: mpsc::UnboundedSender<ViewportCommand>,
    shared: Arc<SharedState>,
    init_tx: oneshot::Sender<Result<ViewportFrame, String>>,
) {
    let mut init_tx = Some(init_tx);
    let resp = match viewport_client(channel.clone())
        .watch_viewport(UnboundedReceiverStream::new(cmd_rx))
        .await
    {
        Ok(r) => r,
        Err(status) => {
            let err = status.message().to_owned();
            if let Some(tx) = init_tx.take() {
                let _ = tx.send(Err(err));
            } else {
                *shared.error.lock().unwrap() = Some(err);
            }
            return;
        }
    };

    let mut stream = resp.into_inner();
    let mut local_rows: Vec<Vec<ProtoGridRun>> = Vec::new();
    while let Some(item) = stream.next().await {
        let update = match item {
            Ok(u) => u,
            Err(status) => {
                let err = status.message().to_owned();
                if let Some(tx) = init_tx.take() {
                    let _ = tx.send(Err(err));
                } else {
                    *shared.error.lock().unwrap() = Some(err);
                }
                return;
            }
        };

        let frame = decode_frame(
            session.client,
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

        // Immediately send credit ACK so the server can pipeline the next dirty frame.
        let seq = frame.frame.seq;
        let _ = ack_tx.send(ViewportCommand {
            payload: Some(Payload::AckSeq(seq)),
        });

        if let Some(tx) = init_tx.take() {
            shared.seq.store(seq, Ordering::Release);
            let _ = tx.send(Ok(frame.frame));
        } else {
            *shared.latest.lock().unwrap() = Some(frame.frame);
            shared.seq.store(seq, Ordering::Release);
        }
    }
}

struct DecodedFrame {
    frame: ViewportFrame,
    render_held: bool,
    mouse_enabled_flag: bool,
}

async fn decode_frame(
    client: &'static CoreClient,
    channel: &Channel,
    session_id: &str,
    local_rows: &mut Vec<Vec<ProtoGridRun>>,
    update: ViewportUpdate,
) -> DecodedFrame {
    *local_rows = apply_delta(
        local_rows,
        update.rows as usize,
        &update.styles,
        update.delta.as_ref(),
    );
    let text = build_accessible_text(local_rows, update.cols as usize);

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

    let rows = local_rows
        .iter()
        .map(|row| {
            row.iter()
                .cloned()
                .map(convert::to_grid_run)
                .collect::<Vec<_>>()
        })
        .collect();

    let c = update.cursor.unwrap_or_default();
    let cursor = Cursor {
        visible: c.visible,
        blinking: c.blinking,
        style: c.style,
        position: c.has_position.then_some((c.col as u16, c.row as u16)),
        password_input: false,
        wide_tail: false,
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
