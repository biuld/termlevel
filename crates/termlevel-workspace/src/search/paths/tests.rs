use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use super::super::{PathSearchOptions, Search, SearchOptions};
use super::invalidate_cache;

static TEMP: AtomicU64 = AtomicU64::new(0);

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let n = TEMP.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("termlevel-paths-{nanos}-{n}"));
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

#[test]
fn gitignore_applies_outside_git_repository() {
    let dir = TempDir::new();
    // Intentionally no `.git` directory.
    fs::create_dir_all(dir.path().join("ignored")).unwrap();
    fs::create_dir_all(dir.path().join("visible")).unwrap();
    fs::write(dir.path().join(".gitignore"), "ignored/\n").unwrap();
    fs::write(dir.path().join("ignored/secret.ts"), "needle\n").unwrap();
    fs::write(dir.path().join("visible/secret.ts"), "needle\n").unwrap();

    let root = dir.path().to_string_lossy().into_owned();
    let default_paths = crate::runtime::runtime()
        .block_on(Search::query_paths(
            root.clone(),
            "secret".into(),
            PathSearchOptions::default(),
        ))
        .unwrap();
    let paths: Vec<&str> = default_paths
        .matches
        .iter()
        .map(|m| m.path.as_str())
        .collect();
    assert_eq!(paths, vec!["visible/secret.ts"]);

    let ignored_paths = crate::runtime::runtime()
        .block_on(Search::query_paths(
            root.clone(),
            "secret".into(),
            PathSearchOptions {
                include_ignored: true,
                ..Default::default()
            },
        ))
        .unwrap();
    assert_eq!(ignored_paths.matches.len(), 2);

    let default_text = crate::runtime::runtime()
        .block_on(Search::query(
            root,
            "needle".into(),
            SearchOptions::default(),
        ))
        .unwrap();
    let text_paths: Vec<&str> = default_text
        .matches
        .iter()
        .map(|m| m.path.as_str())
        .collect();
    assert_eq!(text_paths, vec!["visible/secret.ts"]);
}

#[test]
fn locality_prefer_prefixes_breaks_same_tier_ties_without_overriding_higher_tier() {
    let dir = TempDir::new();
    fs::create_dir_all(dir.path().join("alpha")).unwrap();
    fs::create_dir_all(dir.path().join("beta")).unwrap();
    fs::write(dir.path().join("alpha/README.md"), "").unwrap();
    fs::write(dir.path().join("beta/README.md"), "").unwrap();
    fs::write(dir.path().join("beta/readme-notes.md"), "").unwrap();

    let root = dir.path().to_string_lossy().into_owned();
    let tied = crate::runtime::runtime()
        .block_on(Search::query_paths(
            root.clone(),
            "README.md".into(),
            PathSearchOptions {
                prefer_prefixes: vec!["beta".into()],
                ..Default::default()
            },
        ))
        .unwrap();
    let tied_paths: Vec<&str> = tied.matches.iter().map(|m| m.path.as_str()).collect();
    assert_eq!(&tied_paths[..2], &["beta/README.md", "alpha/README.md"]);

    // Higher tier (stem-exact README.md in alpha) still beats lower tier (prefix readme-notes.md in beta).
    let tiered = crate::runtime::runtime()
        .block_on(Search::query_paths(
            root,
            "readme".into(),
            PathSearchOptions {
                prefer_prefixes: vec!["beta".into()],
                ..Default::default()
            },
        ))
        .unwrap();
    let tiered_paths: Vec<&str> = tiered.matches.iter().map(|m| m.path.as_str()).collect();
    assert_eq!(
        tiered_paths,
        vec!["beta/README.md", "alpha/README.md", "beta/readme-notes.md"]
    );
}

#[test]
fn two_phase_walk_produces_no_duplicate_paths_across_shallow_and_deep_levels() {
    let dir = TempDir::new();
    fs::create_dir_all(dir.path().join("a/b/c/d/e")).unwrap();
    fs::write(dir.path().join("target.md"), "").unwrap();
    fs::write(dir.path().join("a/target.md"), "").unwrap();
    fs::write(dir.path().join("a/b/target.md"), "").unwrap();
    fs::write(dir.path().join("a/b/c/target.md"), "").unwrap();
    fs::write(dir.path().join("a/b/c/d/e/target.md"), "").unwrap();

    let root = dir.path().to_string_lossy().into_owned();
    let res = crate::runtime::runtime()
        .block_on(Search::query_paths(
            root,
            "target.md".into(),
            PathSearchOptions {
                include_dirs: true,
                ..Default::default()
            },
        ))
        .unwrap();
    let mut hit_paths: Vec<&str> = res.matches.iter().map(|m| m.path.as_str()).collect();
    hit_paths.sort_unstable();
    assert_eq!(
        hit_paths,
        vec![
            "a/b/c/d/e/target.md",
            "a/b/c/target.md",
            "a/b/target.md",
            "a/target.md",
            "target.md",
        ]
    );
}

#[test]
fn invalidate_cache_clears_ancestor_and_descendant_roots() {
    let dir = TempDir::new();
    let subrepo = dir.path().join("subrepo");
    fs::create_dir_all(&subrepo).unwrap();
    fs::write(subrepo.join("initial.rs"), "").unwrap();

    let root = dir.path().to_string_lossy().into_owned();
    let first = crate::runtime::runtime()
        .block_on(Search::query_paths(
            root.clone(),
            "added.rs".into(),
            PathSearchOptions::default(),
        ))
        .unwrap();
    assert!(first.matches.is_empty());

    // Create a file in the child repository and invalidate only the child path.
    fs::write(subrepo.join("added.rs"), "").unwrap();
    let canonical_sub = fs::canonicalize(&subrepo).unwrap();
    invalidate_cache(Some(&canonical_sub));

    let second = crate::runtime::runtime()
        .block_on(Search::query_paths(
            root,
            "added.rs".into(),
            PathSearchOptions::default(),
        ))
        .unwrap();
    assert_eq!(
        second.matches.first().map(|m| m.path.as_str()),
        Some("subrepo/added.rs")
    );
}

#[test]
fn query_paths_stream_delivers_incremental_snapshots_and_completes() {
    let dir = TempDir::new();
    fs::create_dir_all(dir.path().join("pkg/deep/sub/leaf")).unwrap();
    fs::write(dir.path().join("pkg/criterion-model.md"), "").unwrap();
    fs::write(dir.path().join("pkg/deep/sub/leaf/criterion-extra.md"), "").unwrap();

    let root = dir.path().to_string_lossy().into_owned();
    let chunks = crate::runtime::runtime().block_on(async {
        let mut rx = Search::query_paths_stream(
            root,
            "criterion-model".into(),
            PathSearchOptions {
                include_dirs: true,
                ..Default::default()
            },
        );
        let mut out = Vec::new();
        while let Some(item) = rx.recv().await {
            let chunk = item.unwrap();
            let done = chunk.done;
            out.push(chunk);
            if done {
                break;
            }
        }
        out
    });

    assert!(!chunks.is_empty());
    let final_chunk = chunks.last().unwrap();
    assert!(final_chunk.done);
    assert!(!final_chunk.timed_out);
    assert_eq!(
        final_chunk.matches.first().map(|m| m.path.as_str()),
        Some("pkg/criterion-model.md")
    );
}

#[test]
fn cached_scan_reads_share_arc_path_entries_across_readers() {
    let dir = TempDir::new();
    fs::write(dir.path().join("alpha.rs"), "").unwrap();
    fs::write(dir.path().join("beta.rs"), "").unwrap();

    let root = dir.path().to_string_lossy().into_owned();
    let _ = crate::runtime::runtime()
        .block_on(Search::query_paths(
            root,
            "alpha".into(),
            PathSearchOptions::default(),
        ))
        .unwrap();

    let canonical = fs::canonicalize(dir.path()).unwrap();
    let session =
        super::scanner::get_or_start_scan(&super::super::PATH_POOL, canonical, false, false);
    let (first, _, _, _, _) = session.read_since(0);
    let (second, _, _, _, _) = session.read_since(0);
    assert_eq!(first.len(), second.len());
    assert!(!first.is_empty());
    for (a, b) in first.iter().zip(second.iter()) {
        assert!(std::sync::Arc::ptr_eq(a, b));
    }
}

#[test]
fn compound_token_does_not_drop_single_char_parts() {
    assert!(
        super::score::score_path("ui/search/SearchPanel.tsx", "z-search-panel", false).is_none(),
        "single-char prefix 'z' must not be silently dropped"
    );
    assert!(
        super::score::score_path("ui/search/SearchPanel.tsx", "search-panel", false).is_some(),
        "valid compound token should still match"
    );
}

#[test]
fn unicode_case_folding_matches_multi_char_lowercase_expansion() {
    // Turkish capital dotted I ('İ') expands to 2 chars under `char::to_lowercase()`.
    let hit = super::score::score_path("src/İstanbul.ts", "İstanbul", false);
    assert!(
        hit.is_some(),
        "multi-char lowercase expansion must match itself"
    );
    let (_, ranges) = hit.unwrap();
    // "src/" = 4 UTF-16 units; "İstanbul" = 8 UTF-16 units -> [4, 12)
    assert_eq!(
        ranges,
        vec![super::super::SearchRange { start: 4, end: 12 }]
    );
}
