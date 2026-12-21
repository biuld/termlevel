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
            let entered = previous.is_none_or(|old| {
                old.state != report.state
                    || (report.state == ProgramStatusState::Blocked && old.kind != report.kind)
            });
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
        if let Some((activity, session_id, raw_title)) = notice_context {
            let headline = if activity.state == "error" {
                "Task failed"
            } else {
                blocked_label(activity.kind.as_deref())
            };
            let terminal = if raw_title.is_empty() {
                "Terminal"
            } else {
                &raw_title
            };
            let app_label = activity.app.as_deref().map(app_display_name);
            let show_app = app_label.filter(|label| {
                !label.eq_ignore_ascii_case(terminal)
                    && activity
                        .app
                        .as_deref()
                        .is_none_or(|raw| !raw.eq_ignore_ascii_case(terminal))
            });
            let body = match (activity.message.as_deref(), activity.title.as_deref()) {
                (Some(msg), Some(title)) if !title.eq_ignore_ascii_case(msg) => {
                    [Some(msg), Some(title), show_app]
                        .into_iter()
                        .flatten()
                        .collect::<Vec<_>>()
                        .join(" · ")
                }
                (Some(text), _) | (None, Some(text)) => [Some(text), show_app]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>()
                    .join(" · "),
                (None, None) => program_notice_fallback(
                    &activity.state,
                    activity.kind.as_deref(),
                    activity.app.as_deref(),
                ),
            };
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
                &raw_title,
            );
        }
    }

    pub(super) fn apply_semantic_prompt(&self, report: SemanticPromptReport) {
        let mut status_state = self.status.lock().unwrap();
        let mut info = self.info.lock().unwrap();
        if info.state != "running" {
            return;
        }
        if report.kind == SemanticPromptKind::PromptStart
            && report.prompt_kind == SemanticPromptPromptKind::Primary
        {
            let before = status_state.records.len();
            status_state
                .records
                .retain(|_, record| result_state(record.state));
            if status_state.records.len() != before {
                status_state.sequence += 1;
                info.status_revision = status_state.sequence;
            }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn test_session(notifications: Arc<NotificationStore>) -> Arc<Session> {
        let (tx, _rx) = broadcast::channel(32);
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.args(["-c", "sleep 5"]);
        Session::start(
            "test-program-status".into(),
            "/tmp".into(),
            cmd,
            (None, None),
            100,
            None,
            notifications,
            Arc::new(ClipboardRouter::default()),
            tx,
        )
        .expect("start session")
    }

    #[test]
    fn blocked_kind_change_retriggers_notification_and_leaves_empty_source_title_unset() {
        let notifications = Arc::new(NotificationStore::default());
        let session = test_session(notifications.clone());

        session.apply_program_status(ProgramStatusReport {
            state: ProgramStatusState::Blocked,
            kind: ProgramStatusKind::Permission,
            percent: None,
            id: String::new(),
            app: "codex".into(),
            title: String::new(),
            message: "Run tests?".into(),
        });
        let info1 = session.info();
        let rev1 = info1.status_revision;
        assert!(info1.activity.as_ref().unwrap().unread);
        let list1 = notifications.list();
        assert_eq!(list1.len(), 1);
        assert_eq!(list1[0].title, "Needs approval · Terminal");
        assert_eq!(list1[0].source_title, "");

        session.acknowledge(rev1);
        assert!(!session.info().activity.as_ref().unwrap().unread);

        // Same blocked kind with different message must not re-notify or re-mark unread.
        session.apply_program_status(ProgramStatusReport {
            state: ProgramStatusState::Blocked,
            kind: ProgramStatusKind::Permission,
            percent: None,
            id: String::new(),
            app: "codex".into(),
            title: String::new(),
            message: "Run tests? (updated)".into(),
        });
        assert!(!session.info().activity.as_ref().unwrap().unread);
        assert_eq!(notifications.list().len(), 1);

        // Switching blocked kind (permission -> question) is a new user prompt.
        session.apply_program_status(ProgramStatusReport {
            state: ProgramStatusState::Blocked,
            kind: ProgramStatusKind::Question,
            percent: None,
            id: String::new(),
            app: "codex".into(),
            title: String::new(),
            message: "Which branch?".into(),
        });
        let info2 = session.info();
        assert!(info2.activity.as_ref().unwrap().unread);
        assert_eq!(
            info2.activity.as_ref().unwrap().kind.as_deref(),
            Some("question")
        );
        let list2 = notifications.list();
        assert_eq!(list2.len(), 2);
        assert_eq!(list2[0].title, "Needs an answer · Terminal");
        assert_eq!(list2[0].body, "Which branch? · Codex");

        session.close();
    }

    #[test]
    fn program_notice_formats_fallbacks_multiline_text_and_subtask_titles() {
        let notifications = Arc::new(NotificationStore::default());
        let session = test_session(notifications.clone());

        // Missing message and title falls back to a readable prompt with friendly app name.
        session.apply_program_status(ProgramStatusReport {
            state: ProgramStatusState::Blocked,
            kind: ProgramStatusKind::Permission,
            percent: None,
            id: "a".into(),
            app: "claude-code".into(),
            title: String::new(),
            message: String::new(),
        });
        // Missing app as well produces a clean generic prompt.
        session.apply_program_status(ProgramStatusReport {
            state: ProgramStatusState::Blocked,
            kind: ProgramStatusKind::Auth,
            percent: None,
            id: "b".into(),
            app: String::new(),
            title: String::new(),
            message: String::new(),
        });
        // Both title and multiline message preserve subtask title and collapse newlines to spaces.
        session.apply_program_status(ProgramStatusReport {
            state: ProgramStatusState::Error,
            kind: ProgramStatusKind::None,
            percent: None,
            id: "c".into(),
            app: "terraform".into(),
            title: "us-east".into(),
            message: "Apply failed:\nmissing credentials\r\n".into(),
        });

        let list = notifications.list();
        assert_eq!(list.len(), 3);
        assert_eq!(list[2].title, "Needs approval · Terminal");
        assert_eq!(list[2].body, "Claude Code needs your approval");
        assert_eq!(list[1].title, "Sign-in required · Terminal");
        assert_eq!(list[1].body, "Sign-in required to continue");
        assert_eq!(list[0].title, "Task failed · Terminal");
        assert_eq!(
            list[0].body,
            "Apply failed: missing credentials · us-east · terraform"
        );
        assert_eq!(
            list[0].program.as_ref().and_then(|p| p.message.as_deref()),
            Some("Apply failed: missing credentials")
        );

        session.close();
    }

    #[test]
    fn only_primary_prompt_start_clears_active_status_and_advances_status_revision() {
        let notifications = Arc::new(NotificationStore::default());
        let session = test_session(notifications);

        session.apply_progress(ProgressReport {
            state: ProgressState::Set,
            percent: Some(42),
        });
        session.apply_program_status(ProgramStatusReport {
            state: ProgramStatusState::Working,
            kind: ProgramStatusKind::None,
            percent: Some(42),
            id: String::new(),
            app: "codex".into(),
            title: String::new(),
            message: "Working".into(),
        });
        let rev_before = session.info().status_revision;

        for kind in [
            SemanticPromptPromptKind::Right,
            SemanticPromptPromptKind::Continuation,
            SemanticPromptPromptKind::Secondary,
        ] {
            session.apply_semantic_prompt(SemanticPromptReport {
                kind: SemanticPromptKind::PromptStart,
                prompt_kind: kind,
                has_exit_code: false,
                exit_code: 0,
                command: String::new(),
                error: String::new(),
                cursor_at_prompt: true,
            });
            let info = session.info();
            assert_eq!(
                info.status.as_ref().map(|s| s.state.as_str()),
                Some("working")
            );
            assert!(info.progress.is_some());
            assert_eq!(info.status_revision, rev_before);
        }

        session.apply_semantic_prompt(SemanticPromptReport {
            kind: SemanticPromptKind::PromptStart,
            prompt_kind: SemanticPromptPromptKind::Primary,
            has_exit_code: false,
            exit_code: 0,
            command: String::new(),
            error: String::new(),
            cursor_at_prompt: true,
        });
        let info_after = session.info();
        assert_eq!(
            info_after.status.as_ref().map(|s| s.state.as_str()),
            Some("idle")
        );
        assert!(info_after.progress.is_none());
        assert!(info_after.status_revision > rev_before);

        session.close();
    }
}
