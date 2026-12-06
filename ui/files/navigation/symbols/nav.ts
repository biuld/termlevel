import type { EditorRange } from "nsh/base";
import type { FileSymbolSpan, SymbolMatch } from "../../../search/types";
import { pathDirname } from "../../../shared/format";

export interface DefinitionCandidate {
  name: string;
  kind: string;
  path: string;
  line: number;
  column: number;
  container: string;
  sameFile: boolean;
}

const SKIP_WORDS = new Set([
  "if", "else", "for", "while", "do", "switch", "case", "default", "break", "continue",
  "return", "const", "let", "var", "function", "class", "interface", "type", "enum",
  "struct", "trait", "impl", "pub", "fn", "mod", "use", "match", "async", "await",
  "import", "export", "from", "as", "new", "this", "self", "super", "true", "false",
  "null", "undefined", "void", "string", "number", "boolean", "any", "unknown", "never",
  "def", "pass", "None", "True", "False", "package", "func", "go", "defer", "chan",
]);

export type SymbolBadgeTone =
  | "primary"
  | "group-orange"
  | "group-cyan"
  | "group-purple"
  | "group-green"
  | "group-pink"
  | "muted-foreground";

export function symbolKindBadge(kind: string): { short: string; tone: SymbolBadgeTone } {
  switch (kind.toLowerCase()) {
    case "function": return { short: "fn", tone: "primary" };
    case "method": return { short: "m", tone: "primary" };
    case "class": return { short: "C", tone: "group-orange" };
    case "struct": return { short: "S", tone: "group-orange" };
    case "interface": return { short: "I", tone: "group-cyan" };
    case "enum": return { short: "E", tone: "group-purple" };
    case "type": return { short: "T", tone: "group-cyan" };
    case "module": return { short: "mod", tone: "group-green" };
    case "constant": return { short: "const", tone: "muted-foreground" };
    case "macro": return { short: "mac", tone: "group-pink" };
    case "container": return { short: "impl", tone: "group-orange" };
    case "h1": return { short: "H1", tone: "primary" };
    case "h2": return { short: "H2", tone: "group-cyan" };
    case "h3": return { short: "H3", tone: "group-green" };
    case "h4": return { short: "H4", tone: "group-purple" };
    case "h5": return { short: "H5", tone: "muted-foreground" };
    case "h6": return { short: "H6", tone: "muted-foreground" };
    default: return { short: "sym", tone: "muted-foreground" };
  }
}

/** Finds the innermost tree-sitter symbol enclosing 1-based `line1`. */
export function enclosingSymbolAtLine(
  symbols: readonly FileSymbolSpan[],
  line1: number,
): FileSymbolSpan | null {
  let best: FileSymbolSpan | null = null;
  let bestSpan = Number.POSITIVE_INFINITY;
  for (const sym of symbols) {
    const start = Math.min(sym.defStartLine, sym.line);
    const end = Math.max(sym.defEndLine, sym.line);
    if (line1 < start || line1 > end) continue;
    const span = end - start;
    if (span < bestSpan || (span === bestSpan && sym.line > (best?.line ?? 0))) {
      best = sym;
      bestSpan = span;
    }
  }
  return best;
}

export function fuzzyScore(haystack: string, needle: string): number {
  const h = haystack.toLowerCase();
  const n = needle.toLowerCase();
  if (h === n) return 400;
  if (h.startsWith(n)) return 300 - (h.length - n.length);
  const idx = h.indexOf(n);
  if (idx >= 0) return 200 - idx;
  let hi = 0;
  let streak = 0;
  let score = 100;
  for (let ni = 0; ni < n.length; ni++) {
    const found = h.indexOf(n[ni], hi);
    if (found < 0) return -1;
    if (found === hi) streak++;
    else streak = 0;
    score += streak * 4 - (found - hi);
    hi = found + 1;
  }
  return score;
}

/** Filters and ranks `FileSymbolSpan` entries for the `⌘⇧O` outline picker. */
export function filterFileSymbols(symbols: readonly FileSymbolSpan[], rawQuery: string): FileSymbolSpan[] {
  const q = rawQuery.trim();
  if (!q) return [...symbols].sort((a, b) => a.line - b.line);
  const scored: Array<{ sym: FileSymbolSpan; score: number }> = [];
  for (const sym of symbols) {
    const nameScore = fuzzyScore(sym.name, q);
    const fullScore = sym.container ? fuzzyScore(`${sym.container}.${sym.name}`, q) - 20 : -1;
    const best = Math.max(nameScore, fullScore);
    if (best >= 0) scored.push({ sym, score: best });
  }
  scored.sort((a, b) => b.score - a.score || a.sym.line - b.sym.line);
  return scored.map((item) => item.sym);
}

/** Extracts the identifier inside `range` from LF-normalized buffer text. */
export function extractWordAtRange(text: string, range: EditorRange): string {
  if (range.start.line !== range.end.line) return "";
  const lines = text.split("\n");
  const line = lines[range.start.line];
  if (!line) return "";
  const raw = line.slice(Math.max(0, range.start.column), Math.min(line.length, range.end.column)).trim();
  if (!raw || raw.length < 2 || raw.length > 120) return "";
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(raw)) return "";
  if (SKIP_WORDS.has(raw)) return "";
  return raw;
}

/**
 * Ranks definition candidates for `word` across local file symbols and workspace
 * tree-sitter symbol matches, skipping the cursor's own declaration line.
 */
export function resolveDefinitions(
  word: string,
  currentPath: string,
  currentLine1: number,
  localSymbols: readonly FileSymbolSpan[],
  workspaceMatches: readonly SymbolMatch[],
): DefinitionCandidate[] {
  if (!word) return [];
  const seen = new Set<string>();
  const out: DefinitionCandidate[] = [];
  const currentDir = pathDirname(currentPath);

  const push = (cand: DefinitionCandidate) => {
    const key = `${cand.path}\0${cand.line}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(cand);
  };

  for (const sym of localSymbols) {
    if (sym.name !== word) continue;
    if (sym.line === currentLine1) continue;
    push({
      name: sym.name,
      kind: sym.kind,
      path: currentPath,
      line: sym.line,
      column: 1,
      container: sym.container,
      sameFile: true,
    });
  }

  for (const hit of workspaceMatches) {
    if (hit.name !== word) continue;
    if (hit.path === currentPath && hit.line === currentLine1) continue;
    push({
      name: hit.name,
      kind: hit.kind,
      path: hit.path,
      line: hit.line,
      column: Math.max(1, hit.column || 1),
      container: hit.container,
      sameFile: hit.path === currentPath,
    });
  }

  out.sort((a, b) => {
    if (a.sameFile !== b.sameFile) return a.sameFile ? -1 : 1;
    const aSameDir = pathDirname(a.path) === currentDir ? 1 : 0;
    const bSameDir = pathDirname(b.path) === currentDir ? 1 : 0;
    if (aSameDir !== bSameDir) return bSameDir - aSameDir;
    return a.path.length - b.path.length || a.path.localeCompare(b.path) || a.line - b.line;
  });
  return out;
}
