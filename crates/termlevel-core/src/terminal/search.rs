use super::*;
use termlevel_ghostty_vt::SearchTextRow;

const MAX_SOFT_WRAP_EXTENSION: usize = 16;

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
        let mut state = self.state.borrow_mut();
        let total_rows = state.range.len();
        let base_end = total_rows.min(start_row.saturating_add(limit_rows));
        if start_row >= base_end || query.is_empty() {
            return (Vec::new(), base_end, total_rows);
        }
        let mut rows: Vec<(usize, SearchTextRow)> = Vec::with_capacity(base_end - start_row);
        let mut cursor = start_row;
        while cursor < base_end {
            match state.terminal.screen_search_row(state.range.start + cursor) {
                Ok(text_row) => rows.push((cursor, text_row)),
                Err(error) => {
                    state.errors.push(error.to_string());
                    break;
                }
            }
            cursor += 1;
        }
        // Extend through remaining soft-wrapped continuation rows of the last
        // logical line in this batch so multi-row Chinese/Unicode phrases match
        // cleanly across batch boundaries.
        let mut extended = 0;
        while cursor < total_rows
            && extended < MAX_SOFT_WRAP_EXTENSION
            && rows.last().is_some_and(|(_, last)| last.wrapped)
        {
            match state.terminal.screen_search_row(state.range.start + cursor) {
                Ok(text_row) if text_row.continued => {
                    rows.push((cursor, text_row));
                    cursor += 1;
                    extended += 1;
                }
                Ok(_) => break,
                Err(error) => {
                    state.errors.push(error.to_string());
                    break;
                }
            }
        }
        drop(state);
        let hits = match_search_rows(query, &rows);
        (hits, cursor, total_rows)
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

fn flush_logical_line(
    needle: &[char],
    chars: &[char],
    owners: &[(usize, u16, u16)],
    hits: &mut Vec<SearchHit>,
) {
    let mut at = 0;
    while at + needle.len() <= chars.len() {
        if chars[at..at + needle.len()] == *needle {
            let mut cur_line: Option<usize> = None;
            let mut cur_start: u16 = 0;
            let mut cur_end: u16 = 0;
            for &(line, col, width) in &owners[at..at + needle.len()] {
                let end = col.saturating_add(width);
                if cur_line == Some(line) {
                    cur_start = cur_start.min(col);
                    cur_end = cur_end.max(end);
                } else {
                    if let Some(prev) = cur_line {
                        hits.push(SearchHit {
                            line: prev as u64,
                            col: u32::from(cur_start),
                            cols: u32::from(cur_end.saturating_sub(cur_start)),
                        });
                    }
                    cur_line = Some(line);
                    cur_start = col;
                    cur_end = end;
                }
            }
            if let Some(prev) = cur_line {
                hits.push(SearchHit {
                    line: prev as u64,
                    col: u32::from(cur_start),
                    cols: u32::from(cur_end.saturating_sub(cur_start)),
                });
            }
            at += needle.len();
        } else {
            at += 1;
        }
    }
}

pub fn match_search_rows(query: &str, rows: &[(usize, SearchTextRow)]) -> Vec<SearchHit> {
    let needle: Vec<char> = query.chars().flat_map(char::to_lowercase).collect();
    if needle.is_empty() {
        return Vec::new();
    }
    let mut hits = Vec::new();
    let mut chars: Vec<char> = Vec::new();
    let mut owners: Vec<(usize, u16, u16)> = Vec::new();
    let mut prev_wrapped = false;

    for (line, row) in rows {
        if !chars.is_empty() && !(prev_wrapped && row.continued) {
            flush_logical_line(&needle, &chars, &owners, &mut hits);
            chars.clear();
            owners.clear();
        }
        for (idx, &(byte_start, col, width)) in row.spans.iter().enumerate() {
            let byte_end = row
                .spans
                .get(idx + 1)
                .map_or(row.text.len(), |&(next_byte, _, _)| next_byte);
            if byte_start >= byte_end || byte_end > row.text.len() {
                continue;
            }
            for ch in row.text[byte_start..byte_end].chars() {
                for lower in ch.to_lowercase() {
                    chars.push(lower);
                    owners.push((*line, col, width));
                }
            }
        }
        prev_wrapped = row.wrapped;
    }
    if !chars.is_empty() {
        flush_logical_line(&needle, &chars, &owners, &mut hits);
    }
    hits
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bridge::ClipboardRouter;

    #[test]
    fn unicode_search_matches_chinese_across_soft_wraps_and_wide_columns() {
        let mut emu = GhosttyEmulator::try_new(
            TerminalSize::new(10, 4),
            100,
            Arc::new(ClipboardRouter::default()),
        )
        .expect("create emulator");
        // Width 10 holds 5 Chinese chars per row:
        // Row 0: "一二三四五" (cols 0..10, wrapped = true)
        // Row 1: "六七八"     (cols 0..6, continued = true)
        emu.feed("一二三四五六七八\r\n测试ABC中文".as_bytes());

        // Cross-line Chinese match spanning row 0 ("四五") and row 1 ("六七").
        let (hits, next_row, total_rows) = emu.search_unicode_batch("四五六七", 0, 1);
        assert_eq!(next_row, 2, "batch extends across wrapped continuation row");
        assert!(total_rows >= 3);
        assert_eq!(
            hits,
            vec![
                SearchHit {
                    line: 0,
                    col: 6,
                    cols: 4,
                },
                SearchHit {
                    line: 1,
                    col: 0,
                    cols: 4,
                },
            ]
        );

        // Mixed case-insensitive ASCII + Chinese on a single row.
        let (mixed, _, _) = emu.search_unicode_batch("试abc中", 0, 10);
        assert_eq!(
            mixed,
            vec![SearchHit {
                line: 2,
                col: 2,
                cols: 7,
            }]
        );
    }
}
