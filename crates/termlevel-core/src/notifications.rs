//! Core-owned notification history, independent of any UI window lifetime.

use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use termlevel_protocol::pb::{GitNotice, Notice, ProgramNotice};
use tokio::sync::Notify;

const HISTORY_LIMIT: usize = 100;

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

    fn clear(&mut self) -> bool {
        let changed = !self.entries.is_empty();
        if changed {
            self.entries.clear();
            self.revision += 1;
        }
        self.external.clear();
        changed
    }

    fn read_all(&mut self) -> bool {
        if self.entries.iter().any(|entry| entry.unread) {
            for entry in &mut self.entries {
                entry.unread = false;
            }
            self.revision += 1;
            true
        } else {
            false
        }
    }
}

/// Thread-safe notification history owned by a `CoreHost`.
#[derive(Default)]
pub struct NotificationStore {
    history: Mutex<History>,
    changed: Arc<Notify>,
}

impl NotificationStore {
    pub fn notifier(&self) -> Arc<Notify> {
        self.changed.clone()
    }

    pub fn record_external(
        &self,
        session_id: &str,
        external_id: &str,
        level: &str,
        title: &str,
        body: &str,
        source_title: &str,
    ) {
        let key = (session_id.to_owned(), external_id.to_owned());
        let now = now_ms();
        let mut history = self.history.lock().unwrap();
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
        drop(history);
        self.changed.notify_waiters();
    }

    pub fn dismiss_external(&self, session_id: &str, external_id: &str) {
        let key = (session_id.to_owned(), external_id.to_owned());
        let mut history = self.history.lock().unwrap();
        let Some(recorded) = history.external.remove(&key) else {
            return;
        };
        if history.remove(&recorded) {
            drop(history);
            self.changed.notify_waiters();
        }
    }

    pub fn clear_session_external(&self, session_id: &str) {
        let mut history = self.history.lock().unwrap();
        history.external.retain(|(sid, _), _| sid != session_id);
    }

    pub fn record(
        &self,
        source: &str,
        level: &str,
        session_id: Option<&str>,
        title: &str,
        body: &str,
        source_title: &str,
    ) {
        let added = self
            .history
            .lock()
            .unwrap()
            .push(
                (source, level, session_id),
                title,
                body,
                source_title,
                now_ms(),
            )
            .is_some();
        if added {
            self.changed.notify_waiters();
        }
    }

    pub fn record_program(
        &self,
        session_id: &str,
        program: ProgramNotice,
        level: &str,
        title: &str,
        body: &str,
        source_title: &str,
    ) {
        let added = self
            .history
            .lock()
            .unwrap()
            .push_entry(
                ("terminal", level, Some(session_id)),
                title,
                body,
                now_ms(),
                Some(program),
                None,
                source_title,
            )
            .is_some();
        if added {
            self.changed.notify_waiters();
        }
    }

    pub fn revision(&self) -> u64 {
        self.history.lock().unwrap().revision
    }

    pub fn snapshot(&self) -> (u64, Vec<Notice>) {
        let history = self.history.lock().unwrap();
        (history.revision, history.entries.iter().cloned().collect())
    }

    pub fn list(&self) -> Vec<Notice> {
        self.snapshot().1
    }

    pub fn read_all(&self) {
        if self.history.lock().unwrap().read_all() {
            self.changed.notify_waiters();
        }
    }

    pub fn clear(&self) {
        if self.history.lock().unwrap().clear() {
            self.changed.notify_waiters();
        }
    }

    pub fn dismiss(&self, id: &str) {
        if self.history.lock().unwrap().remove(id) {
            self.changed.notify_waiters();
        }
    }

    pub fn report(&self, level: &str, title: &str, body: &str) {
        let level = if level == "info" { "info" } else { "error" };
        self.record("app", level, None, title, body, "");
    }

    #[allow(clippy::too_many_arguments)]
    pub fn report_git(
        &self,
        level: &str,
        action: &str,
        group_id: &str,
        repo: &str,
        branch: Option<&str>,
        title: &str,
        body: &str,
    ) {
        let level = if level == "error" { "error" } else { "success" };
        let git = GitNotice {
            action: bounded(action, 32),
            group_id: bounded(group_id, 160),
            repo: bounded(repo, 160),
            branch: branch
                .map(|value| bounded(value, 160))
                .filter(|value| !value.is_empty()),
        };
        let added = self
            .history
            .lock()
            .unwrap()
            .push_entry(
                ("git", level, None),
                title,
                body,
                now_ms(),
                None,
                Some(git),
                "",
            )
            .is_some();
        if added {
            self.changed.notify_waiters();
        }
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
    }
}
