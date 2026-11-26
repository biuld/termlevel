//! Process-local notification history, independent of terminal view lifetime.
use nsh_core::prelude::*;
use std::{
    collections::{HashMap, VecDeque},
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

const HISTORY_LIMIT: usize = 100;

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct Notice {
    pub id: String,
    pub source: String,
    pub level: String,
    pub session_id: Option<String>,
    pub title: String,
    pub body: String,
    pub created_at: u64,
    pub unread: bool,
    pub count: u32,
    pub program: Option<ProgramNotice>,
    pub git: Option<GitNotice>,
    /// Terminal title when this notice was recorded. Later OSC titles must not rewrite it.
    pub source_title: String,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct ProgramNotice {
    pub record_id: String,
    pub version: u64,
    pub kind: Option<String>,
    pub app: Option<String>,
    pub title: Option<String>,
    pub message: Option<String>,
}

#[derive(Clone, Debug, PartialEq, JsObject)]
pub struct GitNotice {
    pub action: String,
    pub group_id: String,
    pub repo: String,
    pub branch: Option<String>,
}

#[derive(Default)]
struct History {
    entries: VecDeque<Notice>,
    external: HashMap<(String, String), String>,
    sequence: u64,
    revision: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn bounded(text: &str, limit: usize) -> String {
    text.chars()
        .filter(|c| !c.is_control() || *c == '\n' || *c == '\t')
        .take(limit)
        .collect()
}

impl History {
    fn push(
        &mut self,
        origin: (&str, &str, Option<&str>),
        title: &str,
        body: &str,
        source_title: &str,
        now: u64,
    ) -> Option<String> {
        self.push_entry(origin, title, body, now, None, None, source_title)
    }

    #[allow(clippy::too_many_arguments)]
    fn push_entry(
        &mut self,
        origin: (&str, &str, Option<&str>),
        title: &str,
        body: &str,
        now: u64,
        program: Option<ProgramNotice>,
        git: Option<GitNotice>,
        source_title: &str,
    ) -> Option<String> {
        let (source, level, session_id) = origin;
        let title = bounded(title, 160);
        let body = bounded(body, 4096);
        let source_title = bounded(source_title, 160);
        if title.is_empty() && body.is_empty() {
            return None;
        }
        self.revision += 1;
        if let Some(last) = self.entries.front_mut()
            && last.source == source
            && last.level == level
            && last.session_id.as_deref() == session_id
            && last.program == program
            && last.git == git
            && last.title == title
            && last.body == body
            && now.saturating_sub(last.created_at) < 2000
        {
            last.count = last.count.saturating_add(1);
            last.created_at = now;
            last.unread = true;
            if !source_title.is_empty() {
                last.source_title = source_title;
            }
            return Some(last.id.clone());
        }
        self.sequence += 1;
        let id = format!("notice-{}", self.sequence);
        self.entries.push_front(Notice {
            id: id.clone(),
            source: source.into(),
            level: level.into(),
            session_id: session_id.map(str::to_owned),
            title,
            body,
            created_at: now,
            unread: true,
            count: 1,
            program,
            git,
            source_title,
        });
        while self.entries.len() > HISTORY_LIMIT {
            if let Some(evicted) = self.entries.pop_back() {
                self.external
                    .retain(|_, notice_id| notice_id != &evicted.id);
            }
        }
        Some(id)
    }

    fn remove(&mut self, id: &str) -> bool {
        let before = self.entries.len();
        self.entries.retain(|entry| entry.id != id);
        if self.entries.len() != before {
            self.external.retain(|_, notice_id| notice_id != id);
            self.revision += 1;
            true
        } else {
            false
        }
    }

    fn clear(&mut self) {
        if !self.entries.is_empty() {
            self.entries.clear();
            self.revision += 1;
        }
        self.external.clear();
    }

    fn read_all(&mut self) {
        if self.entries.iter().any(|entry| entry.unread) {
            for entry in &mut self.entries {
                entry.unread = false;
            }
            self.revision += 1;
        }
    }
}

fn history() -> &'static Mutex<History> {
    static HISTORY: OnceLock<Mutex<History>> = OnceLock::new();
    HISTORY.get_or_init(Default::default)
}

/// Record an OSC 99 notification keyed by its program identifier. A repeated
/// identifier replaces the earlier history entry instead of adding a duplicate.
pub(crate) fn record_external(
    session_id: &str,
    external_id: &str,
    level: &str,
    title: &str,
    body: &str,
    source_title: &str,
) {
    let key = (session_id.to_owned(), external_id.to_owned());
    let now = now_ms();
    let mut history = history().lock().unwrap();
    if let Some(previous) = history.external.remove(&key) {
        history.remove(&previous);
    }
    if let Some(recorded) = history.push(
        ("terminal", level, Some(session_id)),
        title,
        body,
        source_title,
        now,
    ) {
        history.external.insert(key, recorded);
    }
}

/// Close an OSC 99 notification by its program identifier.
pub(crate) fn dismiss_external(session_id: &str, external_id: &str) {
    let key = (session_id.to_owned(), external_id.to_owned());
    let mut history = history().lock().unwrap();
    let Some(recorded) = history.external.remove(&key) else {
        return;
    };
    history.remove(&recorded);
}

/// Release OSC 99 external ID mappings for a closed session while preserving
/// already recorded notices in history.
pub(crate) fn clear_session_external(session_id: &str) {
    let mut history = history().lock().unwrap();
    history.external.retain(|(sid, _), _| sid != session_id);
}

pub(crate) fn record(
    source: &str,
    level: &str,
    session_id: Option<&str>,
    title: &str,
    body: &str,
    source_title: &str,
) {
    history().lock().unwrap().push(
        (source, level, session_id),
        title,
        body,
        source_title,
        now_ms(),
    );
}

/// A status transition is keyed by record and generation, not aggregate icon.
pub(crate) fn record_program(
    session_id: &str,
    program: ProgramNotice,
    level: &str,
    title: &str,
    body: &str,
    source_title: &str,
) {
    history().lock().unwrap().push_entry(
        ("terminal", level, Some(session_id)),
        title,
        body,
        now_ms(),
        Some(program),
        None,
        source_title,
    );
}

/// In-app notification history for this host process.
#[module]
pub struct Notifications;

#[module]
impl Notifications {
    /// Changes whenever history or read state changes.
    pub fn revision() -> u64 {
        history().lock().unwrap().revision
    }
    /// Newest first, at most 100 entries.
    pub fn list() -> Vec<Notice> {
        history().lock().unwrap().entries.iter().cloned().collect()
    }
    /// Mark all current entries read.
    pub fn read_all() {
        history().lock().unwrap().read_all();
    }
    /// Remove history without altering session error state.
    pub fn clear() {
        history().lock().unwrap().clear();
    }
    /// Remove one entry; its source session is unaffected.
    pub fn dismiss(id: String) {
        history().lock().unwrap().remove(&id);
    }
    /// App UI errors share the same history as Rust session diagnostics.
    pub fn report(title: String, body: String) {
        record("app", "error", None, &title, &body, "");
    }
    /// App operations can also publish successful informational notices.
    pub fn report_info(title: String, body: String) {
        record("app", "info", None, &title, &body, "");
    }
    /// Record a Git remote operation result with its repository context.
    pub fn report_git(
        level: String,
        action: String,
        group_id: String,
        repo: String,
        branch: Option<String>,
        title: String,
        body: String,
    ) {
        let level = if level == "error" { "error" } else { "success" };
        let git = GitNotice {
            action: bounded(&action, 32),
            group_id: bounded(&group_id, 160),
            repo: bounded(&repo, 160),
            branch: branch
                .map(|value| bounded(&value, 160))
                .filter(|value| !value.is_empty()),
        };
        history().lock().unwrap().push_entry(
            ("git", level, None),
            &title,
            &body,
            now_ms(),
            None,
            Some(git),
            "",
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_history_keeps_sources_and_read_state_and_never_reuses_ids() {
        let mut history = History::default();
        for i in 0..105 {
            history.push(
                ("terminal", "info", Some("s1")),
                "Build",
                &i.to_string(),
                "",
                i * 3000,
            );
        }
        assert_eq!(history.entries.len(), 100);
        assert_eq!(history.entries.front().unwrap().body, "104");
        assert_eq!(history.entries.back().unwrap().body, "5");
        history.read_all();
        assert!(history.entries.iter().all(|entry| !entry.unread));
        history.push(("app", "error", Some("s1")), "Build", "104", "", 312001);
        assert!(history.entries.front().unwrap().unread);
        assert_eq!(history.entries.front().unwrap().source, "app");
        assert_eq!(
            history.entries.front().unwrap().session_id.as_deref(),
            Some("s1")
        );
        history.entries.clear();
        history.push(("app", "warning", None), "Later", "", "", 400000);
        assert_eq!(history.entries.front().unwrap().id, "notice-107");
    }

    #[test]
    fn repeated_notices_coalesce_but_new_arrivals_become_unread() {
        let mut history = History::default();
        history.push(("terminal", "info", Some("s1")), "Done", "中文", "ALPHA", 1);
        history.read_all();
        history.push(("terminal", "info", Some("s1")), "Done", "中文", "ALPHA", 2);
        assert_eq!(history.entries.len(), 1);
        assert_eq!(history.entries[0].count, 2);
        assert!(history.entries[0].unread);
        assert_eq!(history.entries[0].source_title, "ALPHA");
        history.push(("terminal", "info", Some("s2")), "Done", "中文", "BETA", 3);
        assert_eq!(history.entries.len(), 2);
        assert_eq!(history.entries[0].source_title, "BETA");
        assert_eq!(history.entries[1].source_title, "ALPHA");
        history.push(
            ("terminal", "info", Some("s2")),
            "Done",
            "中文",
            "BETA",
            3000,
        );
        assert_eq!(history.entries.len(), 3);
    }

    #[test]
    fn remove_and_eviction_purge_external_mappings() {
        let mut history = History::default();
        let id = history
            .push(("terminal", "info", Some("s1")), "One", "", "", 1)
            .unwrap();
        history
            .external
            .insert(("s1".into(), "ext-1".into()), id.clone());
        assert!(history.remove(&id));
        assert!(history.external.is_empty());

        let old = history
            .push(("terminal", "info", Some("s1")), "Old", "", "", 10)
            .unwrap();
        history
            .external
            .insert(("s1".into(), "ext-old".into()), old);
        for i in 0..HISTORY_LIMIT {
            history.push(
                ("terminal", "info", Some("s1")),
                "Fill",
                &i.to_string(),
                "",
                100 + i as u64 * 3000,
            );
        }
        assert!(history.external.is_empty());
    }

    #[test]
    fn git_notices_preserve_repository_context_and_coalesce() {
        let mut history = History::default();
        let git = GitNotice {
            action: "pull".into(),
            group_id: "g1".into(),
            repo: "termlevel".into(),
            branch: Some("master".into()),
        };
        history.push_entry(
            ("git", "success", None),
            "Pull complete",
            "",
            100,
            None,
            Some(git.clone()),
            "",
        );
        history.push_entry(
            ("git", "success", None),
            "Pull complete",
            "",
            500,
            None,
            Some(git.clone()),
            "",
        );
        assert_eq!(history.entries.len(), 1);
        assert_eq!(history.entries[0].source, "git");
        assert_eq!(history.entries[0].level, "success");
        assert_eq!(history.entries[0].count, 2);
        assert_eq!(history.entries[0].git, Some(git));
    }
}
