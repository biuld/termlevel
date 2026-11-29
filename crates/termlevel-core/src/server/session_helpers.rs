use super::CoreHost;
use crate::sessions::{default_shell, manager};
use portable_pty::CommandBuilder;
use std::{path::PathBuf, sync::Arc};
use termlevel_protocol::pb::{KeyInput, MouseInput, SessionInfo, SessionOpenRequest};

pub(super) fn open_session_blocking(
    host: Arc<CoreHost>,
    params: SessionOpenRequest,
) -> SessionInfo {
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
    let group_id = params
        .group_id
        .map(|g| g.trim().to_owned())
        .filter(|g| !g.is_empty());
    let (mut entry, mut info) = manager::start_entry(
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
    if let Some(gid) = group_id {
        match &mut entry {
            manager::Entry::Session(session) => session.set_group_id_initial(Some(gid.clone())),
            manager::Entry::Failed(failed) => failed.group_id = Some(gid.clone()),
        }
        info.group_id = Some(gid);
    }
    let live_session = match &entry {
        manager::Entry::Session(session) => Some(session.clone()),
        manager::Entry::Failed(_) => None,
    };
    host.sessions
        .lock()
        .unwrap()
        .insert_entry(id.clone(), entry);
    if let Some(session) = live_session {
        session.bump_revision();
    }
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
}

pub(super) fn to_ghostty_key(input: &KeyInput) -> termlevel_ghostty_vt::KeyEvent<'_> {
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

pub(super) fn to_ghostty_mouse(input: MouseInput) -> termlevel_ghostty_vt::MouseEvent {
    termlevel_ghostty_vt::MouseEvent {
        action: input.action,
        button: input.button,
        modifiers: input.modifiers as u16,
        x: input.x,
        y: input.y,
        any_button_pressed: input.any_button_pressed,
    }
}
