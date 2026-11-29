use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use super::types::{SearchOptions, SearchRange, SearchResults};
use super::walk;

static TEMP: AtomicU64 = AtomicU64::new(0);

struct TempDir(PathBuf);
impl TempDir {
    fn new() -> Self {
        let n = TEMP.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("termlevel-search-{nanos}-{n}"));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
    fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn options() -> SearchOptions {
    SearchOptions::default()
}

fn run(dir: &TempDir, query: &str, options: SearchOptions) -> Result<SearchResults, String> {
    walk::search(dir.path().to_str().unwrap(), query, options)
}

fn paths(result: &SearchResults) -> Vec<&str> {
    result.matches.iter().map(|hit| hit.path.as_str()).collect()
}

#[test]
fn finds_literal_lines_with_utf16_columns() {
    let dir = TempDir::new();
    fs::create_dir_all(dir.path().join("src")).unwrap();
    fs::write(
        dir.path().join("src/main.ts"),
        "    let 名字 = \"字hello\";\n    // 😀 hello\n",
    )
    .unwrap();

    let result = run(&dir, "hello", options()).unwrap();
    assert_eq!(result.files, 1);
    assert_eq!(result.matches.len(), 2);
    assert_eq!(result.matches[0].path, "src/main.ts");
    assert_eq!(result.matches[0].line, 1);
    assert_eq!(result.matches[0].column, 16);
    assert_eq!(result.matches[1].line, 2);
    assert_eq!(result.matches[1].column, 11);
    assert_eq!(
        result.matches[0].ranges,
        vec![SearchRange { start: 15, end: 20 }]
    );
}

#[test]
fn applies_case_and_regex_options() {
    let dir = TempDir::new();
    fs::write(dir.path().join("case.txt"), "Hello hello HELLO\n").unwrap();

    let insensitive = run(&dir, "hello", options()).unwrap();
    assert_eq!(insensitive.matches[0].ranges.len(), 3);

    let sensitive = run(
        &dir,
        "hello",
        SearchOptions {
            case_sensitive: true,
            ..options()
        },
    )
    .unwrap();
    assert_eq!(sensitive.matches[0].ranges.len(), 1);

    let regex = run(
        &dir,
        "h.llo",
        SearchOptions {
            regex: true,
            ..options()
        },
    )
    .unwrap();
    assert_eq!(regex.matches[0].ranges.len(), 3);
}

#[test]
fn reports_every_match_on_a_line() {
    let dir = TempDir::new();
    fs::write(dir.path().join("a.txt"), "foo foo\n").unwrap();

    let result = run(&dir, "foo", options()).unwrap();
    assert_eq!(result.matches[0].column, 1);
    assert_eq!(
        result.matches[0].ranges,
        vec![
            SearchRange { start: 0, end: 3 },
            SearchRange { start: 4, end: 7 }
        ]
    );
}

#[test]
fn skips_binary_oversized_and_hidden_files() {
    let dir = TempDir::new();
    fs::write(dir.path().join("normal.txt"), "needle\n").unwrap();
    fs::write(dir.path().join(".hidden.txt"), "needle\n").unwrap();
    fs::write(dir.path().join("binary.bin"), b"needle\0needle\n").unwrap();
    fs::write(dir.path().join("large.txt"), "needle\n".repeat(310_000)).unwrap();

    let result = run(&dir, "needle", options()).unwrap();
    assert_eq!(paths(&result), ["normal.txt"]);
}

#[test]
fn hidden_and_ignored_files_are_opt_in() {
    let dir = TempDir::new();
    fs::create_dir_all(dir.path().join(".git")).unwrap();
    fs::create_dir_all(dir.path().join("ignored")).unwrap();
    fs::write(dir.path().join(".gitignore"), "ignored/\n").unwrap();
    fs::write(dir.path().join("ignored/secret.txt"), "needle\n").unwrap();
    fs::write(dir.path().join(".hidden.txt"), "needle\n").unwrap();
    fs::write(dir.path().join("visible.txt"), "needle\n").unwrap();

    let default = run(&dir, "needle", options()).unwrap();
    assert_eq!(paths(&default), ["visible.txt"]);

    let hidden = run(
        &dir,
        "needle",
        SearchOptions {
            include_hidden: true,
            ..options()
        },
    )
    .unwrap();
    assert_eq!(paths(&hidden), [".hidden.txt", "visible.txt"]);

    let ignored = run(
        &dir,
        "needle",
        SearchOptions {
            include_ignored: true,
            ..options()
        },
    )
    .unwrap();
    assert_eq!(paths(&ignored), ["ignored/secret.txt", "visible.txt"]);

    let all = run(
        &dir,
        "needle",
        SearchOptions {
            include_hidden: true,
            include_ignored: true,
            ..options()
        },
    )
    .unwrap();
    assert_eq!(
        paths(&all),
        [".hidden.txt", "ignored/secret.txt", "visible.txt"]
    );
}

#[test]
fn caps_matches_and_marks_the_result_truncated() {
    let dir = TempDir::new();
    fs::write(dir.path().join("many.txt"), "needle\n".repeat(250)).unwrap();

    let result = run(&dir, "needle", options()).unwrap();
    assert_eq!(result.matches.len(), 200);
    assert_eq!(result.files, 1);
    assert!(result.truncated);
    assert!(!result.timed_out);
}

#[test]
fn rejects_an_invalid_pattern() {
    let dir = TempDir::new();
    let error = run(
        &dir,
        "(",
        SearchOptions {
            regex: true,
            ..options()
        },
    )
    .unwrap_err();
    assert!(error.contains("Invalid search pattern"), "{error}");
}

#[test]
fn an_empty_query_returns_nothing() {
    let dir = TempDir::new();
    fs::write(dir.path().join("a.txt"), "needle\n").unwrap();
    let result = run(&dir, "   ", options()).unwrap();
    assert!(result.matches.is_empty());
    assert_eq!(result.files, 0);
}

#[test]
fn windows_a_long_line_around_its_match() {
    let dir = TempDir::new();
    let line = format!("{}needle{}\n", "a".repeat(400), "b".repeat(400));
    fs::write(dir.path().join("long.txt"), line).unwrap();

    let result = run(&dir, "needle", options()).unwrap();
    let hit = &result.matches[0];
    assert_eq!(hit.column, 401);
    assert!(hit.text.starts_with('…'));
    assert!(hit.text.ends_with('…'));
    assert!(hit.text.contains("needle"));
    assert_eq!(hit.ranges, vec![SearchRange { start: 61, end: 67 }]);
}

#[test]
fn concurrent_searches_do_not_cancel_each_other() {
    let dir_a = TempDir::new();
    let dir_b = TempDir::new();
    for i in 0..40 {
        fs::write(dir_a.path().join(format!("a-{i}.txt")), "alpha match\n").unwrap();
        fs::write(dir_b.path().join(format!("b-{i}.txt")), "beta match\n").unwrap();
    }
    let root_a = dir_a.path().to_string_lossy().into_owned();
    let root_b = dir_b.path().to_string_lossy().into_owned();
    let (res_a, res_b) = crate::runtime::runtime().block_on(async {
        tokio::join!(
            super::Search::query(root_a, "alpha".into(), options()),
            super::Search::query(root_b, "beta".into(), options()),
        )
    });
    assert_eq!(res_a.unwrap().files, 40);
    assert_eq!(res_b.unwrap().files, 40);
}

#[test]
fn per_request_cancel_flag_stops_search() {
    let dir = TempDir::new();
    fs::write(dir.path().join("a.txt"), "needle\n").unwrap();
    let cancel = Arc::new(AtomicBool::new(true));
    let res = walk::search_with_cancel(dir.path().to_str().unwrap(), "needle", options(), cancel)
        .unwrap();
    assert!(res.matches.is_empty());
    assert_eq!(res.files, 0);
}

#[test]
fn include_and_exclude_globs_filter_content_search() {
    let dir = TempDir::new();
    fs::create_dir_all(dir.path().join("src")).unwrap();
    fs::create_dir_all(dir.path().join("dist")).unwrap();
    fs::write(dir.path().join("src/app.rs"), "target_token\n").unwrap();
    fs::write(dir.path().join("src/app.ts"), "target_token\n").unwrap();
    fs::write(dir.path().join("dist/app.rs"), "target_token\n").unwrap();

    let only_rs = run(
        &dir,
        "target_token",
        SearchOptions {
            include_globs: vec!["*.rs".into()],
            exclude_globs: vec!["dist/**".into()],
            ..options()
        },
    )
    .unwrap();
    assert_eq!(paths(&only_rs), ["src/app.rs"]);

    let invalid = run(
        &dir,
        "target_token",
        SearchOptions {
            include_globs: vec!["!nope".into()],
            ..options()
        },
    );
    assert!(invalid.is_err());
}

#[test]
fn query_stream_delivers_batches_and_done_summary() {
    let dir = TempDir::new();
    fs::write(dir.path().join("a.txt"), "stream_hit\n").unwrap();
    fs::write(dir.path().join("b.txt"), "stream_hit\nstream_hit\n").unwrap();

    let (batches, summary) = crate::runtime::runtime().block_on(async {
        let mut rx = super::Search::query_stream(
            dir.path().to_string_lossy().into_owned(),
            "stream_hit".into(),
            options(),
        );
        let mut matches = Vec::new();
        let mut done = None;
        while let Some(item) = rx.recv().await {
            let chunk = item.unwrap();
            if chunk.done {
                done = Some(chunk);
            } else {
                matches.extend(chunk.matches);
            }
        }
        (matches, done.expect("final summary chunk"))
    });
    assert_eq!(batches.len(), 3);
    assert_eq!(summary.files, 2);
    assert!(!summary.truncated);
    assert!(!summary.timed_out);
}

#[test]
fn fuzzy_path_search_ranks_basename_and_respects_gitignore_and_utf16() {
    let dir = TempDir::new();
    fs::create_dir_all(dir.path().join("src/ui")).unwrap();
    fs::create_dir_all(dir.path().join("ignored")).unwrap();
    fs::create_dir_all(dir.path().join(".git")).unwrap();
    fs::write(dir.path().join(".gitignore"), "ignored/\n").unwrap();
    fs::write(dir.path().join("ignored/SearchPanel.tsx"), "").unwrap();
    fs::write(dir.path().join("src/ui/SearchPanel.tsx"), "").unwrap();
    fs::write(dir.path().join("src/search_panel_helper.ts"), "").unwrap();
    fs::write(dir.path().join("src/名字_panel.ts"), "").unwrap();

    let root = dir.path().to_string_lossy().into_owned();
    let res = crate::runtime::runtime()
        .block_on(super::Search::query_paths(
            root.clone(),
            "sp".into(),
            super::PathSearchOptions::default(),
        ))
        .unwrap();
    let hit_paths: Vec<&str> = res.matches.iter().map(|m| m.path.as_str()).collect();
    assert!(!hit_paths.contains(&"ignored/SearchPanel.tsx"));
    assert_eq!(hit_paths[0], "src/ui/SearchPanel.tsx");
    assert!(hit_paths.contains(&"src/search_panel_helper.ts"));

    let unicode = crate::runtime::runtime()
        .block_on(super::Search::query_paths(
            root,
            "panel".into(),
            super::PathSearchOptions::default(),
        ))
        .unwrap();
    let cjk = unicode
        .matches
        .iter()
        .find(|m| m.path == "src/名字_panel.ts")
        .expect("unicode path matched");
    // "src/" (4) + "名字" (2 UTF-16 units) + "_" (1) = 7
    assert_eq!(cjk.ranges, vec![SearchRange { start: 7, end: 12 }]);
}

#[test]
fn path_search_rejects_cross_directory_letter_scattering_and_ranks_dirs() {
    let dir = TempDir::new();
    fs::create_dir_all(
        dir.path()
            .join("general_core_new/claim/ai-skills/claim-email-sql/agents"),
    )
    .unwrap();
    fs::create_dir_all(
        dir.path()
            .join("general_core_new/claim-app/ai-skills/claim-code-review/references"),
    )
    .unwrap();
    fs::create_dir_all(
        dir.path()
            .join("general_core_new/claim/ai-skills/claim-scope"),
    )
    .unwrap();
    fs::write(
        dir.path()
            .join("general_core_new/claim/ai-skills/claim-email-sql/agents/openai.yaml"),
        "",
    )
    .unwrap();
    fs::write(
        dir.path().join(
            "general_core_new/claim-app/ai-skills/claim-code-review/references/review-scope.md",
        ),
        "",
    )
    .unwrap();
    fs::write(
        dir.path()
            .join("general_core_new/claim/ai-skills/claim-scope/README.md"),
        "",
    )
    .unwrap();
    fs::write(dir.path().join("docs/claim-scope.md"), "").unwrap_or_else(|_| {
        fs::create_dir_all(dir.path().join("docs")).unwrap();
        fs::write(dir.path().join("docs/claim-scope.md"), "").unwrap();
    });

    let root = dir.path().to_string_lossy().into_owned();
    let res = crate::runtime::runtime()
        .block_on(super::Search::query_paths(
            root.clone(),
            "claim-scope".into(),
            super::PathSearchOptions {
                include_dirs: true,
                ..Default::default()
            },
        ))
        .unwrap();

    let hit_paths: Vec<&str> = res.matches.iter().map(|m| m.path.as_str()).collect();
    assert!(
        !hit_paths.iter().any(|p| p.ends_with("openai.yaml")),
        "openai.yaml must not match scattered letters from claim-scope: {hit_paths:?}"
    );
    assert_eq!(hit_paths[0], "general_core_new/claim/ai-skills/claim-scope");
    assert!(res.matches[0].is_dir);
    assert_eq!(hit_paths[1], "docs/claim-scope.md");
    assert!(!res.matches[1].is_dir);
    assert!(
        hit_paths
            .iter()
            .any(|p| p.ends_with("claim-scope/README.md"))
    );
    assert!(hit_paths.iter().any(|p| p.ends_with("review-scope.md")));

    // Without include_dirs, directories are filtered out while reusing cache.
    let files_only = crate::runtime::runtime()
        .block_on(super::Search::query_paths(
            root.clone(),
            "claim-scope".into(),
            super::PathSearchOptions::default(),
        ))
        .unwrap();
    assert!(files_only.matches.iter().all(|m| !m.is_dir));
    assert_eq!(files_only.matches[0].path, "docs/claim-scope.md");

    // Multi-token path search finds segment + basename cleanly.
    let multi = crate::runtime::runtime()
        .block_on(super::Search::query_paths(
            root,
            "claim openai".into(),
            super::PathSearchOptions::default(),
        ))
        .unwrap();
    assert_eq!(
        multi.matches.first().map(|m| m.path.as_str()),
        Some("general_core_new/claim/ai-skills/claim-email-sql/agents/openai.yaml")
    );
}

#[test]
fn content_search_respects_custom_match_and_file_caps() {
    let dir = TempDir::new();
    for i in 0..10 {
        fs::write(
            dir.path().join(format!("f{i}.txt")),
            "alpha\nalpha\nalpha\n",
        )
        .unwrap();
    }
    let res = run(
        &dir,
        "alpha",
        SearchOptions {
            max_matches: 5,
            max_files: 10,
            ..options()
        },
    )
    .unwrap();
    assert_eq!(res.matches.len(), 5);
    assert!(res.truncated);
}
