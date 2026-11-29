//! Conversions between protobuf wire types and NSH `JsObject` / `nsh_base` types.

use crate::{
    notifications::{GitNotice, Notice, ProgramNotice},
    search::{output::OutputMatch, output::OutputResults, types::SearchRange},
    sessions::{
        ActivityInfo, DaemonGroupInfo, ProgressInfo, ResolvedProgress, SessionContext, SessionInfo,
        TerminalStatusInfo, UserVar,
    },
};
use nsh_base::{TerminalColor, TerminalRun, TerminalStyle};
use termlevel_protocol::{
    GridRun as ProtoGridRun, TerminalColor as ProtoColor, TerminalStyle as ProtoStyle, pb,
};

impl From<pb::ProgressInfo> for ProgressInfo {
    fn from(v: pb::ProgressInfo) -> Self {
        Self {
            state: v.state,
            percent: v.percent,
        }
    }
}

impl From<pb::ActivityInfo> for ActivityInfo {
    fn from(v: pb::ActivityInfo) -> Self {
        Self {
            state: v.state,
            id: v.id,
            version: v.version,
            unread: v.unread,
            pending_count: v.pending_count,
            kind: v.kind,
            app: v.app,
            title: v.title,
            message: v.message,
            percent: v.percent,
        }
    }
}

impl From<pb::ResolvedProgress> for ResolvedProgress {
    fn from(v: pb::ResolvedProgress) -> Self {
        Self {
            source: v.source,
            state: v.state,
            percent: v.percent,
            indeterminate: v.indeterminate,
            animate: v.animate,
            label: v.label,
        }
    }
}

impl From<pb::TerminalStatusInfo> for TerminalStatusInfo {
    fn from(v: pb::TerminalStatusInfo) -> Self {
        Self {
            state: v.state,
            label: v.label,
            detail: v.detail,
            app: v.app,
            agent_app: v.agent_app,
            pending_count: v.pending_count,
            progress: v.progress.map(Into::into),
        }
    }
}

impl From<pb::SessionContext> for SessionContext {
    fn from(v: pb::SessionContext) -> Self {
        Self {
            id: v.id,
            kind: v.kind,
            user: v.user,
            hostname: v.hostname,
            cwd: v.cwd,
            comm: v.comm,
            cmdline: v.cmdline,
            session: v.session,
            container: v.container,
            vm: v.vm,
            pid: v.pid,
            exit: v.exit,
            status: v.status,
            signal: v.signal,
        }
    }
}

impl From<pb::UserVar> for UserVar {
    fn from(v: pb::UserVar) -> Self {
        Self {
            name: v.name,
            value: v.value,
        }
    }
}

impl From<pb::SessionInfo> for SessionInfo {
    fn from(v: pb::SessionInfo) -> Self {
        Self {
            id: v.id,
            cwd: v.cwd,
            current_cwd: v.current_cwd,
            title: v.title,
            icon_name: v.icon_name,
            state: v.state,
            exit_code: v.exit_code,
            error: v.error,
            input_warning: v.input_warning,
            pid: v.pid,
            progress: v.progress.map(Into::into),
            activity: v.activity.map(Into::into),
            context: v.context.map(Into::into),
            comment: v.comment,
            user_vars: v.user_vars.into_iter().map(Into::into).collect(),
            mouse_shape: v.mouse_shape,
            at_prompt: v.at_prompt,
            shell_phase: v.shell_phase,
            last_command: v.last_command,
            last_exit_code: v.last_exit_code,
            status_revision: v.status_revision,
            status: v.status.map(Into::into).unwrap_or_default(),
            group_id: v.group_id,
        }
    }
}

impl From<pb::GroupInfo> for DaemonGroupInfo {
    fn from(v: pb::GroupInfo) -> Self {
        Self {
            id: v.id,
            title: v.title,
            cwd: v.cwd,
            color: v.color,
        }
    }
}

impl From<pb::ProgramNotice> for ProgramNotice {
    fn from(v: pb::ProgramNotice) -> Self {
        Self {
            record_id: v.record_id,
            version: v.version,
            kind: v.kind,
            app: v.app,
            title: v.title,
            message: v.message,
        }
    }
}

impl From<pb::GitNotice> for GitNotice {
    fn from(v: pb::GitNotice) -> Self {
        Self {
            action: v.action,
            group_id: v.group_id,
            repo: v.repo,
            branch: v.branch,
        }
    }
}

impl From<pb::Notice> for Notice {
    fn from(v: pb::Notice) -> Self {
        Self {
            id: v.id,
            source: v.source,
            level: v.level,
            session_id: v.session_id,
            title: v.title,
            body: v.body,
            created_at: v.created_at,
            unread: v.unread,
            count: v.count,
            program: v.program.map(Into::into),
            git: v.git.map(Into::into),
            source_title: v.source_title,
        }
    }
}

impl From<pb::OutputResults> for OutputResults {
    fn from(v: pb::OutputResults) -> Self {
        Self {
            matches: v
                .matches
                .into_iter()
                .map(|m| OutputMatch {
                    id: m.id,
                    session_id: m.session_id,
                    text: m.text,
                    ranges: m
                        .ranges
                        .into_iter()
                        .map(|r| SearchRange {
                            start: r.start,
                            end: r.end,
                        })
                        .collect(),
                })
                .collect(),
            partial: v.partial,
        }
    }
}

pub(crate) fn to_nsh_color(color: ProtoColor) -> TerminalColor {
    match color {
        ProtoColor::Indexed(n) => TerminalColor::Indexed(n),
        ProtoColor::Rgb(r, g, b) => TerminalColor::Rgb(r, g, b),
    }
}

pub(crate) fn to_nsh_style(style: ProtoStyle) -> TerminalStyle {
    let mut out = TerminalStyle::default();
    out.fg = style.fg.map(to_nsh_color);
    out.bg = style.bg.map(to_nsh_color);
    out.bold = style.bold;
    out.dim = style.dim;
    out.italic = style.italic;
    out.underline = style.underline;
    out.strikethrough = style.strikethrough;
    out.inverse = style.inverse;
    out.hidden = style.hidden;
    out
}

pub(crate) fn to_grid_run(run: ProtoGridRun) -> crate::terminal::GridRun {
    crate::terminal::GridRun {
        col: run.col,
        cells: run.cells,
        run: TerminalRun::new(run.text, to_nsh_style(run.style)),
        selected: run.selected,
        hyperlink: run.hyperlink,
    }
}
