use super::*;
use nsh_base::{TerminalEmulator, TerminalSize};

fn collect(terminal: &GhosttyEmulator, query: &str) -> Vec<OutputLine> {
    let regex = Regex::new(query).unwrap();
    terminal.start_output_scan();
    let mut matches = Vec::new();
    for key in 1.. {
        match terminal.scan_output_line(&regex, key) {
            OutputScan::Line { hit, .. } => matches.extend(hit),
            OutputScan::Done => break,
            OutputScan::Unavailable => panic!("main screen was unavailable"),
        }
    }
    terminal.stop_output_scan();
    matches
}

#[test]
fn workspace_output_follows_exact_duplicate_across_writes_and_reflow() {
    let mut term = GhosttyEmulator::new(TerminalSize::new(50, 4), 100);
    term.feed(b"older 01234567890123456789012345 repeated-timeout\r\nnewer repeated-timeout\r\n");
    let results = collect(&term, "repeated-timeout");
    assert_eq!(results.len(), 2);
    assert!(results[0].text.starts_with("newer"));
    assert!(results[1].text.starts_with("older"));
    let older = results[1].key;
    for _ in 0..25 {
        term.feed(b"concurrent output\r\n");
    }
    term.resize(TerminalSize::new(12, 5));
    term.queue_output_reveal(older, 10).unwrap();
    let (reveal, hits) = term.output_focus(10);
    assert!(reveal);
    assert!(hits.len() >= 2, "{hits:?}");
    assert_eq!(hits.iter().map(|hit| hit.cols).sum::<usize>(), 16);
    assert!(hits.first().unwrap().line < 4, "{hits:?}");
    assert_eq!(term.output_focus(10), (false, hits));
    assert_eq!(term.output_focus(11), (false, Vec::new()));
}

#[test]
fn workspace_output_rejects_logical_eviction_and_replaced_active_content() {
    let mut term = GhosttyEmulator::new(TerminalSize::new(25, 3), 3);
    term.feed(b"timeout\r\n");
    let key = collect(&term, "timeout")[0].key;
    term.feed(b"\x1b[1;1Hchanged\x1b[2;1H");
    assert!(term.queue_output_reveal(key, 0).is_err());
    term.feed(b"timeout\r\n");
    let key = collect(&term, "timeout")[0].key;
    for _ in 0..8 {
        term.feed(b"filler\r\n");
    }
    assert!(term.queue_output_reveal(key, 0).is_err());
}

#[test]
fn workspace_output_keeps_utf16_and_grid_coordinates_separate() {
    let mut term = GhosttyEmulator::new(TerminalSize::new(32, 3), 10);
    term.feed("😀 中文 漢 e\u{301} \r\n".as_bytes());
    let logical = collect(&term, "中文");
    term.queue_output_reveal(logical[0].key, 0).unwrap();
    assert_eq!(
        term.output_focus(0).1,
        [SearchHit {
            line: 0,
            col: 3,
            cols: 4
        }]
    );
    term.feed(b"\x1b[?1049hnot in main screen");
    term.start_output_scan();
    assert!(matches!(
        term.scan_output_line(&Regex::new("not").unwrap(), 50),
        OutputScan::Unavailable
    ));
}
