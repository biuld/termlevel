use super::*;

pub(super) const STATUS_RECORD_LIMIT: usize = 256;

#[derive(Clone)]
pub(super) struct StatusRecord {
    pub(super) state: ProgramStatusState,
    pub(super) kind: ProgramStatusKind,
    pub(super) percent: Option<u8>,
    pub(super) app: String,
    pub(super) title: String,
    pub(super) message: String,
    pub(super) updated: u64,
    pub(super) version: u64,
    pub(super) acknowledged: bool,
}

#[derive(Default)]
pub(super) struct StatusState {
    pub(super) records: BTreeMap<String, StatusRecord>,
    pub(super) sequence: u64,
    pub(super) agent: Option<AgentSource>,
}

pub(super) struct AgentSource {
    pub(super) id: String,
    pub(super) foreground: Option<i32>,
}

impl AgentSource {
    pub(super) fn is_in_subtree(&self, id: &str) -> bool {
        id.is_empty()
            || self.id == id
            || self
                .id
                .strip_prefix(id)
                .is_some_and(|rest| rest.starts_with('/'))
    }
}

pub(super) fn is_agent_app(app: &str) -> bool {
    matches!(
        app,
        "codex" | "claude-code" | "grok" | "grok-build" | "pi" | "opencode" | "antigravity"
    )
}

pub(super) fn app_display_name(app: &str) -> &str {
    match app {
        "codex" => "Codex",
        "claude-code" => "Claude Code",
        "grok" | "grok-build" => "Grok",
        "pi" => "Pi",
        "opencode" => "OpenCode",
        "antigravity" => "Antigravity",
        _ => app,
    }
}

pub(super) fn clean_status_text(text: &str, limit: usize) -> String {
    let mut out = String::new();
    let mut count = 0;
    let mut pending_space = false;
    for ch in text.chars() {
        if count >= limit {
            break;
        }
        if matches!(ch, '\n' | '\r' | '\t') {
            if !out.is_empty() {
                pending_space = true;
            }
            continue;
        }
        if ch.is_control()
            || matches!(
                ch,
                '\u{200b}'..='\u{200f}'
                    | '\u{202a}'..='\u{202e}'
                    | '\u{2060}'..='\u{2064}'
                    | '\u{2066}'..='\u{2069}'
                    | '\u{feff}'
            )
        {
            continue;
        }
        if pending_space {
            if ch == ' ' {
                continue;
            }
            if !out.ends_with(' ') {
                if count + 1 >= limit {
                    break;
                }
                out.push(' ');
                count += 1;
            }
            pending_space = false;
        }
        out.push(ch);
        count += 1;
    }
    out
}

fn status_rank(state: ProgramStatusState) -> u8 {
    match state {
        ProgramStatusState::Blocked => 4,
        ProgramStatusState::Error => 3,
        ProgramStatusState::Working => 2,
        ProgramStatusState::Done => 1,
        ProgramStatusState::Idle | ProgramStatusState::Clear => 0,
    }
}

fn status_name(state: ProgramStatusState) -> &'static str {
    match state {
        ProgramStatusState::Idle => "idle",
        ProgramStatusState::Working => "working",
        ProgramStatusState::Done => "done",
        ProgramStatusState::Blocked => "blocked",
        ProgramStatusState::Error => "error",
        ProgramStatusState::Clear => "clear",
    }
}

fn status_kind_name(kind: ProgramStatusKind) -> Option<&'static str> {
    match kind {
        ProgramStatusKind::None => None,
        ProgramStatusKind::Permission => Some("permission"),
        ProgramStatusKind::Question => Some("question"),
        ProgramStatusKind::Auth => Some("auth"),
    }
}

pub(super) fn progress_name(state: ProgressState) -> &'static str {
    match state {
        ProgressState::Remove => "remove",
        ProgressState::Set => "set",
        ProgressState::Error => "error",
        ProgressState::Indeterminate => "indeterminate",
        ProgressState::Pause => "pause",
    }
}

fn effective_app(records: &BTreeMap<String, StatusRecord>, id: &str) -> String {
    if let Some(record) = records.get(id)
        && !record.app.is_empty()
    {
        return record.app.clone();
    }
    let mut current = id;
    while let Some(index) = current.rfind('/') {
        current = &current[..index];
        if let Some(parent) = records.get(current)
            && !parent.app.is_empty()
        {
            return parent.app.clone();
        }
    }
    records
        .get("")
        .map(|record| record.app.clone())
        .unwrap_or_default()
}

pub(super) fn result_state(state: ProgramStatusState) -> bool {
    matches!(state, ProgramStatusState::Done | ProgramStatusState::Error)
}

pub(super) fn record_activity(
    records: &BTreeMap<String, StatusRecord>,
    id: &str,
) -> Option<ActivityInfo> {
    let record = records.get(id)?;
    let app = effective_app(records, id);
    Some(ActivityInfo {
        state: status_name(record.state).into(),
        id: id.into(),
        version: record.version,
        unread: !record.acknowledged,
        pending_count: 0,
        kind: status_kind_name(record.kind).map(str::to_owned),
        app: (!app.is_empty()).then_some(app),
        title: (!record.title.is_empty()).then(|| record.title.clone()),
        message: (!record.message.is_empty()).then(|| record.message.clone()),
        percent: record.percent.map(u32::from),
    })
}

pub(super) fn aggregate(records: &BTreeMap<String, StatusRecord>) -> Option<ActivityInfo> {
    let (id, _) = records
        .iter()
        .filter(|(_, record)| !(result_state(record.state) && record.acknowledged))
        .max_by(|(_, a), (_, b)| {
            status_rank(a.state)
                .cmp(&status_rank(b.state))
                .then(a.updated.cmp(&b.updated))
        })?;
    let mut activity = record_activity(records, id)?;
    activity.pending_count = records
        .iter()
        .filter(|(key, record)| {
            *key != id
                && (record.state == ProgramStatusState::Blocked
                    || (record.state == ProgramStatusState::Error && !record.acknowledged))
        })
        .count() as u32;
    Some(activity)
}

fn measured_progress(progress: &ProgressInfo) -> Option<ProgressInfo> {
    match progress.state.as_str() {
        "set" | "pause" | "error" => {
            progress
                .percent
                .filter(|percent| *percent <= 100)
                .map(|percent| ProgressInfo {
                    state: progress.state.clone(),
                    percent: Some(percent),
                })
        }
        _ => None,
    }
}

pub(super) fn blocked_label(kind: Option<&str>) -> &'static str {
    match kind {
        Some("permission") => "Needs approval",
        Some("question") => "Needs an answer",
        Some("auth") => "Sign-in required",
        _ => "Needs input",
    }
}

pub(super) fn program_notice_fallback(
    state: &str,
    kind: Option<&str>,
    app: Option<&str>,
) -> String {
    let app = app.filter(|name| !name.is_empty()).map(app_display_name);
    if state == "error" {
        return match app {
            Some(name) => format!("{name} task failed"),
            None => "Task failed in terminal".into(),
        };
    }
    match (kind, app) {
        (Some("permission"), Some(name)) => format!("{name} needs your approval"),
        (Some("permission"), None) => "Waiting for your approval".into(),
        (Some("question"), Some(name)) => format!("{name} needs an answer"),
        (Some("question"), None) => "Waiting for your answer".into(),
        (Some("auth"), Some(name)) => format!("{name} requires sign-in"),
        (Some("auth"), None) => "Sign-in required to continue".into(),
        (_, Some(name)) => format!("{name} needs your input"),
        (_, None) => "Waiting for your input".into(),
    }
}

fn resolve_status(info: &SessionInfo) -> TerminalStatusInfo {
    let activity = info.activity.as_ref();
    let mut status = TerminalStatusInfo {
        agent_app: info.status.as_ref().and_then(|s| s.agent_app.clone()),
        ..Default::default()
    };
    if info.state == "error" || info.error.is_some() {
        status.state = "hostError".into();
        status.label = "Terminal error".into();
        status.detail = info.error.clone();
    } else if info.state == "exited" || info.state == "closed" {
        status.state = "exited".into();
        status.label = info
            .exit_code
            .map(|code| format!("Exited (code {code})"))
            .unwrap_or_else(|| "Closed".into());
    } else {
        status.state = activity
            .map(|a| a.state.clone())
            .unwrap_or_else(|| "idle".into());
        status.label = match status.state.as_str() {
            "blocked" => blocked_label(activity.and_then(|a| a.kind.as_deref())),
            "error" => "Task failed",
            "working" => "Working",
            "done" => "Done",
            _ => "",
        }
        .into();
        if let Some(activity) = activity {
            status.detail = activity.message.clone().or_else(|| activity.title.clone());
            status.app = activity.app.clone();
            status.pending_count = activity.pending_count;
        }
        let measured = info.progress.as_ref().and_then(measured_progress);
        let progress = measured.map(|progress| ("osc9", progress)).or_else(|| {
            activity
                .filter(|activity| activity.state == "working")
                .and_then(|activity| activity.percent)
                .map(|percent| {
                    (
                        "osc7501",
                        ProgressInfo {
                            state: "set".into(),
                            percent: Some(percent),
                        },
                    )
                })
        });
        status.progress = progress.and_then(|(source, progress)| {
            let percent = progress.percent?;
            let label = match progress.state.as_str() {
                "pause" => format!("Terminal progress paused · {percent}%"),
                "error" => format!("Terminal progress error · {percent}%"),
                _ => format!("Terminal progress {percent}%"),
            };
            Some(ResolvedProgress {
                source: source.into(),
                state: progress.state,
                percent: Some(percent),
                indeterminate: false,
                animate: false,
                label,
            })
        });
    }
    status
}

pub(super) fn new_session_info(
    id: String,
    cwd: String,
    state: &'static str,
    pid: Option<u32>,
) -> SessionInfo {
    SessionInfo {
        id,
        cwd,
        current_cwd: None,
        title: String::new(),
        icon_name: String::new(),
        state: state.into(),
        exit_code: None,
        error: None,
        input_warning: None,
        pid,
        progress: None,
        activity: None,
        context: None,
        comment: String::new(),
        user_vars: Vec::new(),
        mouse_shape: "text".into(),
        at_prompt: false,
        shell_phase: "unknown".into(),
        last_command: None,
        last_exit_code: None,
        status_revision: 0,
        status: Some(TerminalStatusInfo::default()),
        group_id: None,
    }
}

pub(super) fn clear_transient(info: &mut SessionInfo) {
    info.progress = None;
    info.activity = None;
    if let Some(s) = info.status.as_mut() {
        s.agent_app = None;
    }
    info.mouse_shape = "text".into();
    info.at_prompt = false;
    info.shell_phase = "unknown".into();
}

pub(super) fn resolved(mut info: SessionInfo) -> SessionInfo {
    info.status = Some(resolve_status(&info));
    info
}

pub(super) fn clear_status_subtree(records: &mut BTreeMap<String, StatusRecord>, id: &str) {
    if id.is_empty() {
        records.clear();
        return;
    }
    records.remove(id);
    let prefix = format!("{id}/");
    records.retain(|key, _| !key.starts_with(&prefix));
}
