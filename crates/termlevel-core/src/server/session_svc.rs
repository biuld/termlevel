use super::CoreHost;
use crate::{
    output_search::OutputSearcher,
    sessions::{default_shell, manager},
};
use portable_pty::CommandBuilder;
use std::{path::PathBuf, pin::Pin, sync::Arc};
use termlevel_protocol::{
    TerminalSize,
    pb::{
        AcknowledgeRequest, BoolValue, DebugInputProbeReply, DebugModesReply, DragDropRequest,
        Empty, FailSessionRequest, InputCommand, KeyInput, MouseInput, MouseReportReply,
        MouseReportsRequest, OptionalString, OutputResults, OutputSearchQueryRequest,
        OutputSearchRevealRequest, PasteKind, SearchQueryRequest, SearchStepReply,
        SearchUnicodeBatchReply, SearchUnicodeBatchRequest, SessionEvent, SessionId, SessionInfo,
        SessionList, SessionOpenRequest, StringValue, U32Value, input_command::Payload,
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
        let info = tokio::task::spawn_blocking(move || {
            let mut command = CommandBuilder::new(
                params
                    .shell
                    .map(PathBuf::from)
                    .unwrap_or_else(default_shell),
            );
            #[cfg(unix)]
            {
                command.arg("-l");
                command.arg("-i");
            }
            let (scrollback, notifications, clipboard, events_tx) = {
                let mgr = host.sessions.lock().unwrap();
                (
                    mgr.scrollback(),
                    mgr.notifications(),
                    mgr.clipboard(),
                    mgr.events_tx(),
                )
            };
            let id = manager::next_session_id();
            let (entry, info) = manager::start_entry(
                id.clone(),
                params.cwd,
                command,
                (params.foreground.as_deref(), params.background.as_deref()),
                scrollback,
                params.identity.as_deref(),
                notifications.clone(),
                clipboard,
                events_tx,
            );
            host.sessions
                .lock()
                .unwrap()
                .insert_entry(id.clone(), entry);
            if let Some(error) = &info.error {
                notifications.record(
                    "app",
                    "error",
                    Some(&id),
                    "Terminal could not start",
                    error,
                    &info.title,
                );
            }
            info
        })
        .await
        .map_err(|e| Status::internal(e.to_string()))?;
        Ok(Response::new(info))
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
                        session.bump_revision();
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
                        session.bump_revision();
                    }
                }
                Some(Payload::SelectionAll(_)) => {
                    let mut emu = session.emulator.lock().unwrap();
                    if !emu.render_held() {
                        emu.select_all();
                        drop(emu);
                        session.bump_revision();
                    }
                }
                Some(Payload::SelectionClear(_)) => {
                    let mut emu = session.emulator.lock().unwrap();
                    if !emu.render_held() {
                        emu.clear_selection();
                        drop(emu);
                        session.bump_revision();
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
            loop {
                tokio::select! {
                    _ = host.stopped() => break,
                    event = rx.recv() => match event {
                        Ok(ev) => {
                            if tx.send(Ok(ev)).await.is_err() {
                                break;
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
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

    async fn fail_session(
        &self,
        req: Request<FailSessionRequest>,
    ) -> Result<Response<Empty>, Status> {
        let req = req.into_inner();
        if let Ok(session) = self.session(&req.session_id) {
            session.fail(req.error);
        }
        Ok(Response::new(Empty {}))
    }

    async fn search_clear(&self, req: Request<SessionId>) -> Result<Response<Empty>, Status> {
        let session = self.session(&req.into_inner().session_id)?;
        session.emulator.lock().unwrap().clear_search();
        Ok(Response::new(Empty {}))
    }

    async fn search_ascii_step(
        &self,
        req: Request<SearchQueryRequest>,
    ) -> Result<Response<SearchStepReply>, Status> {
        let req = req.into_inner();
        let session = self.session(&req.session_id)?;
        let emu = session.emulator.lock().unwrap();
        if emu.render_held() {
            return Ok(Response::new(SearchStepReply {
                ready: false,
                hits: Vec::new(),
            }));
        }
        match emu
            .search_ascii_step(&req.query)
            .map_err(Status::internal)?
        {
            Some(hits) => Ok(Response::new(SearchStepReply { ready: true, hits })),
            None => Ok(Response::new(SearchStepReply {
                ready: false,
                hits: Vec::new(),
            })),
        }
    }

    async fn search_unicode_batch(
        &self,
        req: Request<SearchUnicodeBatchRequest>,
    ) -> Result<Response<SearchUnicodeBatchReply>, Status> {
        let req = req.into_inner();
        let session = self.session(&req.session_id)?;
        let emu = session.emulator.lock().unwrap();
        let (hits, next_row, total_rows) =
            emu.search_unicode_batch(&req.query, req.start_row as usize, req.limit_rows as usize);
        Ok(Response::new(SearchUnicodeBatchReply {
            hits,
            next_row: next_row as u64,
            total_rows: total_rows as u64,
        }))
    }

    async fn output_search_query(
        &self,
        req: Request<OutputSearchQueryRequest>,
    ) -> Result<Response<OutputResults>, Status> {
        let req = req.into_inner();
        let host = self.0.clone();
        let results = tokio::task::spawn_blocking(move || {
            host.output_search
                .query(&host.sessions, req.ids, &req.query)
        })
        .await
        .map_err(|e| Status::internal(e.to_string()))?
        .map_err(Status::invalid_argument)?;
        Ok(Response::new(results))
    }

    async fn output_search_cancel(&self, _req: Request<Empty>) -> Result<Response<Empty>, Status> {
        self.0.output_search.cancel();
        Ok(Response::new(Empty {}))
    }

    async fn output_search_reveal(
        &self,
        req: Request<OutputSearchRevealRequest>,
    ) -> Result<Response<Empty>, Status> {
        let req = req.into_inner();
        OutputSearcher::reveal(&self.0.sessions, &req.session_id, &req.hit)
            .map_err(Status::invalid_argument)?;
        Ok(Response::new(Empty {}))
    }

    async fn clear_output_focus(&self, req: Request<SessionId>) -> Result<Response<Empty>, Status> {
        if let Ok(session) = self.session(&req.into_inner().session_id) {
            session.emulator.lock().unwrap().clear_output_focus();
        }
        Ok(Response::new(Empty {}))
    }

    async fn debug_columns(&self, req: Request<SessionId>) -> Result<Response<U32Value>, Status> {
        let session = self.session(&req.into_inner().session_id)?;
        Ok(Response::new(U32Value {
            value: session.emulator.lock().unwrap().columns() as u32,
        }))
    }

    async fn debug_output(&self, req: Request<SessionId>) -> Result<Response<StringValue>, Status> {
        let session = self.session(&req.into_inner().session_id)?;
        Ok(Response::new(StringValue {
            value: session.emulator.lock().unwrap().full_text(),
        }))
    }

    async fn debug_modes(
        &self,
        req: Request<SessionId>,
    ) -> Result<Response<DebugModesReply>, Status> {
        let session = self.session(&req.into_inner().session_id)?;
        let (bits, alternate) = session.emulator.lock().unwrap().mode_snapshot();
        Ok(Response::new(DebugModesReply {
            bits: u32::from(bits),
            alternate,
        }))
    }

    async fn debug_input_probe(
        &self,
        req: Request<SessionId>,
    ) -> Result<Response<DebugInputProbeReply>, Status> {
        let session = self.session(&req.into_inner().session_id)?;
        let (count, wait_ns, total_ns) = session.input_probe();
        Ok(Response::new(DebugInputProbeReply {
            count,
            wait_ns,
            total_ns,
        }))
    }
}

fn to_ghostty_key(input: &KeyInput) -> termlevel_ghostty_vt::KeyEvent<'_> {
    termlevel_ghostty_vt::KeyEvent {
        key: input.key,
        action: input.action,
        modifiers: input.modifiers as u16,
        consumed_modifiers: input.consumed_modifiers as u16,
        text: &input.text,
        unshifted_codepoint: input.unshifted_codepoint.and_then(char::from_u32),
        composing: input.composing,
    }
}

fn to_ghostty_mouse(input: MouseInput) -> termlevel_ghostty_vt::MouseEvent {
    termlevel_ghostty_vt::MouseEvent {
        action: input.action,
        button: input.button,
        modifiers: input.modifiers as u16,
        x: input.x,
        y: input.y,
        any_button_pressed: input.any_button_pressed,
    }
}
