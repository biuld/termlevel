//! Enforces that external TypeScript/TSX imports route through each module's `index.ts`.

use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::{has_ext, rel, repo_root, walk_files};

fn normalize_path(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other),
        }
    }
    normalized
}

fn strip_ts_comments(source: &str) -> String {
    let bytes = source.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    let mut quote: Option<u8> = None;

    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            out.push(b);
            if b == b'\\' && i + 1 < bytes.len() {
                i += 1;
                out.push(bytes[i]);
            } else if b == q || (b == b'\n' && q != b'`') {
                quote = None;
            }
            i += 1;
            continue;
        }
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                if bytes[i] == b'\n' {
                    out.push(b'\n');
                }
                i += 1;
            }
            i = (i + 2).min(bytes.len());
            continue;
        }
        if b == b'"' || b == b'\'' || b == b'`' {
            quote = Some(b);
        }
        out.push(b);
        i += 1;
    }
    String::from_utf8(out).expect("UTF-8 preserved by comment stripping")
}

/// Extracts `(1-based line, relative_specifier)` for `import`/`export ... from "./..."`
/// and side-effect `import "./..."` statements, skipping comments and string literals.
fn extract_relative_module_specifiers(source: &str) -> Vec<(usize, String)> {
    let cleaned = strip_ts_comments(source);
    let mut results = Vec::new();
    let bytes = cleaned.as_bytes();
    let mut i = 0;
    let mut line = 1usize;

    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\n' {
            line += 1;
            i += 1;
            continue;
        }
        // Skip string/template literals so fixture code inside strings is never parsed as an import.
        if b == b'"' || b == b'\'' || b == b'`' {
            let q = b;
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\n' {
                    line += 1;
                    if q != b'`' {
                        i += 1;
                        break;
                    }
                }
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    if bytes[i + 1] == b'\n' {
                        line += 1;
                    }
                    i += 2;
                    continue;
                }
                let done = bytes[i] == q;
                i += 1;
                if done {
                    break;
                }
            }
            continue;
        }
        let keyword = if bytes[i..].starts_with(b"from") {
            Some("from")
        } else if bytes[i..].starts_with(b"import") {
            Some("import")
        } else {
            None
        };
        if let Some(kw) = keyword {
            let prev_ok = i == 0 || {
                let p = bytes[i - 1];
                !(p.is_ascii_alphanumeric() || p == b'_' || p == b'$')
            };
            let after = i + kw.len();
            let next_ok = after < bytes.len()
                && (bytes[after].is_ascii_whitespace()
                    || bytes[after] == b'"'
                    || bytes[after] == b'\'');
            if prev_ok && next_ok {
                let mut j = after;
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    if bytes[j] == b'\n' {
                        line += 1;
                    }
                    j += 1;
                }
                if j < bytes.len() && (bytes[j] == b'"' || bytes[j] == b'\'') {
                    let q = bytes[j];
                    let start = j + 1;
                    let mut end = start;
                    while end < bytes.len() && bytes[end] != q && bytes[end] != b'\n' {
                        end += 1;
                    }
                    if end < bytes.len() && bytes[end] == q {
                        if let Ok(spec) = std::str::from_utf8(&bytes[start..end])
                            && (spec.starts_with("./") || spec.starts_with("../"))
                        {
                            results.push((line, spec.to_string()));
                        }
                        i = end + 1;
                        continue;
                    }
                }
            }
        }
        i += 1;
    }
    results
}

#[test]
fn ts_external_imports_do_not_bypass_index_ts() {
    let root = repo_root();
    let ui_root = root.join("ui");

    let mut ui_files = Vec::new();
    walk_files(&ui_root, &mut ui_files);
    let barrel_dirs: Vec<PathBuf> = ui_files
        .iter()
        .filter(|p| p.file_name().and_then(|n| n.to_str()) == Some("index.ts"))
        .filter_map(|p| p.parent().map(normalize_path))
        .collect();

    let mut scan_files = ui_files;
    walk_files(&root.join("tests"), &mut scan_files);
    let app_entry = root.join("App.tsx");
    if app_entry.is_file() {
        scan_files.push(app_entry);
    }

    let mut violations = Vec::new();
    for file in scan_files {
        if !has_ext(&file, &["ts", "tsx"]) {
            continue;
        }
        let norm_file = normalize_path(&file);
        let Some(parent) = norm_file.parent() else {
            continue;
        };
        let content = fs::read_to_string(&file)
            .unwrap_or_else(|err| panic!("failed to read {}: {err}", rel(&root, &file)));
        for (line_no, spec) in extract_relative_module_specifiers(&content) {
            let resolved = normalize_path(&parent.join(&spec));
            for barrel in &barrel_dirs {
                if norm_file.starts_with(barrel) {
                    continue;
                }
                if !resolved.starts_with(barrel) || resolved == *barrel {
                    continue;
                }
                let inner = resolved.strip_prefix(barrel).unwrap_or(&resolved);
                let inner_str = inner.to_string_lossy();
                if inner_str == "index" || inner_str == "index.ts" {
                    continue;
                }
                violations.push(format!(
                    "  {}:{line_no}: import \"{spec}\" bypasses {}/index.ts",
                    rel(&root, &file),
                    rel(&root, barrel)
                ));
                break;
            }
        }
    }

    assert!(
        violations.is_empty(),
        "External imports bypassing a module's index.ts entry point:\n{}",
        violations.join("\n")
    );
}
