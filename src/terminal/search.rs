use super::*;

impl GhosttyEmulator {
    pub(crate) fn clear_search(&self) {
        self.state.borrow_mut().terminal.clear_search();
    }

    pub(crate) fn search_ascii_step(&self, query: &str) -> Result<Option<Vec<SearchHit>>, String> {
        let mut s = self.state.borrow_mut();
        let Some(matches) = s.terminal.search_step(query).map_err(|e| e.to_string())? else {
            return Ok(None);
        };
        let range = s.range.clone();
        let cols = s.size.cols as usize;
        let mut hits = Vec::new();
        for hit in matches {
            for row in hit.start_row..=hit.end_row {
                if !range.contains(&row) {
                    continue;
                }
                let col = if row == hit.start_row {
                    hit.start_column as usize
                } else {
                    0
                };
                let end = if row == hit.end_row {
                    hit.end_column as usize
                } else {
                    cols
                };
                hits.push(SearchHit {
                    line: row - range.start,
                    col,
                    cols: end.saturating_sub(col),
                });
            }
        }
        hits.sort_by_key(|hit| (hit.line, hit.col));
        Ok(Some(hits))
    }

    #[cfg(test)]
    pub(crate) fn search(&self, query: &str) -> Vec<SearchHit> {
        if query.is_empty() {
            return Vec::new();
        }
        if query.is_ascii() && self.sync_deadline().is_none() {
            let mut state = self.state.borrow_mut();
            let range = state.range.clone();
            let cols = state.size.cols as usize;
            match state.terminal.find_all(query) {
                Ok(matches) => {
                    let mut hits = Vec::new();
                    for hit in matches {
                        for line in hit.start_row..=hit.end_row {
                            if !range.contains(&line) {
                                continue;
                            }
                            let col = if line == hit.start_row {
                                hit.start_column as usize
                            } else {
                                0
                            };
                            let end = if line == hit.end_row {
                                hit.end_column as usize
                            } else {
                                cols
                            };
                            hits.push(SearchHit {
                                line: line - range.start,
                                col,
                                cols: end.saturating_sub(col),
                            });
                        }
                    }
                    hits.sort_by_key(|hit| (hit.line, hit.col));
                    return hits;
                }
                Err(error) => state.errors.push(error.to_string()),
            }
        }
        // Preserve Unicode case folding for non-ASCII queries; native search
        // currently folds ASCII only. All matching and grid reads stay in Rust.
        let needle: Vec<_> = query.chars().flat_map(char::to_lowercase).collect();
        let mut hits = Vec::new();
        for line in 0..self.line_count() {
            let mut chars = Vec::new();
            let mut owners = Vec::new();
            for run in self.grid_runs(line) {
                for (offset, ch) in run.run.text.chars().enumerate() {
                    let col = run.col + if run.run.text.is_ascii() { offset } else { 0 };
                    let width = if run.run.text.is_ascii() {
                        1
                    } else {
                        run.cells
                    };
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
                    let (end, width) = owners[at + needle.len() - 1];
                    hits.push(SearchHit {
                        line,
                        col,
                        cols: end + width - col,
                    });
                    at += needle.len();
                } else {
                    at += 1;
                }
            }
        }
        hits
    }
    pub(crate) fn grid_runs(&self, index: usize) -> Vec<GridRun> {
        let mut state = self.state.borrow_mut();
        let native = state.range.start + index;
        if native >= state.range.end {
            return Vec::new();
        }
        let drawn_rows = match state.frame() {
            Ok(frame) => frame.rows as usize,
            Err(_) => return Vec::new(),
        };
        let active = state.range.end.saturating_sub(drawn_rows);
        if native >= active {
            let frame = match state.frame() {
                Ok(frame) => frame,
                Err(error) => {
                    state.errors.push(error);
                    return Vec::new();
                }
            };
            // The live screen is already in the frame. Cloning every cell
            // before merging runs doubled the allocation on each redraw.
            let Some(cells) = frame.lines.get(native - active).map(|row| &row.cells) else {
                return Vec::new();
            };
            return state.grid_runs_from(cells);
        }
        let cells = match state.cells(index) {
            Ok(cells) => cells,
            Err(error) => {
                state.errors.push(error);
                return Vec::new();
            }
        };
        state.grid_runs_from(&cells)
    }
}
