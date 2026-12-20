use std::{fs, path::PathBuf};

use super::{
    SymbolSearchOptions, Symbols, extract::extract_file, languages::SupportedLanguage,
    score::score_symbol, types::SymbolKind,
};

fn make_temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "termlevel-symbols-{label}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn all_language_queries_compile_and_extract_definitions() {
    for &lang in SupportedLanguage::ALL {
        let compiled = lang.compiled();
        assert!(
            !compiled.def_captures.is_empty(),
            "empty def captures for {lang:?}"
        );
    }

    // Rust
    let rust_src = r#"
pub struct SessionManager { id: u32 }
pub enum State { Idle, Running }
pub trait Transport { fn send(&self); }
pub const MAX_TABS: usize = 64;
impl SessionManager {
    pub fn open_session(&mut self) {}
}
pub fn boot_daemon() {}
"#;
    let rust_syms = extract_file(SupportedLanguage::Rust, rust_src);
    let names: Vec<(&str, SymbolKind, Option<&str>)> = rust_syms
        .iter()
        .map(|s| (s.name.as_str(), s.kind, s.container.as_deref()))
        .collect();
    assert!(names.contains(&("SessionManager", SymbolKind::Struct, None)));
    assert!(names.contains(&("State", SymbolKind::Enum, None)));
    assert!(names.contains(&("Transport", SymbolKind::Interface, None)));
    assert!(names.contains(&("MAX_TABS", SymbolKind::Constant, None)));
    assert!(names.contains(&("open_session", SymbolKind::Method, Some("SessionManager"))));
    assert!(names.contains(&("boot_daemon", SymbolKind::Function, None)));

    // TypeScript / TSX
    let tsx_src = r#"
export interface SearchProps { query: string; }
export type SearchScope = "all" | "symbols";
export const DEFAULT_LIMIT = 50;
export class SearchEngine {
  runQuery() {}
}
export function SearchWorkspace() {
  const helper = () => 1;
  return helper();
}
"#;
    let tsx_syms = extract_file(SupportedLanguage::Tsx, tsx_src);
    let ts_names: Vec<(&str, SymbolKind, Option<&str>)> = tsx_syms
        .iter()
        .map(|s| (s.name.as_str(), s.kind, s.container.as_deref()))
        .collect();
    assert!(ts_names.contains(&("SearchProps", SymbolKind::Interface, None)));
    assert!(ts_names.contains(&("SearchScope", SymbolKind::Type, None)));
    assert!(ts_names.contains(&("DEFAULT_LIMIT", SymbolKind::Constant, None)));
    assert!(ts_names.contains(&("SearchEngine", SymbolKind::Class, None)));
    assert!(ts_names.contains(&("runQuery", SymbolKind::Method, Some("SearchEngine"))));
    assert!(ts_names.contains(&("SearchWorkspace", SymbolKind::Function, None)));

    // Python
    let py_src = r#"
MAX_RETRIES = 3
class Worker:
    def execute(self):
        pass
def main():
    pass
"#;
    let py_syms = extract_file(SupportedLanguage::Python, py_src);
    let py_names: Vec<(&str, SymbolKind, Option<&str>)> = py_syms
        .iter()
        .map(|s| (s.name.as_str(), s.kind, s.container.as_deref()))
        .collect();
    assert!(py_names.contains(&("MAX_RETRIES", SymbolKind::Constant, None)));
    assert!(py_names.contains(&("Worker", SymbolKind::Class, None)));
    assert!(py_names.contains(&("execute", SymbolKind::Method, Some("Worker"))));
    assert!(py_names.contains(&("main", SymbolKind::Function, None)));

    // Go
    let go_src = r#"
package main
type Server struct{}
type Runner interface { Run() }
func (s *Server) Handle() {}
func StartServer() {}
"#;
    let go_syms = extract_file(SupportedLanguage::Go, go_src);
    let go_names: Vec<(&str, SymbolKind, Option<&str>)> = go_syms
        .iter()
        .map(|s| (s.name.as_str(), s.kind, s.container.as_deref()))
        .collect();
    assert!(go_names.contains(&("Server", SymbolKind::Struct, None)));
    assert!(go_names.contains(&("Runner", SymbolKind::Interface, None)));
    assert!(go_names.contains(&("Handle", SymbolKind::Method, Some("Server"))));
    assert!(go_names.contains(&("StartServer", SymbolKind::Function, None)));

    // C++
    let cpp_src = r#"
namespace core {
class Renderer {
public:
  void paint() {}
};
}
"#;
    let cpp_syms = extract_file(SupportedLanguage::Cpp, cpp_src);
    assert!(
        cpp_syms
            .iter()
            .any(|s| s.name == "core" && s.kind == SymbolKind::Module)
    );
    assert!(
        cpp_syms
            .iter()
            .any(|s| s.name == "Renderer" && s.kind == SymbolKind::Class)
    );
    assert!(
        cpp_syms
            .iter()
            .any(|s| s.name == "paint" && s.container.as_deref() == Some("Renderer"))
    );

    // Java
    let java_src = r#"
public interface Service {
  void start();
}
public class AppService implements Service {
  public void start() {}
}
"#;
    let java_syms = extract_file(SupportedLanguage::Java, java_src);
    assert!(
        java_syms
            .iter()
            .any(|s| s.name == "Service" && s.kind == SymbolKind::Interface)
    );
    assert!(
        java_syms
            .iter()
            .any(|s| s.name == "AppService" && s.kind == SymbolKind::Class)
    );
    assert!(
        java_syms
            .iter()
            .any(|s| s.name == "start" && s.container.as_deref() == Some("AppService"))
    );
}

#[test]
fn utf16_columns_handle_cjk_and_emoji_prefixes() {
    let src = "/* 中文 🚀 */ function greetUser() {}\n";
    let syms = extract_file(SupportedLanguage::TypeScript, src);
    let sym = syms.iter().find(|s| s.name == "greetUser").unwrap();
    assert_eq!(sym.line, 1);
    assert_eq!(sym.column, 22);
    assert_eq!(sym.end_column, 22 + "greetUser".len() as u32);
}

#[test]
fn fuzzy_symbol_scoring_prefers_exact_prefix_and_acronym() {
    let exact_sym = extract_file(SupportedLanguage::Rust, "fn search() {}")
        .pop()
        .unwrap();
    let camel_sym = extract_file(
        SupportedLanguage::TypeScript,
        "function SearchWorkspace() {}",
    )
    .pop()
    .unwrap();

    let (exact_score, exact_ranges) = score_symbol(&exact_sym, "src/a.rs", "search", &[]).unwrap();
    let (prefix_score, _) =
        score_symbol(&camel_sym, "ui/SearchWorkspace.tsx", "search", &[]).unwrap();
    assert!(exact_score > prefix_score);
    assert_eq!(exact_ranges.len(), 1);
    assert_eq!((exact_ranges[0].start, exact_ranges[0].end), (0, 6));

    let (acro_score, acro_ranges) =
        score_symbol(&camel_sym, "ui/SearchWorkspace.tsx", "sw", &[]).unwrap();
    assert!(acro_score >= 600);
    assert_eq!(acro_ranges.len(), 2);
    assert_eq!((acro_ranges[0].start, acro_ranges[0].end), (0, 1));
    assert_eq!((acro_ranges[1].start, acro_ranges[1].end), (6, 7));

    let unicode_sym = super::types::FileSymbol {
        name: "ÜberWidget".to_owned(),
        kind: SymbolKind::Struct,
        line: 1,
        def_start_line: 1,
        def_end_line: 1,
        column: 1,
        end_column: 11,
        container: None,
    };
    let (uni_score, uni_ranges) =
        score_symbol(&unicode_sym, "src/lib.rs", "über", &[]).expect("Unicode case-insensitive");
    assert!(uni_score >= 850);
    assert_eq!(
        uni_ranges,
        vec![crate::search::SearchRange { start: 0, end: 4 }]
    );
}

#[test]
fn stream_symbols_and_invalidate_file_refresh_warm_cache() {
    let dir = make_temp_dir("stream");
    let file_path = dir.join("lib.rs");
    fs::write(
        &file_path,
        "pub struct AlphaEngine {}\nimpl AlphaEngine { pub fn run_alpha(&self) {} }\n",
    )
    .unwrap();

    let root = dir.to_string_lossy().into_owned();
    let rt = crate::runtime::runtime();

    let collect_query = |q: &str| {
        let mut rx = Symbols::query_symbols_stream(
            root.clone(),
            q.to_owned(),
            SymbolSearchOptions::default(),
        );
        let mut last = None;
        rt.block_on(async {
            while let Some(item) = rx.recv().await {
                let chunk = item.unwrap();
                let done = chunk.done;
                last = Some(chunk);
                if done {
                    break;
                }
            }
        });
        last.expect("expected final chunk")
    };

    let initial = collect_query("alpha");
    assert_eq!(initial.matches.len(), 2);
    assert!(initial.matches.iter().any(|m| m.name == "AlphaEngine"));
    assert!(
        initial
            .matches
            .iter()
            .any(|m| m.name == "run_alpha" && m.container == "AlphaEngine")
    );

    // Edit file on disk and trigger single-file invalidation (as Files.save does).
    fs::write(&file_path, "pub fn beta_only() {}\n").unwrap();
    super::invalidate_file(&file_path);

    let after_beta = collect_query("beta");
    assert_eq!(after_beta.matches.len(), 1);
    assert_eq!(after_beta.matches[0].name, "beta_only");

    let after_alpha = collect_query("alpha");
    assert!(after_alpha.matches.is_empty());

    super::invalidate_cache(Some(&dir));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn file_symbols_returns_enclosing_line_ranges() {
    let dir = std::env::temp_dir().join(format!(
        "termlevel-file-symbols-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&dir).unwrap();
    let file_path = dir.join("sample.rs");
    fs::write(
        &file_path,
        "pub struct Widget {\n    id: u32,\n}\n\npub fn build_widget() -> Widget {\n    Widget { id: 1 }\n}\n",
    )
    .unwrap();

    let root = dir.to_string_lossy().into_owned();
    let rt = crate::runtime::runtime();
    let symbols = rt
        .block_on(Symbols::file_symbols(root.clone(), "sample.rs".to_owned()))
        .unwrap();

    let widget = symbols
        .iter()
        .find(|s| s.name == "Widget")
        .expect("Widget symbol");
    assert_eq!(widget.def_start_line, 1);
    assert_eq!(widget.def_end_line, 3);

    let builder = symbols
        .iter()
        .find(|s| s.name == "build_widget")
        .expect("build_widget symbol");
    assert_eq!(builder.def_start_line, 5);
    assert_eq!(builder.def_end_line, 7);

    // Traversal outside root must be rejected.
    assert!(
        rt.block_on(Symbols::file_symbols(root, "../outside.rs".to_owned()))
            .is_err()
    );
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn file_symbols_attaches_leading_attributes_decorators_and_doc_comments() {
    let dir = std::env::temp_dir().join(format!(
        "termlevel-file-symbols-ast-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&dir).unwrap();

    fs::write(
        dir.join("annotated.rs"),
        concat!(
            "//! Module doc stays detached.\n",
            "#[derive(Clone, Debug)]\n",
            "pub struct Repo;\n",
            "\n",
            "// Detached section comment.\n",
            "\n",
            "#[module]\n",
            "impl Repo {\n",
            "    /// Doc for start.\n",
            "    pub fn start() {}\n",
            "    const X: u32 = 1; // trailing comment\n",
            "    pub fn poll() {}\n",
            "}\n",
        ),
    )
    .unwrap();

    fs::write(
        dir.join("sample.ts"),
        concat!(
            "/** JSDoc for greet. */\n",
            "export function greet() {\n",
            "  return 1;\n",
            "}\n",
        ),
    )
    .unwrap();

    fs::write(
        dir.join("sample.py"),
        concat!("@staticmethod\n", "def run():\n", "    return 1\n",),
    )
    .unwrap();

    let root = dir.to_string_lossy().into_owned();
    let rt = crate::runtime::runtime();

    let rs = rt
        .block_on(Symbols::file_symbols(
            root.clone(),
            "annotated.rs".to_owned(),
        ))
        .unwrap();
    let repo = rs.iter().find(|s| s.name == "Repo").expect("Repo");
    assert_eq!(repo.def_start_line, 2, "must include #[derive] but not //!");
    assert_eq!(repo.line, 3);

    let start = rs.iter().find(|s| s.name == "start").expect("start");
    assert_eq!(start.def_start_line, 9, "must include leading /// doc");
    assert_eq!(start.line, 10);

    let poll = rs.iter().find(|s| s.name == "poll").expect("poll");
    assert_eq!(
        poll.def_start_line, 12,
        "must not pull trailing inline comment from previous statement"
    );

    let ts = rt
        .block_on(Symbols::file_symbols(root.clone(), "sample.ts".to_owned()))
        .unwrap();
    let greet = ts.iter().find(|s| s.name == "greet").expect("greet");
    assert_eq!(greet.def_start_line, 1, "must include JSDoc above export");
    assert_eq!(greet.line, 2);

    let py = rt
        .block_on(Symbols::file_symbols(root, "sample.py".to_owned()))
        .unwrap();
    let run = py.iter().find(|s| s.name == "run").expect("run");
    assert_eq!(run.def_start_line, 1, "must include @decorator");
    assert_eq!(run.line, 2);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn invalidate_cache_wakes_symbol_subscribers_without_hanging() {
    let dir = make_temp_dir("cancel-wake");
    fs::write(dir.join("a.rs"), "pub fn first_sym() {}\n").unwrap();
    let canonical = fs::canonicalize(&dir).unwrap();

    // Hold a dedicated 1-slot pool permit so the background index task stays queued.
    static BLOCKED_POOL: crate::admission::Pool = crate::admission::Pool::new(1);
    let rt = crate::runtime::runtime();
    rt.block_on(async {
        let _held = BLOCKED_POOL.acquire().await;
        let (session, mut rx) =
            super::index::get_or_start_session(canonical.clone(), false, false, &BLOCKED_POOL);

        // Invalidate while the background task is still queued on the pool.
        super::invalidate_cache(Some(&canonical));

        // Subscriber must wake immediately instead of hanging forever.
        tokio::time::timeout(std::time::Duration::from_secs(1), rx.changed())
            .await
            .expect("subscriber should wake on cancel")
            .expect("watch channel stays open");
        let (_, _, done, truncated, _) = session.read_since(0);
        assert!(done, "cancelled session must report done");
        assert!(truncated, "cancelled session must report truncated");
    });

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn invalidate_file_respects_hidden_and_ignored_cache_flags() {
    let dir = make_temp_dir("invalidate-visibility");
    fs::write(dir.join(".gitignore"), "ignored/\n").unwrap();
    fs::create_dir_all(dir.join("ignored")).unwrap();
    fs::write(dir.join("visible.rs"), "pub fn visible_fn() {}\n").unwrap();
    fs::write(dir.join(".hidden.rs"), "pub fn secret_hidden_fn() {}\n").unwrap();
    fs::write(
        dir.join("ignored/gen.rs"),
        "pub fn secret_ignored_fn() {}\n",
    )
    .unwrap();

    let root = dir.to_string_lossy().into_owned();
    let rt = crate::runtime::runtime();
    let collect = |q: &str| {
        let mut rx = Symbols::query_symbols_stream(
            root.clone(),
            q.to_owned(),
            SymbolSearchOptions::default(),
        );
        let mut last = None;
        rt.block_on(async {
            while let Some(item) = rx.recv().await {
                let chunk = item.unwrap();
                let done = chunk.done;
                last = Some(chunk);
                if done {
                    break;
                }
            }
        });
        last.expect("final chunk")
    };

    assert_eq!(collect("visible_fn").matches.len(), 1);
    assert!(collect("secret_").matches.is_empty());

    // Saving hidden or gitignored files must not leak them into the default cache.
    super::invalidate_file(&dir.join(".hidden.rs"));
    super::invalidate_file(&dir.join("ignored/gen.rs"));
    assert!(collect("secret_hidden_fn").matches.is_empty());
    assert!(collect("secret_ignored_fn").matches.is_empty());

    super::invalidate_cache(Some(&dir));
    let _ = fs::remove_dir_all(&dir);
}
