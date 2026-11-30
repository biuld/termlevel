//! OSC 9;4 progress, OSC 7501 program status, OSC 133 semantic prompts, and acknowledgements.

use super::*;

impl Session {
    pub(super) fn apply_progress(&self, report: ProgressReport) {
        let next = (report.state != ProgressState::Remove).then(|| ProgressInfo {
            state: progress_name(report.state).into(),
            percent: report.percent.map(u32::from),
        });
        let mut info = self.info.lock().unwrap();
        if info.state == "running" {
            info.progress = next;
        }
    }

    pub(super) fn apply_program_status(&self, report: ProgramStatusReport) {
        let id = report.id;
        let track_agent = report.state != ProgramStatusState::Clear && is_agent_app(&report.app);
        let control = track_agent.then(|| self.control.lock().unwrap());
        let mut status_state = self.status.lock().unwrap();
        let mut info = self.info.lock().unwrap();
        if info.state != "running"
            && !(info.state == "exited"
                && (result_state(report.state) || report.state == ProgramStatusState::Clear))
        {
            return;
        }
        status_state.sequence += 1;
        let sequence = status_state.sequence;
        let mut notify = None;
        if report.state == ProgramStatusState::Clear {
            clear_status_subtree(&mut status_state.records, &id);
            if status_state
                .agent
                .as_ref()
                .is_some_and(|agent| agent.is_in_subtree(&id))
            {
                status_state.agent = None;
                self.has_agent.store(false, Ordering::Release);
                if let Some(s) = info.status.as_mut() {
                    s.agent_app = None;
                }
            }
        } else {
            if track_agent
                && info.state == "running"
                && let Some(control) = control.as_ref()
            {
                status_state.agent = Some(AgentSource {
                    id: id.clone(),
                    foreground: control
                        .foreground_group()
                        .filter(|group| Some(*group as u32) != info.pid),
                });
                self.has_agent.store(true, Ordering::Release);
                self.wake_wait_thread();
                info.status
                    .get_or_insert_with(TerminalStatusInfo::default)
                    .agent_app = Some(report.app.clone());
            }
            let previous = status_state.records.get(&id);
            let entered = previous.is_none_or(|old| old.state != report.state);
            let version = previous
                .filter(|_| !entered)
                .map(|old| old.version)
                .unwrap_or(sequence);
            let acknowledged = previous.is_some_and(|old| !entered && old.acknowledged);
            status_state.records.insert(
                id.clone(),
                StatusRecord {
                    state: report.state,
                    kind: report.kind,
                    percent: report.percent,
                    app: clean_status_text(&report.app, 128),
                    title: clean_status_text(&report.title, 640),
                    message: clean_status_text(&report.message, 4096),
                    updated: sequence,
                    version,
                    acknowledged,
                },
            );
            if entered
                && matches!(
                    report.state,
                    ProgramStatusState::Blocked | ProgramStatusState::Error
                )
            {
                notify = record_activity(&status_state.records, &id);
            }
            while status_state.records.len() > STATUS_RECORD_LIMIT {
                let oldest = status_state
                    .records
                    .iter()
                    .min_by_key(|(_, r)| r.updated)
                    .map(|(id, _)| id.clone());
                let Some(oldest) = oldest else { break };
                status_state.records.remove(&oldest);
            }
        }
        drop(control);
        info.activity = aggregate(&status_state.records);
        info.status_revision = sequence;
        let notice_context = notify.map(|activity| {
            let session_id = info.id.clone();
            let title = clean_status_text(&info.title, 160);
            (activity, session_id, title)
        });
        drop(info);
        drop(status_state);
        if let Some((activity, session_id, terminal)) = notice_context {
            let headline = if activity.state == "error" {
                "Task failed"
            } else {
                blocked_label(activity.kind.as_deref())
            };
            let terminal = if terminal.is_empty() {
                "Terminal"
            } else {
                &terminal
            };
            let body = [
                activity.app.as_deref(),
                activity.message.as_deref().or(activity.title.as_deref()),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" · ");
            self.notifications.record_program(
                &session_id,
                ProgramNotice {
                    record_id: activity.id,
                    version: activity.version,
                    kind: activity.kind,
                    app: activity.app,
                    title: activity.title,
                    message: activity.message,
                },
                if activity.state == "error" {
                    "error"
                } else {
                    "warning"
                },
                &format!("{headline} · {terminal}"),
                &body,
                terminal,
            );
        }
    }

    pub(super) fn apply_semantic_prompt(&self, report: SemanticPromptReport) {
        let mut status_state = self.status.lock().unwrap();
        let mut info = self.info.lock().unwrap();
        if info.state != "running" {
            return;
        }
        if report.kind == SemanticPromptKind::PromptStart {
            status_state
                .records
                .retain(|_, record| result_state(record.state));
            info.activity = aggregate(&status_state.records);
            info.progress = None;
        }
        info.at_prompt = match report.kind {
            SemanticPromptKind::PromptStart => true,
            SemanticPromptKind::InputStart => report.cursor_at_prompt,
            SemanticPromptKind::OutputStart | SemanticPromptKind::CommandEnd => false,
        };
        if !report.command.is_empty() {
            info.last_command = Some(clean_status_text(&report.command, 512));
        }
        if report.kind == SemanticPromptKind::CommandEnd {
            info.last_exit_code = report.has_exit_code.then_some(report.exit_code);
        }
        info.shell_phase = match report.kind {
            SemanticPromptKind::PromptStart => "prompt",
            SemanticPromptKind::InputStart => "input",
            SemanticPromptKind::OutputStart => "output",
            SemanticPromptKind::CommandEnd => "commandEnd",
        }
        .into();
    }

    pub fn acknowledge(&self, observed_revision: u64) {
        let mut status_state = self.status.lock().unwrap();
        if observed_revision > status_state.sequence {
            return;
        }
        let mut changed = false;
        for record in status_state.records.values_mut() {
            if record.version <= observed_revision
                && !record.acknowledged
                && (result_state(record.state) || record.state == ProgramStatusState::Blocked)
            {
                record.acknowledged = true;
                changed = true;
            }
        }
        if changed {
            self.info.lock().unwrap().activity = aggregate(&status_state.records);
            drop(status_state);
            self.bump_revision();
        }
    }
}
