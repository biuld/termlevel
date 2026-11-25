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

#[derive(Default)]
struct History {
    entries: VecDeque<Notice>,
    sequence: u64,
    revision: u64,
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
        source: &str,
        level: &str,
        session_id: Option<&str>,
        title: &str,
        body: &str,
        source_title: &str,
        now: u64,
    ) -> Option<String> {
        self.push_with_program(
            (source, level, session_id),
            title,
            body,
            now,
            None,
            source_title,
        )
    }

    fn push_with_program(
        &mut self,
        origin: (&str, &str, Option<&str>),
        title: &str,
        body: &str,
        now: u64,
        program: Option<ProgramNotice>,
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
        self.entries.push_front(Notice {
            id: format!("notice-{}", self.sequence),
            source: source.into(),
            level: level.into(),
            session_id: session_id.map(str::to_owned),
            title,
            body,
            created_at: now,
            unread: true,
            count: 1,
            program,
            source_title,
        });
        self.entries.truncate(HISTORY_LIMIT);
        self.entries.front().map(|entry| entry.id.clone())
    }
    fn remove(&mut self, id: &str) -> bool {
        let before = self.entries.len();
        self.entries.retain(|entry| entry.id != id);
        if self.entries.len() != before {
            self.revision += 1;
            true
        } else {
            false
        }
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

fn external() -> &'static Mutex<HashMap<(String, String), String>> {
    static EXTERNAL: OnceLock<Mutex<HashMap<(String, String), String>>> = OnceLock::new();
    EXTERNAL.get_or_init(Default::default)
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
    let previous = external().lock().unwrap().remove(&key);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let mut history = history().lock().unwrap();
    if let Some(previous) = previous {
        history.remove(&previous);
    }
    let recorded = history.push(
        "terminal",
        level,
        Some(session_id),
        title,
        body,
        source_title,
        now,
    );
    drop(history);
    if let Some(recorded) = recorded {
        external().lock().unwrap().insert(key, recorded);
    }
}

/// Close an OSC 99 notification by its program identifier.
pub(crate) fn dismiss_external(session_id: &str, external_id: &str) {
    let key = (session_id.to_owned(), external_id.to_owned());
    let Some(recorded) = external().lock().unwrap().remove(&key) else {
        return;
    };
    history().lock().unwrap().remove(&recorded);
}

pub(crate) fn record(
    source: &str,
    level: &str,
    session_id: Option<&str>,
    title: &str,
    body: &str,
    source_title: &str,
) {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    history()
        .lock()
        .unwrap()
        .push(source, level, session_id, title, body, source_title, now);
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
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    history().lock().unwrap().push_with_program(
        ("terminal", level, Some(session_id)),
        title,
        body,
        now,
        Some(program),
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
        let mut history = history().lock().unwrap();
        if !history.entries.is_empty() {
            history.entries.clear();
            history.revision += 1;
        }
        external().lock().unwrap().clear();
    }
    /// Remove one entry; its source session is unaffected.
    pub fn dismiss(id: String) {
        let mut history = history().lock().unwrap();
        let before = history.entries.len();
        history.entries.retain(|entry| entry.id != id);
        if history.entries.len() != before {
            history.revision += 1;
        }
    }
    /// App UI errors share the same history as Rust session diagnostics.
    pub fn report(title: String, body: String) {
        record("app", "error", None, &title, &body, "");
    }
    /// App operations can also publish successful informational notices.
    pub fn report_info(title: String, body: String) {
        record("app", "info", None, &title, &body, "");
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
                "terminal",
                "info",
                Some("s1"),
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
        history.push("app", "error", Some("s1"), "Build", "104", "", 312001);
        assert!(history.entries.front().unwrap().unread);
        assert_eq!(history.entries.front().unwrap().source, "app");
        assert_eq!(
            history.entries.front().unwrap().session_id.as_deref(),
            Some("s1")
        );
        history.entries.clear();
        history.push("app", "warning", None, "Later", "", "", 400000);
        assert_eq!(history.entries.front().unwrap().id, "notice-107");
    }
    #[test]
    fn repeated_notices_coalesce_but_new_arrivals_become_unread() {
        let mut history = History::default();
        history.push("terminal", "info", Some("s1"), "Done", "中文", "ALPHA", 1);
        history.read_all();
        history.push("terminal", "info", Some("s1"), "Done", "中文", "ALPHA", 2);
        assert_eq!(history.entries.len(), 1);
        assert_eq!(history.entries[0].count, 2);
        assert!(history.entries[0].unread);
        assert_eq!(history.entries[0].source_title, "ALPHA");
        history.push("terminal", "info", Some("s2"), "Done", "中文", "BETA", 3);
        assert_eq!(history.entries.len(), 2);
        assert_eq!(history.entries[0].source_title, "BETA");
        assert_eq!(history.entries[1].source_title, "ALPHA");
        history.push("terminal", "info", Some("s2"), "Done", "中文", "BETA", 3000);
        assert_eq!(history.entries.len(), 3);
    }
}
