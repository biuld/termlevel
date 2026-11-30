use super::*;
use crate::{hosts::link_probe::ProbedPath, session_view::window::Window};
use nsh_base::{TerminalRun, TerminalSize, TerminalStyle};
use std::{
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
use unicode_width::UnicodeWidthChar;

struct TempDir(PathBuf);
impl TempDir {
    fn new() -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("termlevel-link-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn run(text: &str) -> GridRun {
    run_with(text, None)
}

fn run_with(text: &str, hyperlink: Option<&str>) -> GridRun {
    GridRun {
        col: 0,
        cells: text.chars().count(),
        selected: false,
        hyperlink: hyperlink.map(str::to_owned),
        run: TerminalRun::new(text, TerminalStyle::default()),
    }
}

fn at(text: &str, needle: &str) -> u16 {
    text.find(needle).unwrap() as u16
}

fn resolve_at(text: &str, needle: &str, cwd: &Path) -> Option<Resolved> {
    resolve_runs(
        &[run(text)],
        at(text, needle),
        0,
        text.chars().count() as u16 + 8,
        cwd,
        &Rules::default(),
    )
}

fn resolve_with(text: &str, needle: &str, cwd: &Path, rules: &Rules) -> Option<Resolved> {
    resolve_runs(
        &[run(text)],
        at(text, needle),
        0,
        text.chars().count() as u16 + 8,
        cwd,
        rules,
    )
}

fn snapshot(bytes: &[u8]) -> Arc<WindowSnap> {
    let mut emulator = crate::terminal::GhosttyEmulator::new(TerminalSize::new(80, 2), 100);
    emulator.feed(bytes);
    emulator.capture_snap(&mut Window::default())
}

#[test]
fn plain_url_is_resolved_and_trimmed() {
    let text = "see (https://example.com/path). done";
    let found = resolve_at(text, "example", Path::new("/")).unwrap();
    assert_eq!(found.target, Target::Url("https://example.com/path".into()));
    assert_eq!((found.start, found.end), (5, 29));
    assert_eq!(found.at, (at(text, "example"), 0));
    assert!(found.hint.contains("example.com"));
}

#[test]
fn wrapped_url_keeps_balanced_inner_parentheses() {
    let text = "(https://en.wikipedia.org/wiki/Function_(mathematics))";
    let found = resolve_at(text, "Function", Path::new("/")).unwrap();
    assert_eq!(
        found.target,
        Target::Url("https://en.wikipedia.org/wiki/Function_(mathematics)".into())
    );
}

#[test]
fn prose_with_a_colon_is_not_a_url() {
    assert_eq!(resolve_at("Note: value", "value", Path::new("/")), None);
    assert_eq!(resolve_at("hello world", "hello", Path::new("/")), None);
}

#[test]
fn relative_path_uses_the_working_directory_and_suffix() {
    let dir = TempDir::new();
    std::fs::create_dir_all(dir.0.join("src")).unwrap();
    std::fs::write(dir.0.join("src/main.rs"), "fn main() {}\n").unwrap();
    let text = "error at src/main.rs:12:3 here";
    let found = resolve_at(text, "main.rs", &dir.0).unwrap();
    assert_eq!(
        found.target,
        Target::File {
            path: dir.0.join("src/main.rs"),
            line: Some(12),
            column: Some(3),
            is_dir: false,
        }
    );
    assert!(found.hint.ends_with("src/main.rs:12:3"));
}

#[test]
fn absolute_path_is_resolved() {
    let dir = TempDir::new();
    std::fs::write(dir.0.join("main.rs"), "x").unwrap();
    let text = format!("at {}/main.rs here", dir.0.display());
    let found = resolve_at(&text, "main.rs", Path::new("/")).unwrap();
    assert_eq!(
        found.target,
        Target::File {
            path: dir.0.join("main.rs"),
            line: None,
            column: None,
            is_dir: false,
        }
    );
}

#[test]
fn missing_paths_are_not_links() {
    let dir = TempDir::new();
    assert_eq!(resolve_at("src/missing.rs", "missing", &dir.0), None);
    assert_eq!(resolve_at("missing.rs:12", "missing", &dir.0), None);
}

#[test]
fn osc8_wins_and_unsafe_targets_do_not_fall_back_to_labels() {
    let runs = [run_with("https://example.com", Some("javascript:alert(1)"))];
    assert_eq!(
        resolve_runs(&runs, 10, 0, 80, Path::new("/"), &Rules::default()),
        None
    );
}

#[test]
fn osc8_file_url_and_uppercase_scheme_are_supported() {
    let dir = TempDir::new();
    let file = dir.0.join("main.rs");
    std::fs::write(&file, "x").unwrap();
    let uri = Url::from_file_path(&file).unwrap().to_string();
    let runs = [run_with("open", Some(uri.as_str()))];
    assert_eq!(
        resolve_runs(&runs, 0, 0, 80, &dir.0, &Rules::default())
            .unwrap()
            .target,
        Target::File {
            path: file,
            line: None,
            column: None,
            is_dir: false,
        }
    );
    let runs = [run_with("open", Some("HTTPS://EXAMPLE.COM"))];
    assert_eq!(
        resolve_runs(&runs, 0, 0, 80, Path::new("/"), &Rules::default())
            .unwrap()
            .target,
        Target::Url("HTTPS://EXAMPLE.COM".into())
    );
}

#[test]
fn file_uri_keeps_a_line_suffix() {
    let dir = TempDir::new();
    let file = dir.0.join("main.rs");
    std::fs::write(&file, "x").unwrap();
    let uri = format!("{}:12", Url::from_file_path(&file).unwrap());
    let runs = [run_with("open", Some(uri.as_str()))];
    assert_eq!(
        resolve_runs(&runs, 0, 0, 80, &dir.0, &Rules::default())
            .unwrap()
            .target,
        Target::File {
            path: file,
            line: Some(12),
            column: None,
            is_dir: false,
        }
    );
}

#[test]
fn published_rows_join_urls_split_by_style() {
    let snap = snapshot(b"see \x1b[31mhttps://exa\x1b[0mmple.com\x1b[0m now");
    let col = at(&snap.text, "mple");
    let found = resolve(&snap, col, 0, Path::new("/"), &Rules::default()).unwrap();
    assert_eq!(found.target, Target::Url("https://example.com".into()));
}

#[test]
fn published_rows_carry_osc8_and_relative_paths() {
    let snap = snapshot(b"\x1b]8;;https://example.com\x1b\\label\x1b]8;;\x1b\\");
    let col = at(&snap.text, "label");
    assert_eq!(
        resolve(&snap, col, 0, Path::new("/"), &Rules::default())
            .unwrap()
            .target,
        Target::Url("https://example.com".into())
    );

    let dir = TempDir::new();
    std::fs::create_dir_all(dir.0.join("src")).unwrap();
    std::fs::write(dir.0.join("src/main.rs"), "x").unwrap();
    let snap = snapshot(b"at src/main.rs:7:2 now");
    let col = at(&snap.text, "main");
    assert_eq!(
        resolve(&snap, col, 0, &dir.0, &Rules::default())
            .unwrap()
            .target,
        Target::File {
            path: dir.0.join("src/main.rs"),
            line: Some(7),
            column: Some(2),
            is_dir: false,
        }
    );
}

#[test]
fn published_rows_map_columns_after_wide_text() {
    let dir = TempDir::new();
    std::fs::write(dir.0.join("main.rs"), "x").unwrap();
    let snap = snapshot("错误 main.rs:2".as_bytes());
    let byte = snap.text.find("main").unwrap();
    let col: usize = snap.text[..byte]
        .chars()
        .map(|ch| ch.width().unwrap_or(0))
        .sum();
    assert_eq!(
        resolve(&snap, col as u16, 0, &dir.0, &Rules::default())
            .unwrap()
            .target,
        Target::File {
            path: dir.0.join("main.rs"),
            line: Some(2),
            column: None,
            is_dir: false,
        }
    );
}

#[test]
fn toggles_disable_plain_text_but_not_osc8() {
    let rules = Rules::from_json(Some(r#"{"urls":false,"paths":false}"#));
    assert_eq!(
        resolve_with("https://example.com", "example", Path::new("/"), &rules),
        None
    );
    assert_eq!(
        resolve_with("src/main.rs", "main", Path::new("/"), &rules),
        None
    );
    let runs = [run_with("open", Some("https://example.com"))];
    assert_eq!(
        resolve_runs(&runs, 0, 0, 80, Path::new("/"), &rules)
            .unwrap()
            .target,
        Target::Url("https://example.com".into())
    );

    let dir = TempDir::new();
    let file = dir.0.join("main.rs");
    std::fs::write(&file, "x").unwrap();
    let text = format!("at {}:12 here", Url::from_file_path(&file).unwrap());
    let paths = Rules::from_json(Some(r#"{"urls":false,"paths":true}"#));
    assert_eq!(
        resolve_with(&text, "main.rs", &dir.0, &paths)
            .unwrap()
            .target,
        Target::File {
            path: file,
            line: Some(12),
            column: None,
            is_dir: false,
        }
    );
    // URL-like tokens stay off when URL detection is disabled.
    assert_eq!(
        resolve_with("https://example.com", "example", Path::new("/"), &paths),
        None
    );
}

#[test]
fn scheme_allowlist_narrows_urls_and_keeps_the_safe_floor() {
    let rules = Rules::from_json(Some(r#"{"schemes":"https"}"#));
    let https = [run_with("open", Some("https://example.com"))];
    assert_eq!(
        resolve_runs(&https, 0, 0, 80, Path::new("/"), &rules)
            .unwrap()
            .target,
        Target::Url("https://example.com".into())
    );
    let http = [run_with("open", Some("http://example.com"))];
    assert_eq!(resolve_runs(&http, 0, 0, 80, Path::new("/"), &rules), None);
    assert_eq!(
        resolve_with("http://example.com", "example", Path::new("/"), &rules),
        None
    );
    assert_eq!(
        resolve_with("mailto:a@b.c", "a@b", Path::new("/"), &rules),
        None
    );
    let dangerous = [run_with("open", Some("javascript:alert(1)"))];
    assert_eq!(
        resolve_runs(&dangerous, 0, 0, 80, Path::new("/"), &rules),
        None
    );
}

#[test]
fn custom_rules_apply_to_whole_row_matches_and_use_captures() {
    let rules = Rules::from_json(Some(
        r#"{"urls":false,"rules":[{"pattern":"JIRA-(\\d+)","template":"https://jira.example/browse/JIRA-$1"},{"pattern":"my file","template":"https://example.com/file"}]}"#,
    ));
    let found = resolve_with("see JIRA-42 now", "JIRA", Path::new("/"), &rules).unwrap();
    assert_eq!(
        found.target,
        Target::Url("https://jira.example/browse/JIRA-42".into())
    );
    assert_eq!((found.start, found.end), (4, 11));

    let found = resolve_with("see my file now", "file", Path::new("/"), &rules).unwrap();
    assert_eq!(found.target, Target::Url("https://example.com/file".into()));
    // The rule sees the whole row, so its match includes the space.
    assert_eq!((found.start, found.end), (4, 11));
}

#[test]
fn custom_rules_override_built_in_detection() {
    let rules = Rules::from_json(Some(
        r#"{"rules":[{"pattern":"https://old\\.example","template":"https://new.example"}]}"#,
    ));
    let found = resolve_with("see https://old.example", "old", Path::new("/"), &rules).unwrap();
    assert_eq!(found.target, Target::Url("https://new.example".into()));
}

#[test]
fn remote_file_uri_matches_session_hostname_and_rejects_foreign_hosts() {
    let host = LinkHost {
        hostname: Some("dev-box.local"),
    };
    let matching = [run_with(
        "open",
        Some("file://dev-box/srv/app/main.rs:14:2"),
    )];
    let candidate = extract_runs(
        &matching,
        0,
        0,
        80,
        Path::new("/srv/app"),
        &Rules::default(),
        host,
    )
    .expect("matching remote file URI should extract");
    let Candidate::Path(path_cand) = candidate else {
        panic!("expected path candidate");
    };
    assert_eq!(
        path_cand.probes,
        vec![
            ("/srv/app/main.rs".into(), Some(14), Some(2)),
            ("/srv/app/main.rs:14:2".into(), None, None),
        ]
    );
    let probed = ProbedPath {
        matched_index: 0,
        resolved_path: PathBuf::from("/srv/app/main.rs"),
        is_dir: false,
    };
    let resolved = finish_probed(&path_cand, &probed).expect("finalize probed file");
    assert_eq!(
        resolved.target,
        Target::File {
            path: PathBuf::from("/srv/app/main.rs"),
            line: Some(14),
            column: Some(2),
            is_dir: false,
        }
    );
    assert_eq!(resolved.hint, "/srv/app/main.rs:14:2");

    // A directory match with a `:line` suffix is rejected just like local resolution.
    let dir_probed = ProbedPath {
        matched_index: 0,
        resolved_path: PathBuf::from("/srv/app/main.rs"),
        is_dir: true,
    };
    assert_eq!(finish_probed(&path_cand, &dir_probed), None);

    // A foreign host in `file://` is rejected.
    let foreign = [run_with("open", Some("file://other-host/srv/app/main.rs"))];
    assert_eq!(
        extract_runs(
            &foreign,
            0,
            0,
            80,
            Path::new("/srv/app"),
            &Rules::default(),
            host
        ),
        None
    );
}

#[test]
fn chinese_punctuation_splits_urls_and_chinese_file_paths() {
    let dir = TempDir::new();
    std::fs::create_dir_all(dir.0.join("src")).unwrap();
    std::fs::write(dir.0.join("src/中文文档.md"), "hello").unwrap();

    // URL inside Chinese brackets without ASCII whitespace.
    let url_snap = snapshot("参考（https://example.com/文档），详见说明。".as_bytes());
    let url_col = url_snap.rows[0]
        .iter()
        .find(|r| r.run.text.contains("example"))
        .unwrap()
        .col as u16;
    let found_url = resolve(&url_snap, url_col, 0, &dir.0, &Rules::default()).unwrap();
    assert_eq!(
        found_url.target,
        Target::Url("https://example.com/文档".into())
    );

    // Relative Chinese file path after Chinese colon and before Chinese period.
    let path_snap = snapshot("错误：src/中文文档.md:12:3。".as_bytes());
    let path_col = path_snap.rows[0]
        .iter()
        .find(|r| r.run.text.contains("src/"))
        .unwrap()
        .col as u16;
    let found_path = resolve(&path_snap, path_col, 0, &dir.0, &Rules::default()).unwrap();
    assert_eq!(
        found_path.target,
        Target::File {
            path: dir.0.join("src/中文文档.md"),
            line: Some(12),
            column: Some(3),
            is_dir: false,
        }
    );
}

#[test]
fn row_text_respects_ghostty_cell_widths_without_drifting_or_splitting() {
    // Simulate a Ghostty wide grapheme (cells = 2) whose scalar width is 1,
    // followed by a URL; RowText must neither inject a space nor shift columns.
    let runs = [
        GridRun {
            col: 0,
            cells: 2,
            selected: false,
            hyperlink: None,
            run: TerminalRun::new("⚠\u{fe0f}", TerminalStyle::default()),
        },
        GridRun {
            col: 2,
            cells: 1,
            selected: false,
            hyperlink: None,
            run: TerminalRun::new(" ", TerminalStyle::default()),
        },
        GridRun {
            col: 3,
            cells: 19,
            selected: false,
            hyperlink: None,
            run: TerminalRun::new("https://example.com", TerminalStyle::default()),
        },
    ];
    let found = resolve_runs(&runs, 5, 0, 40, Path::new("/"), &Rules::default()).unwrap();
    assert_eq!(found.target, Target::Url("https://example.com".into()));
    assert_eq!((found.start, found.end), (3, 22));
}
