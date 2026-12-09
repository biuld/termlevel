import { BEST_ACTION_SCORE } from "./actions";
import type {
  OutputMatch, PathMatch, RecentFileHit, SearchActionMatch, SearchHistoryEntry,
  SearchMatch, SearchScopeTab, SymbolMatch, TerminalHit,
} from "./types";
import { groupBy, previewRows, type Row } from "./rows";

const ALL_SECTION_LIMIT = 4;
const EMPTY_RECENT_TERMINALS = 5;
const EMPTY_RECENT_FILES = 5;
const EMPTY_RECENT_SEARCHES = 4;
const EMPTY_SCOPE_SEARCHES = 10;
/** Basename exact/stem-exact (>= 960) or strong prefix (>= 820) qualifies as Best Match. */
const BEST_PATH_SCORE = 820;
/** Exact/near-exact symbol match qualifies as Best Match when no terminal/path promoted. */
const BEST_SYMBOL_SCORE = 900;
/** Quality floor for File/Folder hits shown inside the mixed `All` tab. */
const ALL_PATH_QUALITY_FLOOR = 1;

export interface AggregateInput {
  scope: SearchScopeTab;
  query: string;
  scopeLabel: string;
  hasFileSearch: boolean;
  hasPathSearch: boolean;
  hasSymbolSearch?: boolean;
  hasOutput: boolean;
  hasActions?: boolean;
  actionPrefixActive?: boolean;
  textSkippedShort: boolean;
  terminals: readonly TerminalHit[];
  recentFiles: readonly RecentFileHit[];
  history?: readonly SearchHistoryEntry[];
  actionHits?: readonly SearchActionMatch[];
  pathHits: readonly PathMatch[];
  pathPending: boolean;
  pathError: string;
  pathTruncated?: boolean;
  pathTimedOut?: boolean;
  pathScanned?: number;
  symbolHits?: readonly SymbolMatch[];
  symbolPending?: boolean;
  symbolError?: string;
  symbolTruncated?: boolean;
  symbolTimedOut?: boolean;
  symbolScanned?: number;
  hasNarrowerScope?: boolean;
  textHits: readonly SearchMatch[];
  textPending: boolean;
  textError: string;
  outputHits: ReadonlyArray<{ hit: OutputMatch; terminal: TerminalHit }>;
  outputPending: boolean;
  outputError: string;
  outputPartial: boolean;
}

export interface AggregateOutput {
  rows: Row[];
  bestMatchId: string | null;
}

/**
 * Builds the flat virtualized row model for both the redesigned `All` tab
 * (empty-state recents, Best Match promotion, quality-gated sections) and
 * single-category tabs (`Terminals`, `Files`, `Text`, `Output`).
 */
export function buildSearchRows(input: AggregateInput): AggregateOutput {
  const typed = input.query.trim();
  const needle = typed.toLowerCase();
  const all: Row[] = [];
  let bestMatchId: string | null = null;

  const pushHeader = (
    id: string,
    label: string,
    note: string,
    actionScope?: Exclude<SearchScopeTab, "all">,
    actionLabel?: string,
    headerAction?: "clear-history",
  ) => {
    all.push({ kind: "header", id, label, note, actionScope, actionLabel, headerAction });
  };
  const pushMore = (scope: Exclude<SearchScopeTab, "all">, label: string) => {
    all.push({ kind: "more", id: `more:${scope}`, scope, label });
  };

  const actionHits = input.actionHits ?? [];
  const history = input.history ?? [];

  const pushHistorySection = (limit: number, preferScope?: SearchScopeTab) => {
    if (history.length === 0) return;
    const ordered = preferScope && preferScope !== "all"
      ? [
        ...history.filter((entry) => entry.scope === preferScope),
        ...history.filter((entry) => entry.scope !== preferScope),
      ]
      : history;
    const shown = ordered.slice(0, limit);
    if (shown.length === 0) return;
    pushHeader("history", "Recent searches", String(shown.length), undefined, "Clear", "clear-history");
    for (let index = 0; index < shown.length; index++) {
      const entry = shown[index];
      all.push({ kind: "history", id: `history:${entry.scope}:${entry.query}`, entry, index });
    }
  };

  // --- Dedicated `Actions` tab or `>` command palette shorthand ---
  if (input.scope === "actions" || (input.scope === "all" && input.actionPrefixActive && input.hasActions)) {
    if (actionHits.length > 0) {
      pushHeader("actions", "Actions", String(actionHits.length));
      for (let index = 0; index < actionHits.length; index++) {
        const match = actionHits[index];
        all.push({ kind: "action", id: `action:${match.action.id}`, match, index });
      }
    }
    return { rows: all, bestMatchId: null };
  }

  // --- Empty query state ---
  if (!typed) {
    if (input.scope === "all" || input.scope === "terminals") {
      const limit = input.scope === "all" ? EMPTY_RECENT_TERMINALS : input.terminals.length;
      const shown = input.terminals.slice(0, limit);
      if (shown.length > 0) {
        pushHeader("terminals", "Recent terminals", String(shown.length));
        for (const hit of shown) all.push({ kind: "terminal", id: `terminal:${hit.id}`, hit });
      }
    }
    if ((input.scope === "all" || input.scope === "files") && input.hasFileSearch) {
      const limit = input.scope === "all" ? EMPTY_RECENT_FILES : input.recentFiles.length;
      const shown = input.recentFiles.slice(0, limit);
      if (shown.length > 0) {
        pushHeader("recent-files", `Recent files · ${input.scopeLabel}`, String(shown.length));
        for (let index = 0; index < shown.length; index++) {
          const file = shown[index];
          all.push({ kind: "recent-file", id: `recent:${file.path}`, file, index });
        }
      }
    }
    pushHistorySection(input.scope === "all" ? EMPTY_RECENT_SEARCHES : EMPTY_SCOPE_SEARCHES, input.scope);
    return { rows: all, bestMatchId: null };
  }

  // --- Single-category tabs ---
  if (input.scope === "terminals") {
    if (input.terminals.length > 0) {
      pushHeader("terminals", "Terminals", String(input.terminals.length));
      for (const hit of input.terminals) all.push({ kind: "terminal", id: `terminal:${hit.id}`, hit });
    }
    return { rows: all, bestMatchId: null };
  }

  const pathNote = (count: number) => {
    if (input.pathError) return input.pathError;
    if (input.pathPending) {
      const progress = input.pathScanned ? `Scanning (${input.pathScanned.toLocaleString()})…` : "Scanning…";
      return count > 0 ? `${count} · ${progress}` : progress;
    }
    if (input.pathTimedOut) return `${count} · timed out`;
    if (input.pathTruncated) return `${count} · partial scan`;
    return String(count);
  };

  if (input.scope === "files") {
    if (input.hasPathSearch) {
      const shown = input.pathHits;
      if (shown.length > 0 || input.pathPending || input.pathError || input.pathTruncated || input.pathTimedOut) {
        pushHeader("paths", `Files & folders · ${input.scopeLabel}`, pathNote(shown.length));
      }
      for (let index = 0; index < shown.length; index++) {
        const match = shown[index];
        all.push({ kind: "path", id: `pathhit:${match.path}`, match, index });
      }
      if (!input.pathPending && (input.pathTimedOut || input.pathTruncated)) {
        const scanned = input.pathScanned ? `${input.pathScanned.toLocaleString()} items` : "scan limit";
        const tip = input.hasNarrowerScope
          ? `Path scan stopped at ${scanned}. Narrow directory scope to search deeper.`
          : `Path scan stopped at ${scanned}; deeper files may be omitted.`;
        all.push({ kind: "hint", id: "hint:path-truncated", text: tip });
      }
    }
    return { rows: all, bestMatchId: null };
  }

  const symbolHits = input.symbolHits ?? [];
  const symbolNote = (count: number) => {
    if (input.symbolError) return input.symbolError;
    if (input.symbolPending) {
      const progress = input.symbolScanned ? `Indexing (${input.symbolScanned.toLocaleString()} files)…` : "Indexing…";
      return count > 0 ? `${count} · ${progress}` : progress;
    }
    if (input.symbolTimedOut) return `${count} · timed out`;
    if (input.symbolTruncated) return `${count} · partial index`;
    return String(count);
  };

  if (input.scope === "symbols") {
    if (input.hasSymbolSearch) {
      if (symbolHits.length > 0 || input.symbolPending || input.symbolError || input.symbolTruncated || input.symbolTimedOut) {
        pushHeader("symbols", `Symbols · ${input.scopeLabel}`, symbolNote(symbolHits.length));
      }
      for (let index = 0; index < symbolHits.length; index++) {
        const match = symbolHits[index];
        all.push({ kind: "symbol", id: `symbol:${match.path}:${match.line}:${match.column}:${match.name}`, match, index });
      }
      if (!input.symbolPending && (input.symbolTimedOut || input.symbolTruncated)) {
        const scanned = input.symbolScanned ? `${input.symbolScanned.toLocaleString()} files` : "index limit";
        all.push({ kind: "hint", id: "hint:symbol-truncated", text: `Symbol index stopped at ${scanned}; narrow directory scope to index deeper.` });
      }
    }
    return { rows: all, bestMatchId: null };
  }

  if (input.scope === "text") {
    if (input.hasFileSearch) {
      const hits = input.textHits.map((match, index) => ({ match, index }));
      const groups = groupBy(hits, ({ match }) => match.path);
      const shown = [...groups.values()].flat();
      if (shown.length > 0 || input.textPending || input.textError) {
        const note = input.textError || (input.textPending
          ? shown.length > 0 ? `${shown.length} · Searching…` : "Searching…"
          : String(shown.length));
        pushHeader("text", `Text · ${input.scopeLabel}`, note);
      }
      let previousPath: string | undefined;
      for (const { match, index } of shown) {
        const grouped = (groups.get(match.path)?.length ?? 0) > 1;
        if (grouped && match.path !== previousPath) {
          pushHeader(`path:${match.path}`, match.path, String(groups.get(match.path)?.length ?? ""));
        }
        all.push({ kind: "file", id: `file:${match.path}:${match.line}:${match.column}`, match, index, grouped });
        previousPath = match.path;
      }
    }
    return { rows: all, bestMatchId: null };
  }

  if (input.scope === "output") {
    if (input.hasOutput) {
      const shown = input.outputHits;
      if (shown.length > 0 || input.outputPending || input.outputError || input.outputPartial) {
        const note = input.outputError || (input.outputPending
          ? "Searching…"
          : input.outputPartial ? `${shown.length} shown · limited scan` : String(shown.length));
        pushHeader("output", "Output · Open terminals", note);
      }
      for (const { hit, terminal } of shown) {
        all.push({ kind: "output", id: `output:${hit.id}`, hit, terminal });
      }
    }
    return { rows: all, bestMatchId: null };
  }

  // --- Redesigned `All` tab: Best Match promotion + quality-gated compact sections ---
  const exactTerminal = input.terminals.find((t) => t.title.toLowerCase() === needle);
  const qualifiedPaths = input.pathHits.filter((m) => m.score >= ALL_PATH_QUALITY_FLOOR);
  const topPath = qualifiedPaths[0];
  const topSymbol = symbolHits[0];
  const topAction = typed.length >= 2 ? actionHits[0] : undefined;

  let promotedTerminalId: string | null = null;
  let promotedPathKey: string | null = null;
  let promotedSymbolId: string | null = null;
  let promotedActionId: string | null = null;

  if (exactTerminal) {
    promotedTerminalId = exactTerminal.id;
    bestMatchId = `terminal:${exactTerminal.id}`;
    pushHeader("best", "Best match", "Exact terminal");
    all.push({ kind: "terminal", id: bestMatchId, hit: exactTerminal, badge: "Best" });
  } else if (topPath && topPath.score >= BEST_PATH_SCORE) {
    promotedPathKey = topPath.path;
    bestMatchId = `pathhit:${topPath.path}`;
    pushHeader("best", "Best match", topPath.isDir ? "Folder" : "File");
    all.push({ kind: "path", id: bestMatchId, match: topPath, index: 0, badge: "Best" });
  } else if (topSymbol && topSymbol.score >= BEST_SYMBOL_SCORE) {
    promotedSymbolId = `symbol:${topSymbol.path}:${topSymbol.line}:${topSymbol.column}:${topSymbol.name}`;
    bestMatchId = promotedSymbolId;
    pushHeader("best", "Best match", `Symbol · ${topSymbol.kind}`);
    all.push({ kind: "symbol", id: bestMatchId, match: topSymbol, index: 0, badge: "Best" });
  } else if (topAction && topAction.score >= BEST_ACTION_SCORE) {
    promotedActionId = topAction.action.id;
    bestMatchId = `action:${topAction.action.id}`;
    pushHeader("best", "Best match", `Action · ${topAction.action.category}`);
    all.push({ kind: "action", id: bestMatchId, match: topAction, index: 0, badge: "Best" });
  }

  // Terminals section
  const remainingTerminals = promotedTerminalId
    ? input.terminals.filter((t) => t.id !== promotedTerminalId)
    : input.terminals;
  if (remainingTerminals.length > 0) {
    const shown = remainingTerminals.slice(0, ALL_SECTION_LIMIT);
    const hasMore = remainingTerminals.length > shown.length;
    pushHeader("terminals", "Terminals", String(input.terminals.length), hasMore ? "terminals" : undefined, hasMore ? "View all" : undefined);
    for (const hit of shown) all.push({ kind: "terminal", id: `terminal:${hit.id}`, hit });
    if (hasMore) pushMore("terminals", `Show all ${input.terminals.length} terminals`);
  }

  // Files & folders section
  if (input.hasPathSearch) {
    const remainingPaths = promotedPathKey
      ? qualifiedPaths.filter((m) => m.path !== promotedPathKey)
      : qualifiedPaths;
    const shown = remainingPaths.slice(0, ALL_SECTION_LIMIT);
    const hasMore = remainingPaths.length > shown.length || input.pathHits.length > qualifiedPaths.length;
    if (shown.length > 0 || input.pathPending || input.pathError || input.pathTruncated || input.pathTimedOut) {
      pushHeader("paths", `Files & folders · ${input.scopeLabel}`, pathNote(input.pathHits.length), hasMore ? "files" : undefined, hasMore ? "View all" : undefined);
    }
    for (let i = 0; i < shown.length; i++) {
      const match = shown[i];
      const originalIndex = input.pathHits.indexOf(match);
      all.push({ kind: "path", id: `pathhit:${match.path}`, match, index: originalIndex >= 0 ? originalIndex : i });
    }
    if (hasMore) pushMore("files", `Show all ${input.pathHits.length} file results`);
  }

  // Symbols section
  if (input.hasSymbolSearch) {
    const remainingSymbols = promotedSymbolId
      ? symbolHits.filter((m) => `symbol:${m.path}:${m.line}:${m.column}:${m.name}` !== promotedSymbolId)
      : symbolHits;
    const shown = remainingSymbols.slice(0, ALL_SECTION_LIMIT);
    const hasMore = remainingSymbols.length > shown.length;
    if (shown.length > 0 || input.symbolPending || input.symbolError) {
      pushHeader("symbols", `Symbols · ${input.scopeLabel}`, symbolNote(symbolHits.length), hasMore ? "symbols" : undefined, hasMore ? "View all" : undefined);
    }
    for (let i = 0; i < shown.length; i++) {
      const match = shown[i];
      const originalIndex = symbolHits.indexOf(match);
      all.push({
        kind: "symbol",
        id: `symbol:${match.path}:${match.line}:${match.column}:${match.name}`,
        match,
        index: originalIndex >= 0 ? originalIndex : i,
      });
    }
    if (hasMore) pushMore("symbols", `Show all ${symbolHits.length} symbols`);
  }

  // Text content section
  if (input.hasFileSearch) {
    if (input.textSkippedShort) {
      all.push({ kind: "hint", id: "hint:text-short", text: "Type 2+ characters or switch to Text to search file contents." });
    } else {
      const hits = input.textHits.map((match, index) => ({ match, index }));
      const groups = groupBy(hits, ({ match }) => match.path);
      const shown = previewRows(groups, ALL_SECTION_LIMIT);
      const hasMore = hits.length > shown.length;
      if (shown.length > 0 || input.textPending || input.textError) {
        const note = input.textError || (input.textPending
          ? hits.length > 0 ? `${hits.length} · Searching…` : "Searching…"
          : String(hits.length));
        pushHeader("text", `Text · ${input.scopeLabel}`, note, hasMore ? "text" : undefined, hasMore ? "View all" : undefined);
      }
      for (const { match, index } of shown) {
        all.push({ kind: "file", id: `file:${match.path}:${match.line}:${match.column}`, match, index, grouped: false });
      }
      if (hasMore) pushMore("text", `Show all ${hits.length} text matches`);
    }
  }

  // Output section
  if (input.hasOutput) {
    const shown = previewRows(groupBy(input.outputHits, ({ hit }) => hit.sessionId), ALL_SECTION_LIMIT);
    const hasMore = input.outputHits.length > shown.length;
    if (shown.length > 0 || input.outputPending || input.outputError || input.outputPartial) {
      const note = input.outputError || (input.outputPending
        ? "Searching…"
        : input.outputPartial ? `${shown.length} shown · limited scan` : String(input.outputHits.length));
      pushHeader("output", "Output · Open terminals", note, hasMore ? "output" : undefined, hasMore ? "View all" : undefined);
    }
    for (const { hit, terminal } of shown) {
      all.push({ kind: "output", id: `output:${hit.id}`, hit, terminal });
    }
    if (hasMore) pushMore("output", `Show all ${input.outputHits.length} output matches`);
  }

  // Actions section (2+ chars in `All`, or use `Actions` tab / `>` prefix for full browsing)
  if (input.hasActions && typed.length >= 2) {
    const remainingActions = promotedActionId
      ? actionHits.filter((m) => m.action.id !== promotedActionId)
      : actionHits;
    const shown = remainingActions.slice(0, ALL_SECTION_LIMIT);
    const hasMore = remainingActions.length > shown.length;
    if (shown.length > 0) {
      pushHeader("actions", "Actions", String(actionHits.length), hasMore ? "actions" : undefined, hasMore ? "View all" : undefined);
      for (let i = 0; i < shown.length; i++) {
        const match = shown[i];
        const originalIndex = actionHits.indexOf(match);
        all.push({ kind: "action", id: `action:${match.action.id}`, match, index: originalIndex >= 0 ? originalIndex : i });
      }
      if (hasMore) pushMore("actions", `Show all ${actionHits.length} actions`);
    }
  }

  return { rows: all, bestMatchId };
}
