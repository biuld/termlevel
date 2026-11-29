//! Lightweight `~/.ssh/config` host discovery for Settings → Hosts quick import.

use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};
use termlevel_protocol::home_directory;

const MAX_INCLUDE_DEPTH: usize = 4;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SshConfigHost {
    pub(crate) alias: String,
    pub(crate) hostname: Option<String>,
    pub(crate) user: Option<String>,
    pub(crate) port: Option<u16>,
}

/// Discovers non-wildcard `Host` aliases from `~/.ssh/config` (and included files).
pub(crate) fn discover_ssh_config_hosts() -> Vec<SshConfigHost> {
    let ssh_dir = home_directory().join(".ssh");
    let config_path = ssh_dir.join("config");
    let mut visited = HashSet::new();
    let mut seen_aliases = HashSet::new();
    let mut out = Vec::new();
    parse_file(
        &config_path,
        &ssh_dir,
        0,
        &mut visited,
        &mut seen_aliases,
        &mut out,
    );
    out
}

fn parse_file(
    path: &Path,
    ssh_dir: &Path,
    depth: usize,
    visited: &mut HashSet<PathBuf>,
    seen_aliases: &mut HashSet<String>,
    out: &mut Vec<SshConfigHost>,
) {
    if depth > MAX_INCLUDE_DEPTH {
        return;
    }
    let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if !visited.insert(canonical) {
        return;
    }
    let Ok(text) = fs::read_to_string(path) else {
        return;
    };
    parse_text(&text, ssh_dir, depth, visited, seen_aliases, out);
}

fn parse_text(
    text: &str,
    ssh_dir: &Path,
    depth: usize,
    visited: &mut HashSet<PathBuf>,
    seen_aliases: &mut HashSet<String>,
    out: &mut Vec<SshConfigHost>,
) {
    let mut active_indices: Vec<usize> = Vec::new();
    let mut in_match = false;

    for raw_line in text.lines() {
        let line = strip_comment(raw_line).trim();
        if line.is_empty() {
            continue;
        }
        let Some((key, value)) = split_directive(line) else {
            continue;
        };
        let key_lower = key.to_ascii_lowercase();
        match key_lower.as_str() {
            "include" => {
                for pattern in split_words(value) {
                    for candidate in expand_include_pattern(&pattern, ssh_dir) {
                        parse_file(&candidate, ssh_dir, depth + 1, visited, seen_aliases, out);
                    }
                }
            }
            "match" => {
                in_match = true;
                active_indices.clear();
            }
            "host" => {
                in_match = false;
                active_indices.clear();
                for token in split_words(value) {
                    if is_concrete_alias(&token) && seen_aliases.insert(token.clone()) {
                        let idx = out.len();
                        out.push(SshConfigHost {
                            alias: token,
                            hostname: None,
                            user: None,
                            port: None,
                        });
                        active_indices.push(idx);
                    }
                }
            }
            "hostname" if !in_match => {
                let val = unquote(value);
                if !val.is_empty() {
                    for &idx in &active_indices {
                        if out[idx].hostname.is_none() {
                            out[idx].hostname = Some(val.clone());
                        }
                    }
                }
            }
            "user" if !in_match => {
                let val = unquote(value);
                if !val.is_empty() {
                    for &idx in &active_indices {
                        if out[idx].user.is_none() {
                            out[idx].user = Some(val.clone());
                        }
                    }
                }
            }
            "port" if !in_match => {
                if let Ok(port) = unquote(value).parse::<u16>()
                    && port > 0
                {
                    for &idx in &active_indices {
                        if out[idx].port.is_none() {
                            out[idx].port = Some(port);
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

fn strip_comment(line: &str) -> &str {
    let mut in_quotes = false;
    for (i, ch) in line.char_indices() {
        match ch {
            '"' => in_quotes = !in_quotes,
            '#' if !in_quotes => return &line[..i],
            _ => {}
        }
    }
    line
}

fn split_directive(line: &str) -> Option<(&str, &str)> {
    let mut split_at = None;
    for (i, ch) in line.char_indices() {
        if ch.is_whitespace() || ch == '=' {
            split_at = Some(i);
            break;
        }
    }
    let idx = split_at?;
    let key = line[..idx].trim();
    let rest = line[idx..].trim_start_matches(|c: char| c.is_whitespace() || c == '=');
    if key.is_empty() || rest.is_empty() {
        None
    } else {
        Some((key, rest.trim()))
    }
}

fn split_words(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    for ch in raw.chars() {
        match ch {
            '"' => in_quotes = !in_quotes,
            c if c.is_whitespace() && !in_quotes => {
                if !current.is_empty() {
                    out.push(std::mem::take(&mut current));
                }
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        out.push(current);
    }
    out
}

fn unquote(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        trimmed[1..trimmed.len() - 1].to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn is_concrete_alias(alias: &str) -> bool {
    !alias.is_empty()
        && !alias.starts_with('-')
        && !alias.contains('*')
        && !alias.contains('?')
        && !alias.contains('!')
        && !alias.chars().any(|c| c.is_whitespace() || c.is_control())
}

fn expand_include_pattern(pattern: &str, ssh_dir: &Path) -> Vec<PathBuf> {
    let resolved = if let Some(rest) = pattern.strip_prefix("~/") {
        home_directory().join(rest)
    } else {
        let p = PathBuf::from(pattern);
        if p.is_absolute() { p } else { ssh_dir.join(p) }
    };
    let Some(file_name) = resolved.file_name().and_then(|s| s.to_str()) else {
        return Vec::new();
    };
    if !file_name.contains('*') && !file_name.contains('?') {
        return if resolved.is_file() {
            vec![resolved]
        } else {
            Vec::new()
        };
    }
    let Some(parent) = resolved.parent() else {
        return Vec::new();
    };
    let Ok(entries) = fs::read_dir(parent) else {
        return Vec::new();
    };
    let mut matches: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|p| {
            p.is_file()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|name| wildcard_match(file_name, name))
        })
        .collect();
    matches.sort();
    matches
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
    let (p, t): (Vec<char>, Vec<char>) = (pattern.chars().collect(), text.chars().collect());
    let (mut pi, mut ti) = (0, 0);
    let (mut star_pi, mut star_ti) = (None, 0);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_pi = Some(pi);
            star_ti = ti;
            pi += 1;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_concrete_hosts_and_skips_wildcards() {
        let sample = r#"
# Global defaults
Host *
    ServerAliveInterval 60

Host macbookpro
    HostName macbookpro.lan
    User jiaming.chen
    Port 2222

Host build-1 build-2 *.internal
    User ci
    Port=2200

Match host prod-*
    User ops
"#;
        let mut visited = HashSet::new();
        let mut seen = HashSet::new();
        let mut hosts = Vec::new();
        parse_text(
            sample,
            Path::new("/tmp"),
            0,
            &mut visited,
            &mut seen,
            &mut hosts,
        );
        assert_eq!(
            hosts,
            vec![
                SshConfigHost {
                    alias: "macbookpro".into(),
                    hostname: Some("macbookpro.lan".into()),
                    user: Some("jiaming.chen".into()),
                    port: Some(2222),
                },
                SshConfigHost {
                    alias: "build-1".into(),
                    hostname: None,
                    user: Some("ci".into()),
                    port: Some(2200),
                },
                SshConfigHost {
                    alias: "build-2".into(),
                    hostname: None,
                    user: Some("ci".into()),
                    port: Some(2200),
                },
            ]
        );
    }
}
