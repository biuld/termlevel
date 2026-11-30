use super::*;

struct Scan {
    version: (u64, u64),
    next: usize,
    hits: Vec<SearchHit>,
}

#[derive(Clone)]
pub(in crate::session_view) struct Search {
    query: Rc<RefCell<String>>,
    pub(super) hits: Rc<RefCell<Arc<Vec<SearchHit>>>>,
    pub(super) index: Rc<Cell<usize>>,
    pub(super) rev: Signal<u64>,
    session: Arc<SessionHandle>,
    surface: SurfaceController,
    deadline: Rc<Cell<Option<Instant>>>,
    scan: Rc<RefCell<Option<Scan>>>,
    reveal_pending: Rc<Cell<bool>>,
}

impl Search {
    pub(super) fn new(session: Arc<SessionHandle>, surface: SurfaceController) -> Self {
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

    pub(super) fn deadline(&self) -> Option<Instant> {
        self.deadline.get()
    }

    pub(in crate::session_view) fn watch(&self) {
        self.rev.get();
    }

    pub(in crate::session_view) fn apply(&self, query: &str) -> u32 {
        if query.is_empty() || !query.is_ascii() {
            self.session.clear_search();
        }
        if !query.is_empty() {
            self.session.clear_output_focus();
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
        self.surface.wake();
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
        self.surface.wake();
    }

    pub(super) fn step(&self) {
        use std::sync::atomic::Ordering;
        let Some(due) = self.deadline.get() else {
            return;
        };
        if Instant::now() < due || self.session.render_held() {
            return;
        }
        let version = (
            self.session.revision.load(Ordering::Acquire),
            self.surface.snap().get_untracked().frame_id,
        );
        let query = self.query.borrow().clone();
        if query.is_ascii() {
            match self.session.search_ascii_step(&query) {
                Ok(Some(hits)) => self.publish(hits),
                Ok(None) => {}
                Err(_) => {
                    self.publish(Vec::new());
                }
            }
            return;
        }
        let mut pending = self.scan.borrow_mut();
        let scan = pending.get_or_insert_with(|| Scan {
            version,
            next: 0,
            hits: Vec::new(),
        });
        if scan.version != version {
            pending.take();
            self.deadline
                .set(Some(Instant::now() + Duration::from_millis(150)));
            return;
        }
        match self.session.search_unicode_batch(&query, scan.next, 64) {
            Ok((batch_hits, next_row, total_rows)) => {
                scan.hits.extend(batch_hits);
                scan.next = next_row;
                let latest = (
                    self.session.revision.load(Ordering::Acquire),
                    self.surface.snap().get_untracked().frame_id,
                );
                if next_row >= total_rows && latest == version {
                    let hits = std::mem::take(&mut scan.hits);
                    pending.take();
                    drop(pending);
                    self.publish(hits);
                }
            }
            Err(_) => {
                pending.take();
                drop(pending);
                self.publish(Vec::new());
            }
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
