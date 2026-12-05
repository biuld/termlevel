//! Tree-sitter language registry and compiled definition queries (`tags.scm`
//! definition patterns plus lightweight language-specific supplements).

use std::{path::Path, sync::OnceLock};
use tree_sitter::{Language, Query};

use super::types::SymbolKind;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum SupportedLanguage {
    Rust,
    TypeScript,
    Tsx,
    JavaScript,
    Python,
    Go,
    C,
    Cpp,
    Java,
}

/// Coarse language family placeholder removed; `SupportedLanguage` maps file
/// extensions directly to compiled tree-sitter symbol definition queries.
pub(crate) struct CompiledLanguage {
    pub(crate) lang: SupportedLanguage,
    pub(crate) ts_language: Language,
    pub(crate) query: Query,
    pub(crate) name_capture: u32,
    pub(crate) def_captures: Vec<(u32, SymbolKind)>,
}

impl SupportedLanguage {
    #[cfg(test)]
    pub(crate) const ALL: &'static [Self] = &[
        Self::Rust,
        Self::TypeScript,
        Self::Tsx,
        Self::JavaScript,
        Self::Python,
        Self::Go,
        Self::C,
        Self::Cpp,
        Self::Java,
    ];

    pub(crate) fn from_path(path: &Path) -> Option<Self> {
        let ext = path.extension()?.to_str()?;
        Self::from_ext(ext)
    }

    pub(crate) fn from_ext(ext: &str) -> Option<Self> {
        match ext.to_ascii_lowercase().as_str() {
            "rs" => Some(Self::Rust),
            "ts" | "mts" | "cts" => Some(Self::TypeScript),
            "tsx" => Some(Self::Tsx),
            "js" | "mjs" | "cjs" | "jsx" => Some(Self::JavaScript),
            "py" | "pyi" => Some(Self::Python),
            "go" => Some(Self::Go),
            "c" | "h" => Some(Self::C),
            "cc" | "cpp" | "cxx" | "hpp" | "hh" | "hxx" => Some(Self::Cpp),
            "java" => Some(Self::Java),
            _ => None,
        }
    }

    pub(crate) fn compiled(self) -> &'static CompiledLanguage {
        match self {
            Self::Rust => {
                static CACHE: OnceLock<CompiledLanguage> = OnceLock::new();
                CACHE.get_or_init(|| compile(self, tree_sitter_rust::LANGUAGE.into(), RUST_QUERY))
            }
            Self::TypeScript => {
                static CACHE: OnceLock<CompiledLanguage> = OnceLock::new();
                CACHE.get_or_init(|| {
                    compile(
                        self,
                        tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
                        TS_QUERY,
                    )
                })
            }
            Self::Tsx => {
                static CACHE: OnceLock<CompiledLanguage> = OnceLock::new();
                CACHE.get_or_init(|| {
                    compile(self, tree_sitter_typescript::LANGUAGE_TSX.into(), TS_QUERY)
                })
            }
            Self::JavaScript => {
                static CACHE: OnceLock<CompiledLanguage> = OnceLock::new();
                CACHE.get_or_init(|| {
                    compile(self, tree_sitter_javascript::LANGUAGE.into(), JS_QUERY)
                })
            }
            Self::Python => {
                static CACHE: OnceLock<CompiledLanguage> = OnceLock::new();
                CACHE.get_or_init(|| {
                    compile(self, tree_sitter_python::LANGUAGE.into(), PYTHON_QUERY)
                })
            }
            Self::Go => {
                static CACHE: OnceLock<CompiledLanguage> = OnceLock::new();
                CACHE.get_or_init(|| compile(self, tree_sitter_go::LANGUAGE.into(), GO_QUERY))
            }
            Self::C => {
                static CACHE: OnceLock<CompiledLanguage> = OnceLock::new();
                CACHE.get_or_init(|| compile(self, tree_sitter_c::LANGUAGE.into(), C_QUERY))
            }
            Self::Cpp => {
                static CACHE: OnceLock<CompiledLanguage> = OnceLock::new();
                CACHE.get_or_init(|| compile(self, tree_sitter_cpp::LANGUAGE.into(), CPP_QUERY))
            }
            Self::Java => {
                static CACHE: OnceLock<CompiledLanguage> = OnceLock::new();
                CACHE.get_or_init(|| compile(self, tree_sitter_java::LANGUAGE.into(), JAVA_QUERY))
            }
        }
    }
}

fn compile(lang: SupportedLanguage, ts_language: Language, source: &str) -> CompiledLanguage {
    let query = Query::new(&ts_language, source)
        .unwrap_or_else(|err| panic!("Invalid tree-sitter symbol query for {lang:?}: {err}"));
    let mut name_capture = None;
    let mut def_captures = Vec::new();
    for (index, capture) in query.capture_names().iter().enumerate() {
        let idx = index as u32;
        if *capture == "name" {
            name_capture = Some(idx);
        } else if let Some(kind) = capture_to_kind(capture) {
            def_captures.push((idx, kind));
        }
    }
    let name_capture = name_capture
        .unwrap_or_else(|| panic!("Missing @name capture in symbol query for {lang:?}"));
    CompiledLanguage {
        lang,
        ts_language,
        query,
        name_capture,
        def_captures,
    }
}

fn capture_to_kind(name: &str) -> Option<SymbolKind> {
    match name {
        "definition.function" => Some(SymbolKind::Function),
        "definition.method" => Some(SymbolKind::Method),
        "definition.class" => Some(SymbolKind::Class),
        "definition.struct" => Some(SymbolKind::Struct),
        "definition.enum" => Some(SymbolKind::Enum),
        "definition.interface" => Some(SymbolKind::Interface),
        "definition.type" => Some(SymbolKind::Type),
        "definition.module" => Some(SymbolKind::Module),
        "definition.constant" => Some(SymbolKind::Constant),
        "definition.macro" => Some(SymbolKind::Macro),
        _ => None,
    }
}

const RUST_QUERY: &str = r#"
(struct_item name: (type_identifier) @name) @definition.struct
(enum_item name: (type_identifier) @name) @definition.enum
(union_item name: (type_identifier) @name) @definition.struct
(type_item name: (type_identifier) @name) @definition.type
(trait_item name: (type_identifier) @name) @definition.interface
(mod_item name: (identifier) @name) @definition.module
(macro_definition name: (identifier) @name) @definition.macro
(const_item name: (identifier) @name) @definition.constant
(static_item name: (identifier) @name) @definition.constant
(declaration_list (function_item name: (identifier) @name) @definition.method)
(declaration_list (function_signature_item name: (identifier) @name) @definition.method)
(function_item name: (identifier) @name) @definition.function
"#;

const TS_QUERY: &str = r#"
(function_declaration name: (identifier) @name) @definition.function
(generator_function_declaration name: (identifier) @name) @definition.function
(function_signature name: (identifier) @name) @definition.function
(method_definition name: (property_identifier) @name (#not-eq? @name "constructor")) @definition.method
(method_signature name: (property_identifier) @name) @definition.method
(abstract_method_signature name: (property_identifier) @name) @definition.method
(class_declaration name: (type_identifier) @name) @definition.class
(abstract_class_declaration name: (type_identifier) @name) @definition.class
(interface_declaration name: (type_identifier) @name) @definition.interface
(type_alias_declaration name: (type_identifier) @name) @definition.type
(enum_declaration name: (identifier) @name) @definition.enum
(internal_module name: (_) @name) @definition.module
(lexical_declaration
  (variable_declarator
    name: (identifier) @name
    value: [(arrow_function) (function_expression)]) @definition.function)
(variable_declaration
  (variable_declarator
    name: (identifier) @name
    value: [(arrow_function) (function_expression)]) @definition.function)
(export_statement
  declaration: (lexical_declaration
    (variable_declarator name: (identifier) @name) @definition.constant))
(program
  (lexical_declaration
    (variable_declarator name: (identifier) @name) @definition.constant))
"#;

const JS_QUERY: &str = r#"
(function_declaration name: (identifier) @name) @definition.function
(generator_function_declaration name: (identifier) @name) @definition.function
(method_definition name: (property_identifier) @name (#not-eq? @name "constructor")) @definition.method
(class_declaration name: (identifier) @name) @definition.class
(lexical_declaration
  (variable_declarator
    name: (identifier) @name
    value: [(arrow_function) (function_expression)]) @definition.function)
(variable_declaration
  (variable_declarator
    name: (identifier) @name
    value: [(arrow_function) (function_expression)]) @definition.function)
(export_statement
  declaration: (lexical_declaration
    (variable_declarator name: (identifier) @name) @definition.constant))
(program
  (lexical_declaration
    (variable_declarator name: (identifier) @name) @definition.constant))
"#;

const PYTHON_QUERY: &str = r#"
(class_definition name: (identifier) @name) @definition.class
(function_definition name: (identifier) @name) @definition.function
(module (expression_statement (assignment left: (identifier) @name) @definition.constant))
"#;

const GO_QUERY: &str = r#"
(function_declaration name: (identifier) @name) @definition.function
(method_declaration name: (field_identifier) @name) @definition.method
(type_spec name: (type_identifier) @name type: (struct_type)) @definition.struct
(type_spec name: (type_identifier) @name type: (interface_type)) @definition.interface
(type_spec name: (type_identifier) @name) @definition.type
(const_declaration (const_spec name: (identifier) @name) @definition.constant)
(source_file (var_declaration (var_spec name: (identifier) @name) @definition.constant))
"#;

const C_QUERY: &str = r#"
(struct_specifier name: (type_identifier) @name body: (_)) @definition.struct
(union_specifier name: (type_identifier) @name body: (_)) @definition.struct
(enum_specifier name: (type_identifier) @name body: (_)) @definition.enum
(type_definition declarator: (type_identifier) @name) @definition.type
(function_definition declarator: (function_declarator declarator: (identifier) @name)) @definition.function
(function_definition declarator: (pointer_declarator declarator: (function_declarator declarator: (identifier) @name))) @definition.function
(preproc_def name: (identifier) @name) @definition.macro
(preproc_function_def name: (identifier) @name) @definition.macro
"#;

const CPP_QUERY: &str = r#"
(class_specifier name: (type_identifier) @name body: (_)) @definition.class
(struct_specifier name: (type_identifier) @name body: (_)) @definition.struct
(union_specifier name: (type_identifier) @name body: (_)) @definition.struct
(enum_specifier name: (type_identifier) @name body: (_)) @definition.enum
(namespace_definition name: (namespace_identifier) @name) @definition.module
(type_definition declarator: (type_identifier) @name) @definition.type
(alias_declaration name: (type_identifier) @name) @definition.type
(function_definition declarator: (function_declarator declarator: (identifier) @name)) @definition.function
(function_definition declarator: (function_declarator declarator: (field_identifier) @name)) @definition.method
(function_definition declarator: (function_declarator declarator: (qualified_identifier name: (identifier) @name))) @definition.method
(preproc_def name: (identifier) @name) @definition.macro
(preproc_function_def name: (identifier) @name) @definition.macro
"#;

const JAVA_QUERY: &str = r#"
(class_declaration name: (identifier) @name) @definition.class
(interface_declaration name: (identifier) @name) @definition.interface
(enum_declaration name: (identifier) @name) @definition.enum
(record_declaration name: (identifier) @name) @definition.class
(method_declaration name: (identifier) @name) @definition.method
"#;
