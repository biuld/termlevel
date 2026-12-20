use crate::git::*;

/// Parses combined `git show/diff --raw --numstat -z` output in one pass,
/// supporting both single-parent (`:mode ... S\0path\0`) and combined merge
/// (`::mode ... SS\0path\0`) raw headers.
pub(in crate::git) fn parse_raw_and_numstat_z(bytes: &[u8]) -> Vec<RepoCommitFile> {
    let mut files = Vec::new();
    let mut stats = std::collections::HashMap::new();
    let mut parts = bytes.split(|byte| *byte == 0);
    while let Some(raw) = parts.next() {
        let text = String::from_utf8_lossy(raw);
        let trimmed = text.trim_start_matches(['\n', '\r']);
        if trimmed.is_empty() {
            continue;
        }
        if let Some(header) = trimmed.strip_prefix(':') {
            let is_combined = header.starts_with(':');
            let status_token = header.split_whitespace().last().unwrap_or("");
            let status = if is_combined {
                if !status_token.is_empty() && status_token.chars().all(|c| c == 'A') {
                    "A".to_string()
                } else if !status_token.is_empty() && status_token.chars().all(|c| c == 'D') {
                    "D".to_string()
                } else {
                    "M".to_string()
                }
            } else {
                status_token.chars().next().unwrap_or('?').to_string()
            };
            let Some(first) = parts.next() else { break };
            if !is_combined && (status == "R" || status == "C") {
                let Some(second) = parts.next() else { break };
                files.push(RepoCommitFile {
                    path: String::from_utf8_lossy(second).into_owned(),
                    old_path: Some(String::from_utf8_lossy(first).into_owned()),
                    status,
                    additions: None,
                    deletions: None,
                    binary: false,
                });
            } else {
                files.push(RepoCommitFile {
                    path: String::from_utf8_lossy(first).into_owned(),
                    old_path: None,
                    status,
                    additions: None,
                    deletions: None,
                    binary: false,
                });
            }
            continue;
        }
        let mut fields = trimmed.splitn(3, '\t');
        let (Some(added_raw), Some(deleted_raw), Some(path_raw)) =
            (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        let path = if path_raw.is_empty() {
            let Some(_old) = parts.next() else { break };
            let Some(new) = parts.next() else { break };
            String::from_utf8_lossy(new).into_owned()
        } else {
            path_raw.to_string()
        };
        if path.is_empty() {
            continue;
        }
        let stat = if added_raw == "-" || deleted_raw == "-" {
            patch::FileLineStat {
                additions: None,
                deletions: None,
                binary: true,
            }
        } else {
            patch::FileLineStat {
                additions: added_raw.trim().parse::<u32>().ok(),
                deletions: deleted_raw.trim().parse::<u32>().ok(),
                binary: false,
            }
        };
        stats.insert(path, stat);
    }
    for file in &mut files {
        if let Some(stat) = stats.get(&file.path) {
            file.additions = stat.additions;
            file.deletions = stat.deletions;
            file.binary = stat.binary;
        }
    }
    files
}

#[cfg(test)]
pub(in crate::git) fn parse_name_status(bytes: &[u8]) -> Vec<RepoCommitFile> {
    if bytes.contains(&0) {
        return parse_name_status_z(bytes);
    }
    let text = String::from_utf8_lossy(bytes);
    let mut files = Vec::new();
    for line in text.lines() {
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.len() < 2 {
            continue;
        }
        let status = fields[0].chars().next().unwrap_or('?').to_string();
        if (status == "R" || status == "C") && fields.len() >= 3 {
            files.push(RepoCommitFile {
                path: fields[2].to_string(),
                old_path: Some(fields[1].to_string()),
                status,
                additions: None,
                deletions: None,
                binary: false,
            });
        } else {
            files.push(RepoCommitFile {
                path: fields[1].to_string(),
                old_path: None,
                status,
                additions: None,
                deletions: None,
                binary: false,
            });
        }
    }
    files
}

#[cfg(test)]
fn parse_name_status_z(bytes: &[u8]) -> Vec<RepoCommitFile> {
    let mut parts = bytes.split(|byte| *byte == 0);
    let mut files = Vec::new();
    while let Some(raw_status) = parts.next() {
        let status_str = String::from_utf8_lossy(raw_status);
        let status_trimmed = status_str.trim();
        if status_trimmed.is_empty() {
            continue;
        }
        let status = status_trimmed.chars().next().unwrap_or('?').to_string();
        let Some(first) = parts.next() else { break };
        if status == "R" || status == "C" {
            let Some(second) = parts.next() else { break };
            files.push(RepoCommitFile {
                path: String::from_utf8_lossy(second).into_owned(),
                old_path: Some(String::from_utf8_lossy(first).into_owned()),
                status,
                additions: None,
                deletions: None,
                binary: false,
            });
        } else {
            files.push(RepoCommitFile {
                path: String::from_utf8_lossy(first).into_owned(),
                old_path: None,
                status,
                additions: None,
                deletions: None,
                binary: false,
            });
        }
    }
    files
}
