use super::*;

struct Scan {
    revision: u64,
    next: usize,
    count: usize,
    hits: Vec<SearchHit>,
}
#[derive(Clone)]
pub(in crate::session_view) struct Search {
    query: Rc<RefCell<String>>,
    pub(super) hits: Rc<RefCell<Arc<Vec<SearchHit>>>>,
    pub(super) index: Rc<Cell<usize>>,
    pub(super) rev: Signal<u64>,
    session: Arc<Session>,
    surface: SurfaceController,
    deadline: Rc<Cell<Option<Instant>>>,
    scan: Rc<RefCell<Option<Scan>>>,
    reveal_pending: Rc<Cell<bool>>,
}
impl Search {
    pub(super) fn new(session: Arc<Session>, surface: SurfaceController) -> Self {
        Self {
            query: Rc::default(),
            hits: Rc::new(RefCell::new(Arc::new(Vec::new()))),
            index: Rc::default(),
            rev: signal(0),
            session,
            surface,
            deadline: Rc::default(),
            scan: Rc::default(),
            reveal_pending: Rc::default(),
        }
    }

    pub(in crate::session_view) fn watch(&self) {
        self.rev.get();
    }
    pub(in crate::session_view) fn apply(&self, query: &str) -> u32 {
        if query.is_empty() || !query.is_ascii() {
            self.session.emulator.lock().unwrap().clear_search();
        }
        if !query.is_empty() {
            self.session.emulator.lock().unwrap().clear_output_focus();
            self.surface.output_hits.set(Arc::new(Vec::new()));
        }
        *self.query.borrow_mut() = query.to_owned();
        self.deadline.set(if query.is_empty() {
            None
        } else {
            Some(Instant::now())
        });
        self.scan.borrow_mut().take();
        *self.hits.borrow_mut() = Arc::new(Vec::new());
        self.index.set(0);
        self.reveal_pending.set(!query.is_empty());
        self.rev.update(|n| *n += 1);
        self.step();
        self.hits.borrow().len() as u32
    }
    pub(in crate::session_view) fn status(&self) -> super::SearchStatus {
        let count = self.hits.borrow().len() as u32;
        super::SearchStatus {
            query: self.query.borrow().clone(),
            count,
            index: if count == 0 {
                0
            } else {
                self.index.get() as u32 + 1
            },
            searching: self.deadline.get().is_some(),
        }
    }
    fn publish(&self, hits: Vec<SearchHit>) {
        self.index
            .set(self.index.get().min(hits.len().saturating_sub(1)));
        let empty = hits.is_empty();
        *self.hits.borrow_mut() = Arc::new(hits);
        self.deadline.set(None);
        if self.reveal_pending.replace(false) && !empty {
            self.reveal(self.index.get());
        }
        self.rev.update(|n| *n += 1);
    }
    pub(in crate::session_view) fn move_by(&self, delta: i32) -> u32 {
        let len = self.hits.borrow().len();
        if len == 0 {
            return 0;
        }
        let next = (self.index.get() as i32 + delta).rem_euclid(len as i32) as usize;
        self.index.set(next);
        self.reveal(next);
        self.rev.update(|n| *n += 1);
        next as u32 + 1
    }
    pub(in crate::session_view) fn clear(&self) {
        self.apply("");
    }
    pub(super) fn invalidate(&self) {
        if self.query.borrow().is_empty() {
            return;
        }
        let was_searching = self.deadline.get().is_some();
        self.deadline
            .set(Some(Instant::now() + Duration::from_millis(150)));
        self.scan.borrow_mut().take();
        if !self.hits.borrow().is_empty() || !was_searching {
            *self.hits.borrow_mut() = Arc::new(Vec::new());
            self.rev.update(|n| *n += 1);
        }
    }
    fn copy_rows(&self, first: usize, end: usize) -> Vec<Vec<GridRun>> {
        let emulator = self.session.emulator.lock().unwrap();
        if emulator.render_held() {
            let snap = self.surface.snap().get_untracked();
            return (first..end)
                .map(|row| {
                    row.checked_sub(snap.origin)
                        .and_then(|i| snap.rows.get(i))
                        .cloned()
                        .unwrap_or_default()
                })
                .collect();
        }
        (first..end).map(|row| emulator.grid_runs(row)).collect()
    }
    pub(super) fn step(&self) {
        use std::sync::atomic::Ordering;
        let Some(due) = self.deadline.get() else {
            return;
        };
        if Instant::now() < due || self.session.emulator.lock().unwrap().render_held() {
            return;
        }
        let revision = self.session.revision.load(Ordering::Acquire);
        let query = self.query.borrow().clone();
        if query.is_ascii() {
            let next = self
                .session
                .emulator
                .lock()
                .unwrap()
                .search_ascii_step(&query);
            match next {
                Ok(Some(hits)) => self.publish(hits),
                Ok(None) => {}
                Err(error) => {
                    self.publish(Vec::new());
                    self.session.fail(format!("Searching terminal: {error}"));
                }
            }
            return;
        }
        let mut pending = self.scan.borrow_mut();
        let scan = pending.get_or_insert_with(|| Scan {
            revision,
            next: 0,
            count: self.session.emulator.lock().unwrap().line_count(),
            hits: Vec::new(),
        });
        if scan.revision != revision {
            pending.take();
            self.deadline
                .set(Some(Instant::now() + Duration::from_millis(150)));
            return;
        }
        let end = scan.count.min(scan.next + 64);
        let rows = self.copy_rows(scan.next, end);
        scan.hits
            .extend(match_rows(&self.query.borrow(), scan.next, &rows));
        scan.next = end;
        if end == scan.count && self.session.revision.load(Ordering::Acquire) == revision {
            let hits = std::mem::take(&mut scan.hits);
            pending.take();
            drop(pending);
            self.publish(hits);
        }
    }
    fn reveal(&self, index: usize) {
        if let Some(hit) = self.hits.borrow().get(index).copied() {
            let rows = self.surface.snap().get_untracked().frame.rows as usize;
            self.surface
                .reveal(hit.line.saturating_sub((rows as f32 * 0.3) as usize));
        }
    }
}
fn match_rows(query: &str, first: usize, rows: &[Vec<GridRun>]) -> Vec<SearchHit> {
    let needle: Vec<_> = query.chars().flat_map(char::to_lowercase).collect();
    if needle.is_empty() {
        return Vec::new();
    }
    let mut hits = Vec::new();
    let mut chars = Vec::new();
    let mut owners = Vec::new();
    for (row, runs) in rows.iter().enumerate() {
        chars.clear();
        owners.clear();
        for run in runs {
            let ascii = run.run.text.is_ascii();
            for (offset, ch) in run.run.text.chars().enumerate() {
                let col = run.col + if ascii { offset } else { 0 };
                let width = if ascii { 1 } else { run.cells };
                for lower in ch.to_lowercase() {
                    chars.push(lower);
                    owners.push((col, width));
                }
            }
        }
        let mut at = 0;
        while at + needle.len() <= chars.len() {
            if chars[at..at + needle.len()] == needle {
                let (col, _) = owners[at];
                let (last, width) = owners[at + needle.len() - 1];
                hits.push(SearchHit {
                    line: first + row,
                    col,
                    cols: last + width - col,
                });
                at += needle.len();
            } else {
                at += 1;
            }
        }
    }
    hits
}
