use super::{
    CoreHost,
    session_helpers::{
        open_session_blocking, retry_session_blocking, to_ghostty_key, to_ghostty_mouse,
    },
};
use std::{pin::Pin, sync::Arc};
use termlevel_protocol::{
    TerminalSize,
    pb::{
        AcknowledgeRequest, BoolValue, CheckRunningWorkReply, CheckRunningWorkRequest,
        DragDropRequest, Empty, InputCommand, MouseReportReply, MouseReportsRequest,
        OptionalString, PasteKind, SessionEvent, SessionId, SessionInfo, SessionList,
        SessionOpenRequest, SessionRetryRequest, input_command::Payload,
        session_service_server::SessionService,
    },
};
use tokio::sync::mpsc;
use tokio_stream::{Stream, StreamExt, wrappers::ReceiverStream};
use tonic::{Request, Response, Status, Streaming};

pub(super) struct SessionSvc(pub(super) Arc<CoreHost>);

impl SessionSvc {
    fn session(&self, id: &str) -> Result<Arc<crate::sessions::Session>, Status> {
        self.0
            .sessions
            .lock()
            .unwrap()
            .get(id)
            .map_err(Status::not_found)
    }
}

#[tonic::async_trait]
impl SessionService for SessionSvc {
    type WatchSessionsStream = Pin<Box<dyn Stream<Item = Result<SessionEvent, Status>> + Send>>;

    async fn open(
        &self,
        req: Request<SessionOpenRequest>,
    ) -> Result<Response<SessionInfo>, Status> {
        let params = req.into_inner();
        let host = self.0.clone();
        let info = tokio::task::spawn_blocking(move || open_session_blocking(host, params))
            .await
            .map_err(|e| Status::internal(e.to_string()))?;
        Ok(Response::new(info))
    }

    async fn retry(
        &self,
        req: Request<SessionRetryRequest>,
    ) -> Result<Response<SessionInfo>, Status> {
        let params = req.into_inner();
        let host = self.0.clone();
        let info = tokio::task::spawn_blocking(move || retry_session_blocking(host, params))
            .await
            .map_err(|e| Status::internal(e.to_string()))?
            .map_err(Status::failed_precondition)?;
        Ok(Response::new(info))
    }

    async fn check_running_work(
        &self,
        req: Request<CheckRunningWorkRequest>,
    ) -> Result<Response<CheckRunningWorkReply>, Status> {
        let ids = req.into_inner().session_ids;
        let sessions = self
            .0
            .sessions
            .lock()
            .unwrap()
            .sessions_for_work_check(&ids);
        let work = tokio::task::spawn_blocking(move || {
            sessions
                .into_iter()
                .filter_map(|s| s.inspect_running_work())
                .collect()
        })
        .await
        .map_err(|e| Status::internal(e.to_string()))?;
        Ok(Response::new(CheckRunningWorkReply { sessions: work }))
    }

    async fn list(&self, _req: Request<Empty>) -> Result<Response<SessionList>, Status> {
        let entries = self.0.sessions.lock().unwrap().snapshot_entries();
        let sessions = entries.into_iter().map(|e| e.into_info()).collect();
        Ok(Response::new(SessionList { sessions }))
    }

    async fn get_info(&self, req: Request<SessionId>) -> Result<Response<SessionInfo>, Status> {
        let session = self
            .0
            .sessions
            .lock()
            .unwrap()
            .get(&req.into_inner().session_id)
            .map_err(Status::not_found)?;
        Ok(Response::new(session.info()))
    }

    async fn close(&self, req: Request<SessionId>) -> Result<Response<Empty>, Status> {
        let id = req.into_inner().session_id;
        let session = self.0.sessions.lock().unwrap().take_for_close(&id);
        if let Some(session) = session {
            session.close();
        }
        Ok(Response::new(Empty {}))
    }

    async fn acknowledge(
        &self,
        req: Request<AcknowledgeRequest>,
    ) -> Result<Response<Empty>, Status> {
        let req = req.into_inner();
        if let Ok(session) = self.0.sessions.lock().unwrap().get(&req.session_id) {
            session.acknowledge(req.observed_revision);
        }
        Ok(Response::new(Empty {}))
    }

    async fn shutdown(&self, _req: Request<Empty>) -> Result<Response<Empty>, Status> {
        let sessions = self.0.sessions.lock().unwrap().take_all_for_shutdown();
        for session in sessions {
            session.close();
        }
        Ok(Response::new(Empty {}))
    }

    async fn settled(&self, _req: Request<Empty>) -> Result<Response<BoolValue>, Status> {
        Ok(Response::new(BoolValue {
            value: self.0.sessions.lock().unwrap().settled(),
        }))
    }

    async fn stream_input(
        &self,
        req: Request<Streaming<InputCommand>>,
    ) -> Result<Response<Empty>, Status> {
        let mut stream = req.into_inner();
        let host = self.0.clone();
        while let Some(item) = stream.next().await {
            let cmd = match item {
                Ok(cmd) => cmd,
                Err(_) => break,
            };
            let Ok(session) = host.sessions.lock().unwrap().get(&cmd.session_id) else {
                continue;
            };
            match cmd.payload {
                Some(Payload::Key(key)) => {
                    let event = to_ghostty_key(&key);
                    session.key_input(&event);
                }
                Some(Payload::Text(text)) => session.text_input(&text),
                Some(Payload::Raw(bytes)) => session.input(&bytes),
                Some(Payload::Paste(paste)) => {
                    if paste.kind == PasteKind::Text as i32 {
                        session.paste_text(&paste.text);
                    } else {
                        session.paste(&paste.text);
                    }
                }
                Some(Payload::Focus(focused)) => session.focus_input(focused),
                Some(Payload::Resize(resize)) => {
                    if let Some(size) = resize.size {
                        session.resize_grid(
                            TerminalSize::new(size.cols as u16, size.rows as u16),
                            resize.cell_width,
                            resize.line_height,
                        );
                    }
                }
                Some(Payload::Colors(colors)) => {
                    session.set_colors(colors.foreground.as_deref(), colors.background.as_deref());
                }
                Some(Payload::SelectionStart(sel)) => {
                    let mut emu = session.emulator.lock().unwrap();
                    if !emu.render_held() {
                        emu.clear_selection();
                        emu.select(
                            (sel.start_col as u16, sel.start_row as usize),
                            (sel.end_col as u16, sel.end_row as usize),
                            sel.rectangle,
                            sel.word,
                        );
                        drop(emu);
                        session.bump_screen();
                    }
                }
                Some(Payload::SelectionExtend(sel)) => {
                    let mut emu = session.emulator.lock().unwrap();
                    if !emu.render_held() {
                        emu.extend_selection(
                            (sel.end_col as u16, sel.end_row as usize),
                            sel.rectangle,
                        );
                        drop(emu);
                        session.bump_screen();
                    }
                }
                Some(Payload::SelectionAll(_)) => {
                    let mut emu = session.emulator.lock().unwrap();
                    if !emu.render_held() {
                        emu.select_all();
                        drop(emu);
                        session.bump_screen();
                    }
                }
                Some(Payload::SelectionClear(_)) => {
                    let mut emu = session.emulator.lock().unwrap();
                    if !emu.render_held() {
                        emu.clear_selection();
                        drop(emu);
                        session.bump_screen();
                    }
                }
                None => {}
            }
        }
        Ok(Response::new(Empty {}))
    }

    async fn watch_sessions(
        &self,
        _req: Request<Empty>,
    ) -> Result<Response<Self::WatchSessionsStream>, Status> {
        let mut rx = self.0.session_events.subscribe();
        let (tx, out_rx) = mpsc::channel(256);
        let host = self.0.clone();
        tokio::spawn(async move {
            'watch: loop {
                tokio::select! {
                    _ = host.stopped() => break,
                    event = rx.recv() => match event {
                        Ok(ev) => {
                            if tx.send(Ok(ev)).await.is_err() {
                                break;
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                            let entries = host.sessions.lock().unwrap().snapshot_entries();
                            for entry in entries {
                                let ev = match entry {
                                    crate::sessions::manager::EntrySnapshot::Session(session) => {
                                        session.snapshot_event()
                                    }
                                    crate::sessions::manager::EntrySnapshot::Failed(info) => {
                                        SessionEvent {
                                            session_id: info.id.clone(),
                                            revision: 1,
                                            bells: 0,
                                            input_epoch: 0,
                                            check_images: false,
                                            render_held: false,
                                            mouse_enabled: false,
                                            mouse_shift_capture: false,
                                            removed: false,
                                            info: Some(*info),
                                        }
                                    }
                                };
                                if tx.send(Ok(ev)).await.is_err() {
                                    break 'watch;
                                }
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                    }
                }
            }
        });
        Ok(Response::new(Box::pin(ReceiverStream::new(out_rx))))
    }

    async fn report_mouse(
        &self,
        req: Request<MouseReportsRequest>,
    ) -> Result<Response<MouseReportReply>, Status> {
        let req = req.into_inner();
        let session = self.session(&req.session_id)?;
        let converted: Vec<_> = req
            .events
            .into_iter()
            .filter_map(|item| {
                let ev = item.event?;
                Some((to_ghostty_mouse(ev), item.count as usize))
            })
            .collect();
        let reply = session.mouse_reports(req.shift, &converted, req.cell_width, req.line_height);
        Ok(Response::new(reply))
    }

    async fn drag_drop(
        &self,
        req: Request<DragDropRequest>,
    ) -> Result<Response<BoolValue>, Status> {
        let req = req.into_inner();
        let session = self.session(&req.session_id)?;
        Ok(Response::new(BoolValue {
            value: session.drag_drop(&req.uris),
        }))
    }

    async fn get_selection_text(
        &self,
        req: Request<SessionId>,
    ) -> Result<Response<OptionalString>, Status> {
        let session = self.session(&req.into_inner().session_id)?;
        let mut emu = session.emulator.lock().unwrap();
        let value = (!emu.render_held()).then(|| emu.selection_text()).flatten();
        Ok(Response::new(OptionalString { value }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use portable_pty::CommandBuilder;

    #[tokio::test]
    async fn watch_sessions_resyncs_latest_snapshot_after_broadcast_lag() {
        let host = Arc::new(CoreHost::new());
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.args(["-c", "sleep 5"]);
        let opened =
            host.sessions
                .lock()
                .unwrap()
                .open_command("/tmp".into(), cmd, (None, None), None);
        let session = host.sessions.lock().unwrap().get(&opened.id).unwrap();

        let svc = SessionSvc(host.clone());
        let mut stream = svc
            .watch_sessions(Request::new(Empty {}))
            .await
            .unwrap()
            .into_inner();

        // Overflow the broadcast buffer + mpsc channel so the watcher hits RecvError::Lagged,
        // then emit a final OSC 7501 blocked update on the session.
        for i in 0..1400u64 {
            let _ = host.session_events.send(SessionEvent {
                session_id: format!("noise-{i}"),
                revision: i,
                bells: 0,
                input_epoch: 0,
                check_images: false,
                render_held: false,
                mouse_enabled: false,
                mouse_shift_capture: false,
                removed: false,
                info: None,
            });
        }
        session.output(b"\x1b]7501;state=blocked:kind=permission:app=codex:msg=QXBwbHk/\x07");

        let mut saw_blocked = false;
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
        while tokio::time::Instant::now() < deadline {
            match tokio::time::timeout(std::time::Duration::from_millis(250), stream.next()).await {
                Ok(Some(Ok(ev))) => {
                    if ev.session_id == opened.id
                        && ev
                            .info
                            .as_ref()
                            .and_then(|i| i.status.as_ref())
                            .is_some_and(|s| s.state == "blocked")
                    {
                        saw_blocked = true;
                        break;
                    }
                }
                _ => break,
            }
        }
        assert!(
            saw_blocked,
            "watch_sessions must resync live session status after broadcast lag"
        );
        host.request_stop();
    }
}
