//! Client-side handle to a daemon-owned terminal session backed by async gRPC streams.

mod search;
mod viewport;

pub(crate) use viewport::{ReattachState, ViewportSubscription};

use super::{
    CoreClient, qualify_session_id, session_client,
    timeout::{
        CONTROL_RPC_TIMEOUT, INTERACTIVE_RPC_TIMEOUT, SELECTION_RPC_TIMEOUT, block_on_opt,
        block_on_result,
    },
};
use crate::{
    sessions::{MouseReport, SessionInfo},
    terminal::SearchHit,
};
use nsh_base::TerminalSize;
use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};
use termlevel_protocol::pb::{
    self, DragDropRequest, Empty, InputCommand, KeyInput, MouseEventRepeat, MouseInput,
    MouseReportsRequest, PasteCommand, PasteKind, ResizeCommand, SelectionExtend, SelectionStart,
    SessionEvent, SessionId, SessionInfo as PbSessionInfo, SetColorsCommand,
    TerminalSize as PbSize, input_command::Payload as InputPayload,
};
use tokio::sync::Notify;

pub(crate) struct SessionHandle {
    pub(super) id: String,
    pub(super) client: Arc<CoreClient>,
    info: Mutex<SessionInfo>,
    pub(crate) revision: AtomicU64,
    pub(crate) generation: AtomicU64,
    pub(crate) bells: AtomicU64,
    pub(crate) input_epoch: AtomicU64,
    pub(crate) check_images: AtomicBool,
    pub(super) render_held: AtomicBool,
    pub(super) mouse_enabled: AtomicBool,
    pub(super) mouse_shift_capture: AtomicBool,
    wake_listeners: Mutex<Vec<Weak<Notify>>>,
}

impl SessionHandle {
    pub(crate) fn new(client: Arc<CoreClient>, info: PbSessionInfo) -> Self {
        let id = info.id.clone();
        let mut info: SessionInfo = info.into();
        info.id = qualify_session_id(client.host_id(), &id);
        Self {
            id,
            client,
            info: Mutex::new(info),
            // Start at 1 so newly mounted views immediately emit initial StatusChange.
            revision: AtomicU64::new(1),
            generation: AtomicU64::new(0),
            bells: AtomicU64::new(0),
            input_epoch: AtomicU64::new(0),
            check_images: AtomicBool::new(false),
            render_held: AtomicBool::new(false),
            mouse_enabled: AtomicBool::new(false),
            mouse_shift_capture: AtomicBool::new(false),
            wake_listeners: Mutex::new(Vec::new()),
        }
    }

    pub(crate) fn register_notifier(&self, notify: &Arc<Notify>) {
        let mut listeners = self.wake_listeners.lock().unwrap();
        listeners.retain(|w| w.strong_count() > 0);
        if !listeners.iter().any(|w| {
            w.upgrade()
                .is_some_and(|existing| Arc::ptr_eq(&existing, notify))
        }) {
            listeners.push(Arc::downgrade(notify));
        }
    }

    pub(crate) fn notify_views(&self) {
        let mut listeners = self.wake_listeners.lock().unwrap();
        listeners.retain(|w| {
            if let Some(notify) = w.upgrade() {
                notify.notify_one();
                true
            } else {
                false
            }
        });
    }

    pub(crate) fn apply_session_event(&self, event: SessionEvent) {
        self.bells.store(event.bells, Ordering::Release);
        self.input_epoch.store(event.input_epoch, Ordering::Release);
        self.check_images
            .store(event.check_images, Ordering::Release);
        self.render_held.store(event.render_held, Ordering::Release);
        self.mouse_enabled
            .store(event.mouse_enabled, Ordering::Release);
        self.mouse_shift_capture
            .store(event.mouse_shift_capture, Ordering::Release);
        if let Some(info) = event.info {
            let mut converted: SessionInfo = info.into();
            converted.id = qualify_session_id(self.client.host_id(), &self.id);
            *self.info.lock().unwrap() = converted;
        }
        // Store revision last with Release so readers observe the updated info/counters.
        let prev = self.revision.load(Ordering::Acquire);
        self.revision
            .store(event.revision.max(prev + 1), Ordering::Release);
        self.notify_views();
    }

    /// Marks a mounted handle as closed after the daemon broadcasts session removal.
    pub(crate) fn mark_removed(&self, revision: u64) {
        {
            let mut info = self.info.lock().unwrap();
            info.state = "closed".into();
            info.progress = None;
            info.activity = None;
            info.input_warning = None;
            info.status.state = "closed".into();
            info.status.label = "Closed".into();
            info.status.detail = None;
            info.status.pending_count = 0;
            info.status.progress = None;
        }
        // Store revision last with Release so SessionTerminal observes the closed state.
        let prev = self.revision.load(Ordering::Acquire);
        self.revision
            .store(revision.max(prev + 1), Ordering::Release);
        self.notify_views();
    }

    pub(crate) fn apply_info(&self, info: PbSessionInfo) {
        let mut converted: SessionInfo = info.into();
        converted.id = qualify_session_id(self.client.host_id(), &self.id);
        *self.info.lock().unwrap() = converted;
        self.revision.fetch_add(1, Ordering::AcqRel);
        self.notify_views();
    }

    pub(crate) fn apply_retried_info(&self, info: SessionInfo) {
        *self.info.lock().unwrap() = info;
        self.generation.fetch_add(1, Ordering::AcqRel);
        self.revision.fetch_add(1, Ordering::AcqRel);
        self.notify_views();
    }

    pub(crate) fn session_generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    pub(crate) fn is_host_connected(&self) -> bool {
        self.client.is_connected()
    }

    pub(crate) fn host_id(&self) -> &str {
        self.client.host_id()
    }

    pub(crate) fn is_local(&self) -> bool {
        self.client.is_local()
    }

    pub(crate) fn hostname(&self) -> Option<String> {
        self.client.hostname()
    }

    pub(crate) fn client(&self) -> &Arc<CoreClient> {
        &self.client
    }

    pub(crate) fn capabilities(&self) -> crate::hosts::HostCapabilities {
        crate::hosts::HostCapabilities::for_client(&self.client)
    }

    pub(crate) fn host_connect_epoch(&self) -> u64 {
        self.client.connect_epoch()
    }

    pub(crate) fn is_session_live(&self) -> bool {
        self.client.is_session_live(&self.id)
    }

    pub(crate) fn info(&self) -> SessionInfo {
        self.info.lock().unwrap().clone()
    }

    pub(crate) fn refresh_info(&self) -> Result<SessionInfo, String> {
        let ch = self.client.live_channel()?;
        let session_id = self.id.clone();
        let mut info: SessionInfo =
            block_on_result(self.client.runtime(), CONTROL_RPC_TIMEOUT, async move {
                session_client(ch)
                    .get_info(SessionId { session_id })
                    .await
                    .map(|r| r.into_inner().into())
                    .map_err(|e| e.message().to_owned())
            })?;
        info.id = qualify_session_id(self.client.host_id(), &self.id);
        *self.info.lock().unwrap() = info.clone();
        Ok(info)
    }

    pub(crate) fn render_held(&self) -> bool {
        self.render_held.load(Ordering::Acquire)
    }

    pub(crate) fn mouse_enabled(&self) -> bool {
        self.mouse_enabled.load(Ordering::Acquire)
    }

    pub(crate) fn mouse_reporting_for(&self, shift: bool) -> bool {
        should_report_mouse(
            self.mouse_enabled(),
            self.mouse_shift_capture.load(Ordering::Acquire),
            shift,
        )
    }

    pub(crate) fn set_colors(&self, foreground: Option<&str>, background: Option<&str>) {
        self.send_input(InputPayload::Colors(SetColorsCommand {
            foreground: foreground.map(str::to_owned),
            background: background.map(str::to_owned),
        }));
    }

    pub(crate) fn resize_grid(&self, size: TerminalSize, cw: u32, lh: u32) {
        self.send_input(InputPayload::Resize(ResizeCommand {
            size: Some(PbSize {
                cols: u32::from(size.cols),
                rows: u32::from(size.rows),
            }),
            cell_width: cw,
            line_height: lh,
        }));
    }

    pub(crate) fn text_input(&self, text: &str) {
        self.input_epoch.fetch_add(1, Ordering::Release);
        self.send_input(InputPayload::Text(text.to_owned()));
        self.notify_views();
    }

    pub(crate) fn key_input(&self, event: &termlevel_protocol::input::KeyEvent<'_>) {
        let bump = event.action != termlevel_protocol::input::raw::GHOSTTY_KEY_ACTION_RELEASE;
        if bump {
            self.input_epoch.fetch_add(1, Ordering::Release);
        }
        self.send_input(InputPayload::Key(KeyInput {
            key: event.key,
            action: event.action,
            modifiers: u32::from(event.modifiers),
            consumed_modifiers: u32::from(event.consumed_modifiers),
            text: event.text.to_owned(),
            unshifted_codepoint: event.unshifted_codepoint.map(u32::from),
            composing: event.composing,
        }));
        if bump {
            self.notify_views();
        }
    }

    pub(crate) fn paste(&self, text: &str) {
        self.input_epoch.fetch_add(1, Ordering::Release);
        self.send_input(InputPayload::Paste(PasteCommand {
            text: text.to_owned(),
            kind: PasteKind::Clipboard as i32,
        }));
        self.notify_views();
    }

    pub(crate) fn paste_text(&self, text: &str) {
        self.input_epoch.fetch_add(1, Ordering::Release);
        self.send_input(InputPayload::Paste(PasteCommand {
            text: text.to_owned(),
            kind: PasteKind::Text as i32,
        }));
        self.notify_views();
    }

    pub(crate) fn focus_input(&self, focused: bool) {
        self.send_input(InputPayload::Focus(focused));
    }

    pub(crate) fn select(
        &self,
        start: (u16, usize),
        end: (u16, usize),
        rectangle: bool,
        word: bool,
    ) {
        self.send_input(InputPayload::SelectionStart(SelectionStart {
            start_col: u32::from(start.0),
            start_row: start.1 as u64,
            end_col: u32::from(end.0),
            end_row: end.1 as u64,
            rectangle,
            word,
        }));
    }

    pub(crate) fn extend_selection(&self, end: (u16, usize), rectangle: bool) {
        self.send_input(InputPayload::SelectionExtend(SelectionExtend {
            end_col: u32::from(end.0),
            end_row: end.1 as u64,
            rectangle,
        }));
    }

    pub(crate) fn select_all(&self) {
        self.send_input(InputPayload::SelectionAll(Empty {}));
    }

    pub(crate) fn clear_selection(&self) {
        self.send_input(InputPayload::SelectionClear(Empty {}));
    }

    fn send_input(&self, payload: InputPayload) {
        self.client.send_input(InputCommand {
            session_id: self.id.clone(),
            payload: Some(payload),
        });
    }

    pub(crate) fn mouse_reports(
        &self,
        shift: bool,
        events: &[(termlevel_protocol::input::MouseEvent, usize)],
        cw: u32,
        lh: u32,
    ) -> MouseReport {
        if !self.mouse_reporting_for(shift) {
            return MouseReport::NotReporting {
                held: self.render_held(),
            };
        }
        let Ok(ch) = self.client.live_channel() else {
            return MouseReport::NotReporting {
                held: self.render_held(),
            };
        };
        let converted = events
            .iter()
            .map(|(ev, count)| MouseEventRepeat {
                event: Some(MouseInput {
                    action: ev.action,
                    button: ev.button,
                    modifiers: u32::from(ev.modifiers),
                    x: ev.x,
                    y: ev.y,
                    any_button_pressed: ev.any_button_pressed,
                }),
                count: *count as u32,
            })
            .collect();
        let req = MouseReportsRequest {
            session_id: self.id.clone(),
            shift,
            events: converted,
            cell_width: cw,
            line_height: lh,
        };
        match block_on_opt(self.client.runtime(), INTERACTIVE_RPC_TIMEOUT, async move {
            session_client(ch).report_mouse(req).await.ok()
        })
        .flatten()
        {
            Some(resp) => {
                let r = resp.into_inner();
                self.render_held.store(r.render_held, Ordering::Release);
                if r.encoded {
                    MouseReport::Encoded
                } else {
                    MouseReport::NotReporting {
                        held: r.render_held,
                    }
                }
            }
            None => MouseReport::NotReporting {
                held: self.render_held(),
            },
        }
    }

    pub(crate) fn drag_drop(&self, uris: &[String]) -> bool {
        let Ok(ch) = self.client.live_channel() else {
            return false;
        };
        let req = DragDropRequest {
            session_id: self.id.clone(),
            uris: uris.to_vec(),
        };
        block_on_opt(self.client.runtime(), INTERACTIVE_RPC_TIMEOUT, async move {
            session_client(ch)
                .drag_drop(req)
                .await
                .is_ok_and(|r| r.into_inner().value)
        })
        .unwrap_or(false)
    }

    pub(crate) fn selection_text(&self) -> Option<String> {
        let ch = self.client.live_channel().ok()?;
        let session_id = self.id.clone();
        block_on_opt(self.client.runtime(), SELECTION_RPC_TIMEOUT, async move {
            session_client(ch)
                .get_selection_text(SessionId { session_id })
                .await
                .ok()
                .and_then(|r| r.into_inner().value)
        })
        .flatten()
    }

    pub(crate) fn working_directory(&self) -> PathBuf {
        let info = self.info.lock().unwrap();
        let current = info.current_cwd.as_deref().filter(|cwd| !cwd.is_empty());
        PathBuf::from(current.unwrap_or(&info.cwd))
    }
}

pub(super) fn should_report_mouse(
    mouse_enabled: bool,
    mouse_shift_capture: bool,
    shift: bool,
) -> bool {
    mouse_enabled && (!shift || mouse_shift_capture)
}

pub(super) fn convert_hits(hits: Vec<pb::SearchHit>) -> Vec<SearchHit> {
    hits.into_iter()
        .map(|h| SearchHit {
            line: h.line as usize,
            col: h.col as usize,
            cols: h.cols as usize,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::should_report_mouse;

    #[test]
    fn mouse_reporting_honors_shift_capture_state() {
        assert!(!should_report_mouse(false, false, false));
        assert!(!should_report_mouse(false, true, true));
        assert!(should_report_mouse(true, false, false));
        assert!(!should_report_mouse(true, false, true));
        assert!(should_report_mouse(true, true, false));
        assert!(should_report_mouse(true, true, true));
    }
}
