//! Push-driven viewport streaming with row-level delta encoding, scroll detection,
//! frame-local style palette, and ACK credit backpressure.

use super::CoreHost;
use crate::{sessions::Session, terminal::window::CachedKey, window::Window};
use std::{
    pin::Pin,
    sync::{Arc, atomic::Ordering},
    time::Duration,
};
use termlevel_protocol::{
    ImageKey,
    delta::ViewportDeltaEncoder,
    pb::{
        FetchImageRequest, ImageData, OutputHitsList, ViewportCommand, ViewportUpdate,
        viewport_command::Payload, viewport_service_server::ViewportService,
    },
};
use tokio::sync::mpsc;
use tokio_stream::{Stream, StreamExt, wrappers::ReceiverStream};
use tonic::{Request, Response, Status, Streaming};

pub(super) struct ViewportSvc(pub(super) Arc<CoreHost>);

#[tonic::async_trait]
impl ViewportService for ViewportSvc {
    type WatchViewportStream = Pin<Box<dyn Stream<Item = Result<ViewportUpdate, Status>> + Send>>;

    async fn watch_viewport(
        &self,
        req: Request<Streaming<ViewportCommand>>,
    ) -> Result<Response<Self::WatchViewportStream>, Status> {
        let mut incoming = req.into_inner();
        let (tx, rx) = mpsc::channel(16);
        let host = self.0.clone();

        tokio::spawn(async move {
            let Some(Ok(first)) = incoming.next().await else {
                return;
            };
            let Some(Payload::Subscribe(sub)) = first.payload else {
                let _ = tx
                    .send(Err(Status::invalid_argument(
                        "first ViewportCommand must be Subscribe",
                    )))
                    .await;
                return;
            };
            let lookup = host.sessions.lock().unwrap().get(&sub.session_id);
            let session = match lookup {
                Ok(s) => s,
                Err(err) => {
                    let _ = tx.send(Err(Status::not_found(err))).await;
                    return;
                }
            };

            let mut window = Window::default();
            window.origin = sub.origin as usize;
            window.pinned = sub.pinned;
            let mut encoder = ViewportDeltaEncoder::default();
            let mut cached: Option<CachedKey> = None;
            let mut last_output_hits: Vec<termlevel_protocol::pb::SearchHit> = Vec::new();
            let mut seq: u64 = 0;
            let mut in_flight: Option<u64> = None;
            let mut dirty = true;
            let mut user_seek = false;
            let mut last_revision = session.revision.load(Ordering::Acquire);
            let mut last_input_epoch = session.input_epoch.load(Ordering::Acquire);
            let mut held_retry = false;

            let notify = session.notify.clone();
            let mut pace = tokio::time::interval(Duration::from_millis(8));
            pace.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

            // Emit initial full frame immediately on subscribe.
            if let Some(update) = capture_update(
                &session,
                &mut window,
                &mut encoder,
                &mut cached,
                &mut last_output_hits,
                false,
                &mut seq,
                &mut held_retry,
            ) {
                in_flight = Some(update.seq);
                dirty = false;
                if tx.send(Ok(update)).await.is_err() {
                    return;
                }
            }

            loop {
                if session.is_closed() {
                    break;
                }
                // Re-check atomic counters before parking so notify_waiters() never races.
                let cur_rev = session.revision.load(Ordering::Acquire);
                let cur_epoch = session.input_epoch.load(Ordering::Acquire);
                if cur_epoch != last_input_epoch {
                    last_input_epoch = cur_epoch;
                    window.pin();
                    dirty = true;
                }
                if cur_rev != last_revision {
                    last_revision = cur_rev;
                    dirty = true;
                }

                if !(dirty && in_flight.is_none()) {
                    let notified = notify.notified();
                    tokio::pin!(notified);
                    notified.as_mut().enable();
                    // Re-check after registering the waiter to eliminate lost wakeups.
                    if session.revision.load(Ordering::Acquire) != last_revision
                        || session.input_epoch.load(Ordering::Acquire) != last_input_epoch
                    {
                        dirty = true;
                        continue;
                    }
                    tokio::select! {
                        _ = host.stopped() => break,
                        cmd = incoming.next() => match cmd {
                            Some(Ok(cmd)) => match cmd.payload {
                                Some(Payload::Seek(seek)) => {
                                    window.origin = seek.origin as usize;
                                    window.pinned = seek.pinned;
                                    user_seek |= seek.user;
                                    dirty = true;
                                }
                                Some(Payload::AckSeq(acked)) => {
                                    if in_flight.is_some_and(|s| acked >= s) {
                                        in_flight = None;
                                    }
                                }
                                Some(Payload::TickImagesMs(elapsed_ms)) => {
                                    let (changed, cleared_check) = {
                                        let mut emu = session.emulator.lock().unwrap();
                                        let changed = emu.tick_images(elapsed_ms);
                                        let cleared = if !changed && emu.next_image_frame().is_none()
                                        {
                                            session.check_images.swap(false, Ordering::AcqRel)
                                        } else {
                                            false
                                        };
                                        (changed, cleared)
                                    };
                                    if cleared_check {
                                        session.bump_revision();
                                    }
                                    if changed {
                                        dirty = true;
                                    }
                                }
                                Some(Payload::Subscribe(_)) | None => {}
                            },
                            Some(Err(_)) | None => break,
                        },
                        _ = &mut notified => {
                            let epoch = session.input_epoch.load(Ordering::Acquire);
                            if epoch != last_input_epoch {
                                last_input_epoch = epoch;
                                window.pin();
                            }
                            last_revision = session.revision.load(Ordering::Acquire);
                            dirty = true;
                        }
                        _ = pace.tick(), if held_retry || (dirty && in_flight.is_none()) => {
                            if held_retry {
                                dirty = true;
                            }
                        }
                    }
                }

                // Only transmit when credit is available (previous frame acknowledged).
                if dirty && in_flight.is_none() {
                    let user = std::mem::take(&mut user_seek);
                    dirty = false;
                    last_revision = session.revision.load(Ordering::Acquire);
                    if let Some(update) = capture_update(
                        &session,
                        &mut window,
                        &mut encoder,
                        &mut cached,
                        &mut last_output_hits,
                        user,
                        &mut seq,
                        &mut held_retry,
                    ) {
                        in_flight = Some(update.seq);
                        if tx.send(Ok(update)).await.is_err() {
                            break;
                        }
                    }
                }
            }
        });

        Ok(Response::new(Box::pin(ReceiverStream::new(rx))))
    }

    async fn fetch_image(
        &self,
        req: Request<FetchImageRequest>,
    ) -> Result<Response<ImageData>, Status> {
        let req = req.into_inner();
        let session = self
            .0
            .sessions
            .lock()
            .unwrap()
            .get(&req.session_id)
            .map_err(Status::not_found)?;
        let key = ImageKey {
            id: req.id,
            generation: req.generation,
        };
        let image = session
            .emulator
            .lock()
            .unwrap()
            .fetch_image(key)
            .ok_or_else(|| Status::not_found("Image not found"))?;
        Ok(Response::new(image))
    }
}

#[allow(clippy::too_many_arguments)]
fn capture_update(
    session: &Arc<Session>,
    window: &mut Window,
    encoder: &mut ViewportDeltaEncoder,
    cached: &mut Option<CachedKey>,
    last_output_hits: &mut Vec<termlevel_protocol::pb::SearchHit>,
    mut user: bool,
    seq: &mut u64,
    held_retry: &mut bool,
) -> Option<ViewportUpdate> {
    let (captured, held, mouse_enabled, mouse_shift_capture, output_hits, reveal_origin) = {
        let emulator = session.emulator.lock().unwrap();
        let held = emulator.render_held();
        let mouse_enabled = emulator.mouse_enabled();
        let mouse_shift_capture = emulator.captures_shift_mouse();
        let mut reveal_origin = None;
        let output_hits = (!held).then(|| {
            let (reveal, hits) = emulator.output_focus(session.input_epoch.load(Ordering::Acquire));
            if reveal && let Some(hit) = hits.first() {
                let (count, rows, cols) = emulator.output_geometry();
                let target = (hit.line as usize).saturating_sub(rows / 3);
                window.follow(count, rows, cols, false, Some(target));
                window.follow_user(target);
                window.wheel_frac = 0.0;
                user = true;
                reveal_origin = Some(target as u64);
            }
            hits
        });
        let hits_changed = output_hits
            .as_ref()
            .is_some_and(|hits| hits != last_output_hits);
        let cache_key = if hits_changed || reveal_origin.is_some() {
            None
        } else {
            cached.as_ref()
        };
        let captured = match emulator.begin_window(window, user, cache_key) {
            Ok(cap) => cap,
            Err(error) => {
                drop(emulator);
                session.fail(format!("Rendering terminal: {error}"));
                return None;
            }
        };
        (
            captured,
            held,
            mouse_enabled,
            mouse_shift_capture,
            output_hits,
            reveal_origin,
        )
    };
    *held_retry = held;

    let snap = captured.finish()?;
    if let Some(hits) = &output_hits {
        *last_output_hits = hits.clone();
    }
    *cached = Some(CachedKey {
        frame_id: snap.frame_id,
        origin: snap.origin,
        count: snap.count,
        alternate: snap.alternate,
    });
    let (styles, delta) =
        encoder.encode(snap.frame.cols, snap.frame.rows, snap.alternate, &snap.rows);
    *seq += 1;

    Some(ViewportUpdate {
        seq: *seq,
        frame_id: snap.frame_id,
        cols: u32::from(snap.frame.cols),
        rows: u32::from(snap.frame.rows),
        origin: snap.origin as u64,
        count: snap.count as u64,
        pinned: window.pinned,
        alternate: snap.alternate,
        render_held: held,
        mouse_enabled,
        mouse_shift_capture,
        cursor: Some(snap.pb_cursor()),
        styles,
        delta: Some(delta),
        images: snap.pb_images(),
        output_hits: output_hits.map(|hits| OutputHitsList { hits }),
        reveal_origin,
    })
}
