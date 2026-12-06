import type { FileSymbolSpan } from "../../search/types";
import { slugifyHeading } from "../preview-anchors/keys";
import { fuzzyScore } from "./symbol-nav";

export interface SymbolTreeNode {
  id: string;
  symbol: FileSymbolSpan;
  synthetic?: boolean;
  anchor?: string;
  children: SymbolTreeNode[];
}

export interface FlatSymbolTreeRow {
  id: string;
  node: SymbolTreeNode;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
  matched: boolean;
  parentId: string | null;
}

const CONTAINER_KINDS = new Set(["struct", "class", "interface", "enum", "module", "type", "container"]);

export function isMarkdownOutlinePath(path: string | null | undefined): boolean {
  if (!path) return false;
  const lower = path.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".mdx") || lower.endsWith(".mkd");
}

function cleanHeadingTitle(raw: string): { title: string; customAnchor?: string } {
  let text = raw.trim().replace(/\s+#+\s*$/, "").trim();
  let customAnchor: string | undefined;
  const idMatch = text.match(/\s*\{#([A-Za-z0-9_.:-]+)\}\s*$/);
  if (idMatch) {
    customAnchor = idMatch[1].toLowerCase();
    text = text.slice(0, idMatch.index).trim();
  }
  text = text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .trim();
  return { title: text, customAnchor };
}

/** Extracts hierarchical ATX headings from Markdown source text as `FileSymbolSpan` entries. */
export function extractMarkdownSymbols(text: string): FileSymbolSpan[] {
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  const found: Array<{ level: number; name: string; line: number; customAnchor?: string }> = [];
  let fenceChar = "";
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const fence = raw.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fence) {
      const marker = fence[1];
      if (!fenceChar) {
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && /^\s*$/.test(raw.slice(fence[0].length))) {
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }
    if (fenceChar) continue;

    const match = raw.match(/^\s{0,3}(#{1,6})[ \t]+(.+?)\s*$/);
    if (!match) continue;
    const level = match[1].length;
    const { title, customAnchor } = cleanHeadingTitle(match[2]);
    if (!title) continue;
    found.push({ level, name: title, line: i + 1, customAnchor });
  }

  const totalLines = lines.length;
  const spans: FileSymbolSpan[] = [];
  const stack: Array<{ level: number; name: string }> = [];

  for (let i = 0; i < found.length; i++) {
    const item = found[i];
    while (stack.length > 0 && stack[stack.length - 1].level >= item.level) {
      stack.pop();
    }
    let endLine = totalLines;
    for (let j = i + 1; j < found.length; j++) {
      if (found[j].level <= item.level) {
        endLine = Math.max(item.line, found[j].line - 1);
        break;
      }
    }
    const parent = stack.length > 0 ? stack[stack.length - 1].name : "";
    spans.push({
      name: item.name,
      kind: `h${item.level}`,
      line: item.line,
      defStartLine: item.line,
      defEndLine: endLine,
      container: parent,
    });
    stack.push({ level: item.level, name: item.name });
  }
  return spans;
}

function nodeSpan(sym: FileSymbolSpan): { start: number; end: number } {
  const start = Math.min(sym.defStartLine || sym.line, sym.line);
  const end = Math.max(sym.defEndLine || sym.line, sym.line);
  return { start, end };
}

function encloses(outer: FileSymbolSpan, inner: FileSymbolSpan): boolean {
  const o = nodeSpan(outer);
  const i = nodeSpan(inner);
  if (i.start < o.start || i.end > o.end) return false;
  if (o.start === i.start && o.end === i.end) {
    return outer.line < inner.line;
  }
  return true;
}

function headingLevel(kind: string): number {
  const m = kind.toLowerCase().match(/^h([1-6])$/);
  return m ? Number(m[1]) : 0;
}

function assignMarkdownAnchors(roots: SymbolTreeNode[]): void {
  const seen = new Map<string, number>();
  const visit = (list: SymbolTreeNode[]) => {
    for (const node of list) {
      if (headingLevel(node.symbol.kind) > 0) {
        const base = slugifyHeading(node.symbol.name);
        if (base) {
          const count = seen.get(base) ?? 0;
          seen.set(base, count + 1);
          node.anchor = count === 0 ? base : `${base}-${count}`;
        }
      }
      if (node.children.length > 0) visit(node.children);
    }
  };
  visit(roots);
}

/**
 * Builds a nested symbol tree from flat `FileSymbolSpan[]`, combining:
 * 1. Line-range containment (classes, nested functions, modules, Markdown headings)
 * 2. Container grouping (e.g. Rust `impl Foo` methods attached beneath `struct Foo`,
 *    or grouped under a synthetic container node when the type lives in another file).
 */
export function buildSymbolTree(symbols: readonly FileSymbolSpan[]): SymbolTreeNode[] {
  if (symbols.length === 0) return [];

  const sorted = [...symbols].sort((a, b) => {
    const sa = nodeSpan(a);
    const sb = nodeSpan(b);
    if (sa.start !== sb.start) return sa.start - sb.start;
    const spanDiff = (sb.end - sb.start) - (sa.end - sa.start);
    if (spanDiff !== 0) return spanDiff;
    const ha = headingLevel(a.kind);
    const hb = headingLevel(b.kind);
    if (ha !== hb) return ha - hb;
    return a.line - b.line;
  });

  const nodes: SymbolTreeNode[] = sorted.map((symbol, idx) => ({
    id: `sym:${symbol.line}:${symbol.kind}:${symbol.name}:${idx}`,
    symbol,
    children: [],
  }));

  // Pass 1: attach by enclosing line range.
  const roots: SymbolTreeNode[] = [];
  const stack: SymbolTreeNode[] = [];
  const attachedBySpan = new Set<SymbolTreeNode>();

  for (const node of nodes) {
    const nodeH = headingLevel(node.symbol.kind);
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const topH = headingLevel(top.symbol.kind);
      const canNest = nodeH > 0 && topH > 0
        ? topH < nodeH && encloses(top.symbol, node.symbol)
        : encloses(top.symbol, node.symbol);
      if (canNest) break;
      stack.pop();
    }
    if (stack.length > 0) {
      stack[stack.length - 1].children.push(node);
      attachedBySpan.add(node);
    } else {
      roots.push(node);
    }
    stack.push(node);
  }

  // Pass 2: group remaining top-level symbols that declare a `container`
  // (e.g. Rust `impl Type` methods or Go receiver methods) under their type declaration
  // or a synthetic container node.
  const containerLookup = new Map<string, SymbolTreeNode>();
  const registerContainers = (list: readonly SymbolTreeNode[]) => {
    for (const node of list) {
      const key = node.symbol.name;
      const existing = containerLookup.get(key);
      const isPreferred = CONTAINER_KINDS.has(node.symbol.kind.toLowerCase());
      if (!existing || (isPreferred && !CONTAINER_KINDS.has(existing.symbol.kind.toLowerCase()))) {
        containerLookup.set(key, node);
      }
      if (node.children.length > 0) registerContainers(node.children);
    }
  };
  registerContainers(roots);

  const syntheticContainers = new Map<string, SymbolTreeNode>();
  const finalRoots: SymbolTreeNode[] = [];

  for (const node of roots) {
    if (attachedBySpan.has(node)) continue;
    const containerName = node.symbol.container.trim();
    if (!containerName || headingLevel(node.symbol.kind) > 0) {
      finalRoots.push(node);
      continue;
    }

    const target = containerLookup.get(containerName);
    if (target && target !== node) {
      target.children.push(node);
      continue;
    }

    let synthetic = syntheticContainers.get(containerName);
    if (!synthetic) {
      const span = nodeSpan(node.symbol);
      synthetic = {
        id: `container:${containerName}:${span.start}`,
        synthetic: true,
        symbol: {
          name: containerName,
          kind: "container",
          line: node.symbol.line,
          defStartLine: span.start,
          defEndLine: span.end,
          container: "",
        },
        children: [],
      };
      syntheticContainers.set(containerName, synthetic);
      finalRoots.push(synthetic);
    } else {
      const span = nodeSpan(node.symbol);
      synthetic.symbol.defEndLine = Math.max(synthetic.symbol.defEndLine, span.end);
    }
    synthetic.children.push(node);
  }

  const sortChildren = (list: SymbolTreeNode[]) => {
    list.sort((a, b) => a.symbol.line - b.symbol.line);
    for (const node of list) {
      if (node.children.length > 0) sortChildren(node.children);
    }
  };
  sortChildren(finalRoots);
  assignMarkdownAnchors(finalRoots);
  return finalRoots;
}

export interface FilteredSymbolTree {
  roots: SymbolTreeNode[];
  matchedIds: ReadonlySet<string>;
}

/** Filters a symbol tree by fuzzy query while preserving ancestor context of matching nodes. */
export function filterSymbolTree(roots: readonly SymbolTreeNode[], rawQuery: string): FilteredSymbolTree {
  const q = rawQuery.trim();
  const matchedIds = new Set<string>();
  if (!q) return { roots: [...roots], matchedIds };

  const scoreNode = (node: SymbolTreeNode): number => {
    const sym = node.symbol;
    const nameScore = fuzzyScore(sym.name, q);
    const fullScore = sym.container ? fuzzyScore(`${sym.container}.${sym.name}`, q) - 20 : -1;
    return Math.max(nameScore, fullScore);
  };

  const walk = (list: readonly SymbolTreeNode[]): Array<{ node: SymbolTreeNode; score: number }> => {
    const out: Array<{ node: SymbolTreeNode; score: number }> = [];
    for (const node of list) {
      const selfScore = scoreNode(node);
      const childHits = walk(node.children);
      if (selfScore >= 0) matchedIds.add(node.id);
      if (selfScore >= 0 || childHits.length > 0) {
        const bestChildScore = childHits.length > 0 ? Math.max(...childHits.map((c) => c.score)) : -1;
        out.push({
          node: { ...node, children: childHits.map((c) => c.node) },
          score: Math.max(selfScore, bestChildScore),
        });
      }
    }
    out.sort((a, b) => b.score - a.score || a.node.symbol.line - b.node.symbol.line);
    return out;
  };

  return { roots: walk(roots).map((item) => item.node), matchedIds };
}

/** Flattens visible nodes of a symbol tree for virtualized or keyboard-navigable rendering. */
export function flattenSymbolTree(
  roots: readonly SymbolTreeNode[],
  collapsed: ReadonlySet<string>,
  options?: { forceExpandAll?: boolean; matchedIds?: ReadonlySet<string> },
): FlatSymbolTreeRow[] {
  const rows: FlatSymbolTreeRow[] = [];
  const forceExpand = !!options?.forceExpandAll;
  const matchedIds = options?.matchedIds;

  const walk = (list: readonly SymbolTreeNode[], depth: number, parentId: string | null) => {
    for (const node of list) {
      const hasChildren = node.children.length > 0;
      const expanded = hasChildren && (forceExpand || !collapsed.has(node.id));
      rows.push({
        id: node.id,
        node,
        depth,
        hasChildren,
        expanded,
        matched: !matchedIds || matchedIds.size === 0 || matchedIds.has(node.id),
        parentId,
      });
      if (expanded) walk(node.children, depth + 1, node.id);
    }
  };
  walk(roots, 0, null);
  return rows;
}

export function allParentSymbolIds(roots: readonly SymbolTreeNode[]): string[] {
  const out: string[] = [];
  const walk = (list: readonly SymbolTreeNode[]) => {
    for (const node of list) {
      if (node.children.length > 0) {
        out.push(node.id);
        walk(node.children);
      }
    }
  };
  walk(roots);
  return out;
}

/** Finds the innermost tree node enclosing 1-based `line1` (for active-symbol highlight). */
export function findActiveSymbolNodeId(roots: readonly SymbolTreeNode[], line1: number): string | null {
  let bestId: string | null = null;
  let bestSpan = Number.POSITIVE_INFINITY;
  let bestDepth = -1;

  const walk = (list: readonly SymbolTreeNode[], depth: number) => {
    for (const node of list) {
      if (!node.synthetic) {
        const { start, end } = nodeSpan(node.symbol);
        if (line1 >= start && line1 <= end) {
          const span = end - start;
          if (span < bestSpan || (span === bestSpan && depth > bestDepth)) {
            bestId = node.id;
            bestSpan = span;
            bestDepth = depth;
          }
        }
      }
      if (node.children.length > 0) walk(node.children, depth + 1);
    }
  };
  walk(roots, 0);
  return bestId;
}
