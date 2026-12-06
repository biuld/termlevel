//! Single-file AST symbol definition and lightweight import extractor.

use std::{cell::RefCell, collections::HashMap};
use streaming_iterator::StreamingIterator;
use tree_sitter::{Node, Parser, QueryCursor};

use super::{
    languages::{CompiledLanguage, SupportedLanguage},
    types::{FileSymbol, SymbolKind},
};

/// Upper bound on symbols retained per single file so generated/minified files
/// cannot blow up memory budgets.
const MAX_SYMBOLS_PER_FILE: usize = 2_000;

thread_local! {
    static TLS_PARSER: RefCell<Parser> = RefCell::new(Parser::new());
}

/// Parse `source` with the tree-sitter grammar for `lang` and extract symbol
/// definitions with container names and UTF-16 columns.
pub(crate) fn extract_file(lang: SupportedLanguage, source: &str) -> Vec<FileSymbol> {
    if source.is_empty() {
        return Vec::new();
    }
    let compiled = lang.compiled();
    let tree = TLS_PARSER.with(|cell| {
        let mut parser = cell.borrow_mut();
        if parser.set_language(&compiled.ts_language).is_err() {
            return None;
        }
        parser.parse(source, None)
    });
    let Some(tree) = tree else {
        return Vec::new();
    };

    let bytes = source.as_bytes();
    let line_starts = compute_line_starts(bytes);
    let mut cursor = QueryCursor::new();
    let mut matches = cursor.matches(&compiled.query, tree.root_node(), bytes);
    let mut best_by_span: HashMap<(usize, usize), (SymbolKind, Node<'_>, Node<'_>)> =
        HashMap::new();

    while let Some(m) = matches.next() {
        let mut name_node = None;
        let mut def_node = None;
        let mut kind = None;
        for cap in m.captures() {
            if cap.index == compiled.name_capture {
                name_node = Some(cap.node);
            } else if let Some((_, k)) = compiled
                .def_captures
                .iter()
                .find(|(idx, _)| *idx == cap.index)
            {
                def_node = Some(cap.node);
                kind = Some(*k);
            }
        }
        let (Some(name_node), Some(def_node), Some(mut kind)) = (name_node, def_node, kind) else {
            continue;
        };
        let key = (name_node.start_byte(), name_node.end_byte());
        if key.0 >= key.1 {
            continue;
        }
        // Upgrade Python functions inside a class body to Method.
        if lang == SupportedLanguage::Python
            && kind == SymbolKind::Function
            && has_ancestor_kind(def_node, "class_definition")
        {
            kind = SymbolKind::Method;
        }
        // Skip noisy local variables that leaked into non-top-level constants.
        if kind == SymbolKind::Constant
            && matches!(
                lang,
                SupportedLanguage::TypeScript
                    | SupportedLanguage::Tsx
                    | SupportedLanguage::JavaScript
            )
            && !is_top_level_js_const(def_node)
        {
            continue;
        }

        match best_by_span.get(&key) {
            Some((existing, _, _)) if existing.specificity() >= kind.specificity() => {}
            _ => {
                best_by_span.insert(key, (kind, name_node, def_node));
            }
        }
    }

    let mut items: Vec<(usize, FileSymbol)> = Vec::with_capacity(best_by_span.len());
    for ((start_byte, end_byte), (kind, name_node, def_node)) in best_by_span {
        let Ok(raw_name) = std::str::from_utf8(&bytes[start_byte..end_byte]) else {
            continue;
        };
        let name = raw_name.trim();
        if name.is_empty() || name.len() > 200 || name.contains('\n') {
            continue;
        }
        let start_pos = name_node.start_position();
        let line_idx = start_pos.row;
        let line_str = line_slice(source, &line_starts, line_idx);
        let line_start_byte = line_starts.get(line_idx).copied().unwrap_or(0);
        let rel_start = start_byte.saturating_sub(line_start_byte);
        let rel_end = end_byte.saturating_sub(line_start_byte);
        let column = utf16_col(line_str, rel_start) + 1;
        let end_column = utf16_col(line_str, rel_end) + 1;
        let def_start_line = (effective_def_start_row(lang, def_node, bytes) as u32) + 1;
        let def_end_line = ((def_node.end_position().row as u32) + 1).max(def_start_line);
        let container = resolve_container(compiled, def_node, bytes);
        items.push((
            start_byte,
            FileSymbol {
                name: name.to_owned(),
                kind,
                line: (line_idx as u32) + 1,
                def_start_line,
                def_end_line,
                column,
                end_column,
                container,
            },
        ));
    }

    items.sort_unstable_by_key(|(start, _)| *start);
    items.truncate(MAX_SYMBOLS_PER_FILE);
    items.into_iter().map(|(_, sym)| sym).collect()
}

/// Walks up enclosing AST wrappers (`export_statement`, `decorated_definition`,
/// `template_declaration`) and contiguous preceding sibling attributes,
/// decorators, and doc/leading comments so symbol spans and CodeLens blocks
/// stay above the full annotated declaration instead of splitting attributes
/// or doc comments from their item.
fn effective_def_start_row(lang: SupportedLanguage, def_node: Node<'_>, bytes: &[u8]) -> usize {
    let mut anchor = def_node;
    match lang {
        SupportedLanguage::TypeScript | SupportedLanguage::Tsx | SupportedLanguage::JavaScript => {
            while let Some(parent) = anchor.parent() {
                if matches!(
                    parent.kind(),
                    "lexical_declaration" | "variable_declaration" | "export_statement"
                ) {
                    anchor = parent;
                } else {
                    break;
                }
            }
        }
        SupportedLanguage::Python => {
            if let Some(parent) = anchor.parent()
                && parent.kind() == "decorated_definition"
            {
                anchor = parent;
            }
        }
        SupportedLanguage::C | SupportedLanguage::Cpp => {
            if let Some(parent) = anchor.parent()
                && parent.kind() == "template_declaration"
            {
                anchor = parent;
            }
        }
        SupportedLanguage::Rust | SupportedLanguage::Go | SupportedLanguage::Java => {}
    }

    let mut cur_start_row = anchor.start_position().row;
    let mut cursor = anchor;
    while let Some(prev) = cursor.prev_sibling() {
        let prev_end_row = prev.end_position().row;
        if prev_end_row + 1 < cur_start_row {
            break;
        }
        if !is_attached_leading_node(lang, prev, bytes) {
            break;
        }
        cur_start_row = prev.start_position().row;
        cursor = prev;
    }
    cur_start_row
}

fn is_trailing_inline_comment(node: Node<'_>) -> bool {
    node.prev_sibling()
        .is_some_and(|prev| prev.end_position().row == node.start_position().row)
}

fn is_attached_leading_node(lang: SupportedLanguage, node: Node<'_>, bytes: &[u8]) -> bool {
    let kind = node.kind();
    match kind {
        "attribute_item" | "decorator" | "annotation" | "marker_annotation" | "attribute" => {
            return true;
        }
        "comment" | "line_comment" | "block_comment" => {}
        _ => return false,
    }
    if is_trailing_inline_comment(node) {
        return false;
    }
    let Ok(raw) = std::str::from_utf8(&bytes[node.start_byte()..node.end_byte()]) else {
        return false;
    };
    let trimmed = raw.trim_start();
    // Never pull file/module inner doc comments or shebangs onto a following symbol.
    if trimmed.starts_with("#!") {
        return false;
    }
    if lang == SupportedLanguage::Rust && (trimmed.starts_with("//!") || trimmed.starts_with("/*!"))
    {
        return false;
    }
    true
}

fn is_top_level_js_const(node: Node<'_>) -> bool {
    let mut cur = node.parent();
    while let Some(parent) = cur {
        match parent.kind() {
            "program" => return true,
            "lexical_declaration" | "variable_declaration" | "export_statement" => {
                cur = parent.parent();
            }
            _ => return false,
        }
    }
    false
}

fn has_ancestor_kind(node: Node<'_>, target: &str) -> bool {
    let mut cur = node.parent();
    while let Some(parent) = cur {
        if parent.kind() == target {
            return true;
        }
        cur = parent.parent();
    }
    false
}

fn resolve_container(
    compiled: &CompiledLanguage,
    def_node: Node<'_>,
    bytes: &[u8],
) -> Option<String> {
    // Go methods carry their receiver type directly on `method_declaration`.
    if compiled.lang == SupportedLanguage::Go
        && def_node.kind() == "method_declaration"
        && let Some(receiver) = def_node.child_by_field_name("receiver")
    {
        return find_first_descendant_text(receiver, "type_identifier", bytes);
    }
    // C++ out-of-line qualified methods (`Foo::bar`) carry scope in `qualified_identifier`.
    if compiled.lang == SupportedLanguage::Cpp
        && let Some(scope) = find_cpp_qualified_scope(def_node, bytes)
    {
        return Some(scope);
    }

    let mut cur = def_node.parent();
    while let Some(parent) = cur {
        match parent.kind() {
            "impl_item" => {
                if let Some(ty) = parent.child_by_field_name("type")
                    && let Some(name) = short_type_name(ty, bytes)
                {
                    return Some(name);
                }
            }
            "trait_item"
            | "mod_item"
            | "class_declaration"
            | "abstract_class_declaration"
            | "class_definition"
            | "class_specifier"
            | "struct_specifier"
            | "interface_declaration"
            | "enum_declaration"
            | "record_declaration"
            | "namespace_definition"
            | "internal_module" => {
                if let Some(name_node) = parent.child_by_field_name("name")
                    && let Ok(text) = name_node.utf8_text(bytes)
                {
                    let trimmed = text.trim();
                    if !trimmed.is_empty() {
                        return Some(trimmed.to_owned());
                    }
                }
            }
            _ => {}
        }
        cur = parent.parent();
    }
    None
}

fn find_cpp_qualified_scope(node: Node<'_>, bytes: &[u8]) -> Option<String> {
    let declarator = node.child_by_field_name("declarator")?;
    let inner = declarator.child_by_field_name("declarator")?;
    if inner.kind() == "qualified_identifier" {
        let scope = inner.child_by_field_name("scope")?;
        let text = scope.utf8_text(bytes).ok()?.trim();
        if !text.is_empty() {
            return Some(text.to_owned());
        }
    }
    None
}

fn short_type_name(node: Node<'_>, bytes: &[u8]) -> Option<String> {
    if node.kind() == "generic_type"
        && let Some(inner) = node.child_by_field_name("type")
    {
        return short_type_name(inner, bytes);
    }
    if node.kind() == "scoped_type_identifier"
        && let Some(name) = node.child_by_field_name("name")
    {
        return name.utf8_text(bytes).ok().map(|s| s.trim().to_owned());
    }
    let text = node.utf8_text(bytes).ok()?.trim();
    if text.is_empty() || text.len() > 80 {
        return None;
    }
    Some(text.to_owned())
}

fn find_first_descendant_text(node: Node<'_>, target_kind: &str, bytes: &[u8]) -> Option<String> {
    if node.kind() == target_kind {
        return node.utf8_text(bytes).ok().map(|s| s.trim().to_owned());
    }
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        if let Some(found) = find_first_descendant_text(child, target_kind, bytes) {
            return Some(found);
        }
    }
    None
}

fn compute_line_starts(bytes: &[u8]) -> Vec<usize> {
    let mut starts = vec![0];
    for (idx, &b) in bytes.iter().enumerate() {
        if b == b'\n' {
            starts.push(idx + 1);
        }
    }
    starts
}

fn line_slice<'a>(source: &'a str, line_starts: &[usize], row: usize) -> &'a str {
    let start = line_starts.get(row).copied().unwrap_or(source.len());
    let end = line_starts
        .get(row + 1)
        .copied()
        .unwrap_or(source.len())
        .min(source.len());
    source
        .get(start..end)
        .unwrap_or("")
        .trim_end_matches(['\r', '\n'])
}

/// Convert a UTF-8 byte offset within `line` into a 0-based UTF-16 code unit offset.
pub(crate) fn utf16_col(line: &str, byte_offset: usize) -> u32 {
    let clamped = byte_offset.min(line.len());
    if line.is_ascii() {
        return clamped as u32;
    }
    let mut safe = clamped;
    while safe > 0 && !line.is_char_boundary(safe) {
        safe -= 1;
    }
    line[..safe].encode_utf16().count() as u32
}
