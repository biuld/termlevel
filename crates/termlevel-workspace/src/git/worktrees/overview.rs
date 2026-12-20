//! Lightweight aggregated status overview across all worktrees of a repository.

use super::super::*;
use super::list::{list_worktrees_in, resolve_repo_dirs};
use std::collections::{BTreeSet, HashMap};
use std::sync::atomic::{AtomicUsize, Ordering};

/// Maximum number of worktrees automatically probed for status counts and commit delta.
const MAX_OVERVIEW_WORKTREES: usize = 32;
/// Bounded worker concurrency inside one overview query to avoid saturating I/O.
const OVERVIEW_WORKERS: usize = 2;

#[derive(Default)]
pub(super) struct StatusCounts {
    pub(super) staged: u32,
    pub(super) unstaged: u32,
    pub(super) untracked: u32,
    pub(super) conflicted: u32,
}

#[derive(Default)]
struct ProbeResult {
    counts: StatusCounts,
    operation: Option<String>,
    ahead_main: u32,
    behind_main: u32,
    error: Option<String>,
}

pub(in crate::git) fn worktree_overview_sync(root: &str) -> RepoWorktreeOverview {
    let git = match git_path() {
        Ok(path) => path,
        Err(error) => return RepoWorktreeOverview::failed(error),
    };
    let group_root = match resolve_root(root) {
        Ok(path) => path,
        Err(error) => return RepoWorktreeOverview::failed(error),
    };
    let (repo_root, common_dir) = match resolve_repo_dirs(&git, &group_root) {
        Ok(Some(dirs)) => dirs,
        Ok(None) => return RepoWorktreeOverview::empty(),
        Err(error) => return RepoWorktreeOverview::failed(error),
    };
    let worktrees = match list_worktrees_in(&git, &repo_root, &group_root) {
        Ok(list) => list,
        Err(error) => return RepoWorktreeOverview::failed(error),
    };

    let main_head = worktrees
        .iter()
        .find(|wt| wt.main && !wt.bare)
        .or_else(|| worktrees.iter().find(|wt| !wt.bare))
        .and_then(|wt| wt.head.clone());

    let head_meta = fetch_head_metadata(&git, &repo_root, &worktrees);

    let mut summaries: Vec<RepoWorktreeSummary> = worktrees
        .iter()
        .enumerate()
        .map(|(index, wt)| {
            let (head_subject, head_timestamp) = wt
                .head
                .as_deref()
                .and_then(|oid| head_meta.get(oid))
                .map(|(subject, ts)| (Some(subject.clone()), *ts))
                .unwrap_or((None, 0));
            let omitted = index >= MAX_OVERVIEW_WORKTREES;
            RepoWorktreeSummary {
                path: wt.path.clone(),
                branch: wt.branch.clone(),
                head: wt.head.clone(),
                bare: wt.bare,
                detached: wt.detached,
                locked: wt.locked.clone(),
                prunable: wt.prunable.clone(),
                main: wt.main,
                current: wt.current,
                staged: 0,
                unstaged: 0,
                untracked: 0,
                conflicted: 0,
                operation: None,
                ahead_main: 0,
                behind_main: 0,
                head_subject,
                head_timestamp,
                summary_omitted: omitted,
                summary_error: None,
            }
        })
        .collect();

    let eligible: Vec<usize> = worktrees
        .iter()
        .enumerate()
        .take(MAX_OVERVIEW_WORKTREES)
        .filter(|(_, wt)| !wt.bare && wt.prunable.is_none() && Path::new(&wt.path).is_dir())
        .map(|(index, _)| index)
        .collect();

    if !eligible.is_empty() {
        let results = probe_worktrees_bounded(
            &git,
            &repo_root,
            &worktrees,
            &eligible,
            main_head.as_deref(),
        );
        for (index, probe) in results {
            let entry = &mut summaries[index];
            entry.staged = probe.counts.staged;
            entry.unstaged = probe.counts.unstaged;
            entry.untracked = probe.counts.untracked;
            entry.conflicted = probe.counts.conflicted;
            entry.operation = probe.operation;
            entry.ahead_main = probe.ahead_main;
            entry.behind_main = probe.behind_main;
            entry.summary_error = probe.error;
        }
    }

    RepoWorktreeOverview {
        repo_root: Some(repo_root.to_string_lossy().into_owned()),
        common_dir: Some(common_dir.to_string_lossy().into_owned()),
        worktrees: summaries,
        error: None,
    }
}

fn probe_worktrees_bounded(
    git: &Path,
    repo_root: &Path,
    worktrees: &[RepoWorktree],
    eligible: &[usize],
    main_head: Option<&str>,
) -> Vec<(usize, ProbeResult)> {
    let workers = OVERVIEW_WORKERS.min(eligible.len());
    if workers <= 1 {
        return eligible
            .iter()
            .map(|&idx| (idx, probe_one(git, repo_root, &worktrees[idx], main_head)))
            .collect();
    }
    let cancel = requests::CancelContext::capture();
    let cursor = AtomicUsize::new(0);
    let mut collected = Vec::with_capacity(eligible.len());
    std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .map(|_| {
                let cancel = cancel.clone();
                let cursor = &cursor;
                scope.spawn(move || {
                    cancel.run(|| {
                        let mut local = Vec::new();
                        loop {
                            let slot = cursor.fetch_add(1, Ordering::Relaxed);
                            if slot >= eligible.len() {
                                break;
                            }
                            if requests::check().is_err() {
                                break;
                            }
                            let idx = eligible[slot];
                            let probe = probe_one(git, repo_root, &worktrees[idx], main_head);
                            local.push((idx, probe));
                        }
                        local
                    })
                })
            })
            .collect();
        for handle in handles {
            if let Ok(part) = handle.join() {
                collected.extend(part);
            }
        }
    });
    collected
}

fn probe_one(
    git: &Path,
    repo_root: &Path,
    wt: &RepoWorktree,
    main_head: Option<&str>,
) -> ProbeResult {
    let mut result = ProbeResult::default();
    let wt_path = Path::new(&wt.path);
    result.operation = resolve_worktree_git_dir(wt_path)
        .as_deref()
        .and_then(operation_in_progress);

    match run_capture(
        git,
        Some(wt_path),
        &[
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=normal",
        ],
        STATUS_TIMEOUT,
        MAX_STATUS_BYTES,
    ) {
        Ok(output) if output.status.success() => {
            result.counts = count_porcelain_v2(&output.stdout);
        }
        Ok(output) => {
            result.error = Some(stderr_message(&output));
        }
        Err(error) => {
            result.error = Some(error);
            return result;
        }
    }

    if !wt.main
        && let (Some(main_oid), Some(wt_oid)) = (main_head, wt.head.as_deref())
        && main_oid != wt_oid
        && is_hex_oid(main_oid)
        && is_hex_oid(wt_oid)
    {
        let range = format!("{main_oid}...{wt_oid}");
        if let Ok(output) = run_capture(
            git,
            Some(repo_root),
            &["rev-list", "--left-right", "--count", &range],
            STATUS_TIMEOUT,
            4096,
        ) && output.status.success()
            && let Some((behind, ahead)) = parse_left_right_count(&output.stdout)
        {
            result.behind_main = behind;
            result.ahead_main = ahead;
        }
    }

    result
}

/// Resolves a worktree's gitdir by reading its `.git` file or directory directly
/// without spawning an extra `git rev-parse` process.
pub(super) fn resolve_worktree_git_dir(wt_path: &Path) -> Option<PathBuf> {
    let dot_git = wt_path.join(".git");
    if dot_git.is_dir() {
        return Some(dot_git);
    }
    let content = std::fs::read_to_string(&dot_git).ok()?;
    let raw = content.lines().next()?.strip_prefix("gitdir:")?.trim();
    if raw.is_empty() {
        return None;
    }
    let path = PathBuf::from(raw);
    Some(if path.is_absolute() {
        path
    } else {
        wt_path.join(path)
    })
}

fn fetch_head_metadata(
    git: &Path,
    repo_root: &Path,
    worktrees: &[RepoWorktree],
) -> HashMap<String, (String, i64)> {
    let mut oids = BTreeSet::new();
    for wt in worktrees.iter().take(MAX_OVERVIEW_WORKTREES) {
        if let Some(oid) = wt.head.as_deref()
            && is_hex_oid(oid)
        {
            oids.insert(oid);
        }
    }
    if oids.is_empty() {
        return HashMap::new();
    }
    let mut args = vec!["show", "-s", "--no-walk", "--format=%H%x1f%ct%x1f%s"];
    args.extend(oids.into_iter());
    let Ok(output) = run_capture(git, Some(repo_root), &args, STATUS_TIMEOUT, 64 * 1024) else {
        return HashMap::new();
    };
    if !output.status.success() {
        return HashMap::new();
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut map = HashMap::new();
    for line in text.lines() {
        let mut parts = line.splitn(3, '\x1f');
        let Some(oid) = parts.next().filter(|s| !s.is_empty()) else {
            continue;
        };
        let ts = parts
            .next()
            .and_then(|s| s.trim().parse::<i64>().ok())
            .unwrap_or(0);
        let subject = parts.next().unwrap_or("").trim().to_string();
        map.insert(oid.to_string(), (subject, ts));
    }
    map
}

pub(super) fn count_porcelain_v2(bytes: &[u8]) -> StatusCounts {
    let mut counts = StatusCounts::default();
    let mut records: Vec<&[u8]> = bytes.split(|b| *b == 0).collect();
    if bytes.last() != Some(&0) {
        records.pop();
    }
    let mut index = 0;
    while index < records.len() {
        let rec = records[index];
        index += 1;
        if rec.is_empty() {
            continue;
        }
        if rec.starts_with(b"1 ") || rec.starts_with(b"2 ") {
            let is_rename = rec.starts_with(b"2 ");
            if is_rename {
                // Rename/copy records carry an extra NUL-terminated original path.
                index += 1;
            }
            if rec.len() >= 4 {
                let x = rec[2];
                let y = rec[3];
                if x != b'.' && x != b' ' {
                    counts.staged = counts.staged.saturating_add(1);
                }
                if y != b'.' && y != b' ' {
                    counts.unstaged = counts.unstaged.saturating_add(1);
                }
            }
        } else if rec.starts_with(b"u ") {
            counts.conflicted = counts.conflicted.saturating_add(1);
        } else if rec.starts_with(b"? ") {
            counts.untracked = counts.untracked.saturating_add(1);
        }
    }
    counts
}

pub(super) fn parse_left_right_count(bytes: &[u8]) -> Option<(u32, u32)> {
    let text = std::str::from_utf8(bytes).ok()?.trim();
    let mut parts = text.split_whitespace();
    let behind = parts.next()?.parse::<u32>().ok()?;
    let ahead = parts.next()?.parse::<u32>().ok()?;
    Some((behind, ahead))
}

fn is_hex_oid(value: &str) -> bool {
    (7..=64).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_hexdigit())
}
