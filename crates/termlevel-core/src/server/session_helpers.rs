use super::CoreHost;
use crate::sessions::{
    default_shell,
    manager::{self, LaunchConfig},
    shell_integration,
};
use portable_pty::CommandBuilder;
use std::{path::PathBuf, sync::Arc};
use termlevel_protocol::pb::{
    KeyInput, MouseInput, SessionEvent, SessionInfo, SessionOpenRequest, SessionRetryRequest,
};

fn normalized_opt(value: Option<String>) -> Option<String> {
    value.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty())
}

fn build_shell_command(shell: Option<&str>, integrate: bool) -> Result<CommandBuilder, String> {
    let program = match shell {
        Some(custom) => {
            let expanded = manager::expand_home(custom);
            if custom.contains('/') || custom.contains('\\') {
                if !expanded.exists() {
                    return Err(format!("Shell not found: {}", expanded.display()));
                }
                if expanded.is_dir() {
                    return Err(format!("Shell path is a directory: {}", expanded.display()));
                }
            }
            expanded
        }
        None => default_shell(),
    };
    Ok(shell_integration::build_integrated_command(
        program, integrate,
    ))
}

fn start_with_config(host: &Arc<CoreHost>, id: String, config: LaunchConfig) -> SessionInfo {
    let (scrollback, notifications, clipboard, events_tx) = {
        let mgr = host.sessions.lock().unwrap();
        (
            mgr.scrollback(),
            mgr.notifications(),
            mgr.clipboard(),
            mgr.events_tx(),
        )
    };
    let (mut entry, mut info) =
        match build_shell_command(config.shell.as_deref(), config.shell_integration) {
            Ok(command) => manager::start_entry(
                id.clone(),
                config.cwd.clone(),
                command,
                (config.foreground.as_deref(), config.background.as_deref()),
                scrollback,
                config.identity.as_deref(),
                notifications.clone(),
                clipboard,
                events_tx.clone(),
            ),
            Err(error) => {
                let mut info = SessionInfo {
                    id: id.clone(),
                    cwd: config.cwd.clone(),
                    state: "error".into(),
                    error: Some(error.clone()),
                    mouse_shape: "text".into(),
                    shell_phase: "unknown".into(),
                    group_id: config.group_id.clone(),
                    status: Some(termlevel_protocol::pb::TerminalStatusInfo {
                        state: "hostError".into(),
                        label: "Terminal error".into(),
                        detail: Some(error),
                        ..Default::default()
                    }),
                    ..Default::default()
                };
                let entry = manager::Entry::Failed(Box::new(manager::FailedEntry {
                    info: info.clone(),
                    launch: config.clone(),
                }));
                info.group_id = config.group_id.clone();
                (entry, info)
            }
        };
    match &mut entry {
        manager::Entry::Session(session) => {
            session.set_launch_config(config.clone());
            if let Some(gid) = config.group_id.clone() {
                session.set_group_id_initial(Some(gid.clone()));
                info.group_id = Some(gid);
            }
        }
        manager::Entry::Failed(failed) => {
            failed.launch = config.clone();
            failed.info.group_id = config.group_id.clone();
            info.group_id = config.group_id.clone();
        }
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
    } else {
        let _ = events_tx.send(SessionEvent {
            session_id: id.clone(),
            revision: 1,
            bells: 0,
            input_epoch: 0,
            check_images: false,
            render_held: false,
            mouse_enabled: false,
            removed: false,
            info: Some(info.clone()),
        });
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

pub(super) fn open_session_blocking(
    host: Arc<CoreHost>,
    params: SessionOpenRequest,
) -> SessionInfo {
    let id = manager::next_session_id();
    let config = LaunchConfig {
        cwd: params.cwd,
        shell: normalized_opt(params.shell),
        foreground: params.foreground,
        background: params.background,
        identity: params.identity,
        group_id: normalized_opt(params.group_id),
        shell_integration: params.shell_integration.unwrap_or(true),
    };
    start_with_config(&host, id, config)
}

pub(super) fn retry_session_blocking(
    host: Arc<CoreHost>,
    params: SessionRetryRequest,
) -> Result<SessionInfo, String> {
    let id = params.session_id.trim().to_owned();
    let (prior, dead_session) = host.sessions.lock().unwrap().prepare_retry(&id)?;
    if let Some(session) = dead_session {
        session.close_for_retry();
    }
    let prior = prior.unwrap_or_default();
    let cwd = params
        .cwd
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .or_else(|| (!prior.cwd.is_empty()).then_some(prior.cwd))
        .unwrap_or_else(|| "~".into());
    // Explicit empty shell string clears a previous custom shell override back to default.
    let shell = match params.shell {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_owned())
            }
        }
        None => prior.shell,
    };
    let config = LaunchConfig {
        cwd,
        shell,
        foreground: params.foreground.or(prior.foreground),
        background: params.background.or(prior.background),
        identity: params.identity.or(prior.identity),
        group_id: normalized_opt(params.group_id).or(prior.group_id),
        shell_integration: params.shell_integration.unwrap_or(prior.shell_integration),
    };
    let _ = PathBuf::from(&config.cwd);
    Ok(start_with_config(&host, id, config))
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
