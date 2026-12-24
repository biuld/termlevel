//! Per-line Git blame parsed from `git blame --porcelain`.

use std::collections::HashMap;

use super::*;

const BLAME_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_BLAME_BYTES: usize = 4 * 1024 * 1024;
const MAX_BLAME_LINES: u32 = 20_000;
const ZERO_OID: &str = "0000000000000000000000000000000000000000";

pub(super) fn blame_sync(
    root: &str,
    path: &str,
    ignore_whitespace: bool,
    revision: Option<&str>,
) -> RepoBlame {
    match blame_inner(root, path, ignore_whitespace, revision) {
        Ok(blame) => blame,
        Err(error) => RepoBlame::failed(error),
    }
}

fn resolve_blame_revision(git: &Path, repo_root: &Path, raw: &str) -> Result<String, String> {
    let rev = raw.trim();
    if rev.is_empty()
        || rev.starts_with('-')
        || rev.contains('\0')
        || rev.chars().any(char::is_whitespace)
    {
        return Err("Invalid blame revision.".into());
    }
    let spec = format!("{rev}^{{commit}}");
    let out = run_capture(
        git,
        Some(repo_root),
        &["rev-parse", "--verify", "--quiet", &spec],
        VERSION_TIMEOUT,
        256,
    )?;
    if !out.status.success() {
        return Err("Blame revision does not exist.".into());
    }
    let oid = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    if oid.is_empty() {
        return Err("Blame revision does not exist.".into());
    }
    Ok(oid)
}

fn blame_inner(
    root: &str,
    path: &str,
    ignore_whitespace: bool,
    revision: Option<&str>,
) -> Result<RepoBlame, String> {
    let (git, repo_root) = open_repository(root)?;
    let path = safe_relative(path)?;
    let resolved_rev = match revision.map(str::trim).filter(|s| !s.is_empty()) {
        Some(rev) => Some(resolve_blame_revision(&git, &repo_root, rev)?),
        None => None,
    };
    let mut args = vec!["blame", "--porcelain"];
    if ignore_whitespace {
        args.push("-w");
    }
    if let Some(ref oid) = resolved_rev {
        args.push(oid.as_str());
    }
    args.push("--");
    args.push(path.as_str());

    let output = run_capture(
        &git,
        Some(&repo_root),
        &args,
        BLAME_TIMEOUT,
        MAX_BLAME_BYTES,
    )?;
    if !output.status.success() {
        return Err(stderr_message(&output));
    }

    let text = String::from_utf8_lossy(&output.stdout);
    let mut blame = parse_porcelain(&text);
    if output.truncated {
        blame.truncated = true;
    }
    Ok(blame)
}

/// Parse `git blame --porcelain` stdout into deduplicated commits and coalesced line spans.
pub(crate) fn parse_porcelain(text: &str) -> RepoBlame {
    let mut commits: Vec<BlameCommit> = Vec::new();
    let mut commit_by_oid: HashMap<String, u32> = HashMap::new();
    let mut spans: Vec<BlameSpan> = Vec::new();
    let mut oldest_time: i64 = i64::MAX;
    let mut newest_time: i64 = i64::MIN;
    let mut truncated = false;

    let mut lines = text.lines();
    while let Some(header) = lines.next() {
        let Some((oid, orig_line, final_line)) = parse_header_line(header) else {
            continue;
        };
        if final_line > MAX_BLAME_LINES {
            truncated = true;
            break;
        }

        let commit_index = if let Some(&idx) = commit_by_oid.get(oid) {
            idx
        } else {
            let uncommitted = is_zero_oid(oid);
            let idx = commits.len() as u32;
            commit_by_oid.insert(oid.to_owned(), idx);
            commits.push(BlameCommit {
                short: oid.chars().take(7).collect(),
                oid: oid.to_owned(),
                author: String::new(),
                email: String::new(),
                author_time: 0,
                summary: String::new(),
                uncommitted,
                previous_oid: None,
                previous_path: None,
            });
            idx
        };

        let mut saw_content = false;
        for field in lines.by_ref() {
            if field.starts_with('\t') {
                saw_content = true;
                break;
            }
            let entry = &mut commits[commit_index as usize];
            if let Some(val) = field.strip_prefix("author ") {
                if entry.author.is_empty() {
                    entry.author = val.to_owned();
                }
            } else if let Some(val) = field.strip_prefix("author-mail ") {
                if entry.email.is_empty() {
                    entry.email = val.trim_matches(|c| c == '<' || c == '>').to_owned();
                }
            } else if let Some(val) = field.strip_prefix("author-time ") {
                if entry.author_time == 0
                    && let Ok(ts) = val.trim().parse::<i64>()
                {
                    entry.author_time = ts;
                }
            } else if let Some(val) = field.strip_prefix("summary ") {
                if entry.summary.is_empty() {
                    entry.summary = val.to_owned();
                }
            } else if let Some(val) = field.strip_prefix("previous ")
                && entry.previous_oid.is_none()
                && let Some((prev_oid, prev_path)) = val.split_once(' ')
            {
                entry.previous_oid = Some(prev_oid.to_owned());
                entry.previous_path = Some(prev_path.to_owned());
            }
        }

        if !saw_content {
            truncated = true;
            break;
        }

        let entry = &commits[commit_index as usize];
        if !entry.uncommitted && entry.author_time > 0 {
            oldest_time = oldest_time.min(entry.author_time);
            newest_time = newest_time.max(entry.author_time);
        }

        if let Some(last) = spans.last_mut()
            && last.commit_index == commit_index
            && last.start_line + last.line_count == final_line
        {
            last.line_count += 1;
        } else {
            spans.push(BlameSpan {
                start_line: final_line,
                line_count: 1,
                commit_index,
                orig_line,
            });
        }
    }

    if oldest_time == i64::MAX {
        oldest_time = 0;
        newest_time = 0;
    }

    RepoBlame {
        commits,
        spans,
        oldest_time,
        newest_time,
        truncated,
        error: None,
    }
}

fn parse_header_line(line: &str) -> Option<(&str, u32, u32)> {
    let mut parts = line.split_ascii_whitespace();
    let oid = parts.next()?;
    if oid.len() < 40 || !oid.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let orig_line = parts.next()?.parse::<u32>().ok()?;
    let final_line = parts.next()?.parse::<u32>().ok()?;
    Some((oid, orig_line, final_line))
}

fn is_zero_oid(oid: &str) -> bool {
    oid == ZERO_OID || oid.bytes().all(|b| b == b'0')
}

#[cfg(test)]
mod blame_tests {
    use super::*;

    #[test]
    fn parses_porcelain_commits_spans_and_uncommitted() {
        let oid_a = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let oid_b = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        let sample = format!(
            "\
{oid_a} 1 1 2
author Alice
author-mail <alice@example.com>
author-time 1700000000
author-tz +0000
committer Alice
committer-mail <alice@example.com>
committer-time 1700000000
committer-tz +0000
summary Initial commit
filename src/main.rs
\tfn main() {{
{oid_a} 2 2
\t    println!(\"hi\");
{oid_b} 3 3 1
author Bob
author-mail <bob@example.com>
author-time 1700100000
author-tz +0000
committer Bob
committer-mail <bob@example.com>
committer-time 1700100000
committer-tz +0000
summary Refine output
previous {oid_a} src/old.rs
filename src/main.rs
\t    println!(\"v2\");
{ZERO_OID} 4 4 1
author Not Committed Yet
author-mail <not.committed.yet>
author-time 1700200000
author-tz +0000
committer Not Committed Yet
committer-mail <not.committed.yet>
committer-time 1700200000
committer-tz +0000
summary Version of src/main.rs from the working tree
filename src/main.rs
\t}}
"
        );

        let parsed = parse_porcelain(&sample);
        assert!(parsed.error.is_none());
        assert!(!parsed.truncated);
        assert_eq!(parsed.commits.len(), 3);
        assert_eq!(parsed.oldest_time, 1_700_000_000);
        assert_eq!(parsed.newest_time, 1_700_100_000);

        assert_eq!(parsed.commits[0].author, "Alice");
        assert_eq!(parsed.commits[0].email, "alice@example.com");
        assert_eq!(parsed.commits[0].summary, "Initial commit");
        assert!(!parsed.commits[0].uncommitted);

        assert_eq!(parsed.commits[1].author, "Bob");
        assert_eq!(parsed.commits[1].previous_oid.as_deref(), Some(oid_a));
        assert_eq!(
            parsed.commits[1].previous_path.as_deref(),
            Some("src/old.rs")
        );

        assert!(parsed.commits[2].uncommitted);

        assert_eq!(parsed.spans.len(), 3);
        assert_eq!(
            parsed.spans[0],
            BlameSpan {
                start_line: 1,
                line_count: 2,
                commit_index: 0,
                orig_line: 1,
            }
        );
        assert_eq!(
            parsed.spans[1],
            BlameSpan {
                start_line: 3,
                line_count: 1,
                commit_index: 1,
                orig_line: 3,
            }
        );
        assert_eq!(
            parsed.spans[2],
            BlameSpan {
                start_line: 4,
                line_count: 1,
                commit_index: 2,
                orig_line: 4,
            }
        );
    }

    #[test]
    fn marks_incomplete_trailing_entry_as_truncated() {
        let oid_a = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let sample = format!(
            "{oid_a} 1 1 1\nauthor Alice\nauthor-time 1700000000\nsummary Cut off mid-header\n"
        );
        let parsed = parse_porcelain(&sample);
        assert!(parsed.truncated);
        assert!(parsed.spans.is_empty());
    }
}
