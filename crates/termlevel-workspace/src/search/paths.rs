//! Fast gitignore-aware fuzzy file path search with short-lived per-root caching.

use std::{
    collections::HashMap,
    ffi::OsStr,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use ignore::WalkBuilder;

use super::types::{PathMatch, PathSearchOptions, PathSearchResults, SearchRange};

const MAX_SCANNED_FILES: usize = 50_000;
const DEFAULT_LIMIT: usize = 50;
const MAX_LIMIT: usize = 200;
const MAX_QUERY_CHARS: usize = 256;
const TIMEOUT: Duration = Duration::from_secs(2);
const CACHE_TTL: Duration = Duration::from_secs(5);
const MAX_CACHED_ROOTS: usize = 8;

#[derive(Clone, Hash, PartialEq, Eq)]
struct CacheKey {
    root: PathBuf,
    include_hidden: bool,
    include_ignored: bool,
}

struct CachedPaths {
    paths: Arc<Vec<String>>,
    truncated: bool,
    captured: Instant,
    last_used: Instant,
}

static PATH_CACHE: OnceLock<Mutex<HashMap<CacheKey, CachedPaths>>> = OnceLock::new();

fn cache() -> &'static Mutex<HashMap<CacheKey, CachedPaths>> {
    PATH_CACHE.get_or_init(Default::default)
}

#[allow(dead_code)]
pub(crate) fn cache_entries() -> usize {
    cache().lock().unwrap_or_else(|e| e.into_inner()).len()
}

/// Invalidates cached path lists for `root` (or all roots when `None`).
#[allow(dead_code)]
pub(crate) fn invalidate_cache(root: Option<&Path>) {
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    match root {
        Some(target) => guard.retain(|key, _| key.root != target),
        None => guard.clear(),
    }
}

pub(crate) fn query_paths_with_cancel(
    root: &str,
    query: &str,
    options: PathSearchOptions,
    cancel: Arc<AtomicBool>,
) -> Result<PathSearchResults, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(empty());
    }
    if trimmed.chars().count() > MAX_QUERY_CHARS {
        return Err("The search text is too long.".into());
    }
    if cancel.load(Ordering::Acquire) {
        return Ok(empty());
    }
    let root = crate::paths::canonical_dir(
        root,
        |_, _| "The group folder is unavailable.".to_owned(),
        |_| "The group folder is unavailable.".to_owned(),
    )?;
    let limit = if options.limit == 0 {
        DEFAULT_LIMIT
    } else {
        (options.limit as usize).min(MAX_LIMIT)
    };
    let deadline = Instant::now() + TIMEOUT;
    let (paths, scan_truncated, timed_out) = collect_paths(
        &root,
        options.include_hidden,
        options.include_ignored,
        &cancel,
        deadline,
    );
    let scanned = paths.len() as u32;
    if cancel.load(Ordering::Acquire) {
        return Ok(empty());
    }

    let needle: Vec<char> = trimmed
        .chars()
        .filter(|ch| !ch.is_whitespace())
        .flat_map(char::to_lowercase)
        .collect();
    if needle.is_empty() {
        return Ok(empty());
    }

    let mut hits = Vec::new();
    for path in paths.iter() {
        if cancel.load(Ordering::Acquire) {
            return Ok(empty());
        }
        if let Some((score, ranges)) = fuzzy_score_path(path, &needle) {
            hits.push(PathMatch {
                path: path.clone(),
                score,
                ranges,
            });
        }
    }
    hits.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.path.len().cmp(&b.path.len()))
            .then_with(|| a.path.cmp(&b.path))
    });
    let truncated = scan_truncated || hits.len() > limit;
    if hits.len() > limit {
        hits.truncate(limit);
    }
    Ok(PathSearchResults {
        matches: hits,
        scanned,
        truncated,
        timed_out,
    })
}

fn collect_paths(
    root: &Path,
    include_hidden: bool,
    include_ignored: bool,
    cancel: &AtomicBool,
    deadline: Instant,
) -> (Arc<Vec<String>>, bool, bool) {
    let key = CacheKey {
        root: root.to_path_buf(),
        include_hidden,
        include_ignored,
    };
    let now = Instant::now();
    {
        let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = guard.get_mut(&key)
            && now.duration_since(entry.captured) < CACHE_TTL
        {
            entry.last_used = now;
            return (Arc::clone(&entry.paths), entry.truncated, false);
        }
    }

    let mut walker = WalkBuilder::new(root);
    walker.follow_links(false).hidden(!include_hidden);
    if include_ignored {
        walker
            .ignore(false)
            .git_ignore(false)
            .git_global(false)
            .git_exclude(false);
    }
    if include_hidden {
        walker.filter_entry(|entry| entry.file_name() != OsStr::new(".git"));
    }

    let mut collected = Vec::new();
    let mut truncated = false;
    let mut timed_out = false;
    for entry in walker.build() {
        if cancel.load(Ordering::Acquire) {
            return (Arc::new(Vec::new()), false, false);
        }
        if Instant::now() >= deadline {
            timed_out = true;
            truncated = true;
            break;
        }
        let Ok(entry) = entry else { continue };
        if !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        if collected.len() >= MAX_SCANNED_FILES {
            truncated = true;
            break;
        }
        let Some(relative) = entry.path().strip_prefix(root).ok().and_then(Path::to_str) else {
            continue;
        };
        collected.push(relative.replace('\\', "/"));
    }

    let paths = Arc::new(collected);
    if !timed_out {
        let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        guard.retain(|_, entry| now.duration_since(entry.captured) < CACHE_TTL);
        if guard.len() >= MAX_CACHED_ROOTS
            && let Some(oldest) = guard
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(k, _)| k.clone())
        {
            guard.remove(&oldest);
        }
        guard.insert(
            key,
            CachedPaths {
                paths: Arc::clone(&paths),
                truncated,
                captured: now,
                last_used: now,
            },
        );
    }
    (paths, truncated, timed_out)
}

/// Scores a relative path against a lowercased query character sequence.
/// Returns `(score, utf16_ranges)` when every query character matches in order.
pub(crate) fn fuzzy_score_path(path: &str, needle: &[char]) -> Option<(u32, Vec<SearchRange>)> {
    if needle.is_empty() {
        return None;
    }
    let chars: Vec<(char, char, u32)> = {
        let mut out = Vec::with_capacity(path.len());
        let mut utf16 = 0u32;
        for ch in path.chars() {
            let lower = ch.to_lowercase().next().unwrap_or(ch);
            out.push((ch, lower, utf16));
            utf16 += ch.len_utf16() as u32;
        }
        out
    };
    let basename_start = chars
        .iter()
        .rposition(|(ch, _, _)| *ch == '/')
        .map_or(0, |idx| idx + 1);

    // Prefer matching entirely inside the basename when possible; otherwise match
    // across the full relative path so queries like "src/main" or "ui/search" work.
    let matched = match_subsequence(&chars, basename_start, needle)
        .or_else(|| match_subsequence(&chars, 0, needle))?;

    let mut score: i32 = 100;
    let basename_len = chars.len().saturating_sub(basename_start);
    let all_in_basename = matched.first().is_some_and(|&idx| idx >= basename_start);

    if all_in_basename {
        score += 120;
        if matched[0] == basename_start {
            score += 60;
            if matched.len() == basename_len {
                score += 150;
            }
        }
    }

    let mut prev: Option<usize> = None;
    let mut consecutive = 0i32;
    for &idx in &matched {
        if let Some(p) = prev {
            if idx == p + 1 {
                consecutive += 1;
                score += 18 + consecutive.min(6) * 4;
            } else {
                consecutive = 0;
                score -= ((idx - p - 1) as i32).min(12);
            }
        }
        if is_boundary(&chars, idx) {
            score += 24;
        }
        prev = Some(idx);
    }
    score -= (chars.len() as i32) / 4;

    let ranges = to_utf16_ranges(&chars, &matched);
    Some((score.max(1) as u32, ranges))
}

fn match_subsequence(
    chars: &[(char, char, u32)],
    start: usize,
    needle: &[char],
) -> Option<Vec<usize>> {
    let mut positions = Vec::with_capacity(needle.len());
    let mut qi = 0usize;
    for (idx, &(_, lower, _)) in chars.iter().enumerate().skip(start) {
        if lower == needle[qi] {
            positions.push(idx);
            qi += 1;
            if qi == needle.len() {
                return Some(positions);
            }
        }
    }
    None
}

fn is_boundary(chars: &[(char, char, u32)], idx: usize) -> bool {
    if idx == 0 {
        return true;
    }
    let prev = chars[idx - 1].0;
    let curr = chars[idx].0;
    matches!(prev, '/' | '_' | '-' | '.' | ' ') || (prev.is_lowercase() && curr.is_uppercase())
}

fn to_utf16_ranges(chars: &[(char, char, u32)], matched: &[usize]) -> Vec<SearchRange> {
    let mut ranges: Vec<SearchRange> = Vec::new();
    for &idx in matched {
        let (ch, _, start) = chars[idx];
        let end = start + ch.len_utf16() as u32;
        if let Some(last) = ranges.last_mut()
            && last.end == start
        {
            last.end = end;
        } else {
            ranges.push(SearchRange { start, end });
        }
    }
    ranges
}

fn empty() -> PathSearchResults {
    PathSearchResults {
        matches: Vec::new(),
        scanned: 0,
        truncated: false,
        timed_out: false,
    }
}
