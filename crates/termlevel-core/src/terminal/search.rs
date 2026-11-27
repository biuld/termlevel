use super::*;

fn hits_from_matches(
    matches: Vec<termlevel_ghostty_vt::Match>,
    range: &Range<usize>,
    cols: usize,
) -> Vec<SearchHit> {
    let mut hits = Vec::with_capacity(matches.len());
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
                line: (row - range.start) as u64,
                col: col as u32,
                cols: end.saturating_sub(col) as u32,
            });
        }
    }
    hits.sort_by_key(|hit| (hit.line, hit.col));
    hits
}

impl GhosttyEmulator {
    pub fn clear_search(&self) {
        self.state.borrow_mut().terminal.clear_search();
    }

    pub fn search_ascii_step(&self, query: &str) -> Result<Option<Vec<SearchHit>>, String> {
        let mut s = self.state.borrow_mut();
        let Some(matches) = s.terminal.search_step(query).map_err(|e| e.to_string())? else {
            return Ok(None);
        };
        let range = s.range.clone();
        let cols = s.size.cols as usize;
        Ok(Some(hits_from_matches(matches, &range, cols)))
    }

    pub fn search_unicode_batch(
        &self,
        query: &str,
        start_row: usize,
        limit_rows: usize,
    ) -> (Vec<SearchHit>, usize, usize) {
        let total_rows = self.line_count();
        let end = total_rows.min(start_row.saturating_add(limit_rows));
        if start_row >= end || query.is_empty() {
            return (Vec::new(), end, total_rows);
        }
        let rows: Vec<Vec<GridRun>> = (start_row..end).map(|row| self.grid_runs(row)).collect();
        let hits = match_rows(query, start_row, &rows);
        (hits, end, total_rows)
    }

    pub fn grid_runs(&self, index: usize) -> Vec<GridRun> {
        let mut state = self.state.borrow_mut();
        let native = state.range.start + index;
        if native >= state.range.end {
            return Vec::new();
        }
        let (_, frame) = match state.frame() {
            Ok(frame) => frame,
            Err(error) => {
                state.errors.push(error);
                return Vec::new();
            }
        };
        let active = state.range.end.saturating_sub(frame.rows as usize);
        if native >= active {
            let Some(cells) = frame.lines.get(native - active).map(|row| &row.cells) else {
                return Vec::new();
            };
            return state.grid_runs_from(cells);
        }
        if let Err(error) = state.ensure_colors() {
            state.errors.push(error);
            return Vec::new();
        }
        let cells = match state.terminal.screen_row(native) {
            Ok(cells) => cells,
            Err(error) => {
                state.errors.push(error.to_string());
                return Vec::new();
            }
        };
        state.grid_runs_from(&cells)
    }
}

pub fn match_rows(query: &str, first: usize, rows: &[Vec<GridRun>]) -> Vec<SearchHit> {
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
            let ascii = run.text.is_ascii();
            for (offset, ch) in run.text.chars().enumerate() {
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
                    line: (first + row) as u64,
                    col: col as u32,
                    cols: (last + width - col) as u32,
                });
                at += needle.len();
            } else {
                at += 1;
            }
        }
    }
    hits
}
