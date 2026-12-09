import { signal, Storage } from "nsh";
import type { SearchOptions, SearchScopeTab } from "./types";

/** Dedicated NSH Storage key for Search Everywhere query history (independent of terminal Cmd+F). */
export const SEARCH_HISTORY_STORAGE_KEY = "search-history";
export const SEARCH_HISTORY_VERSION = 1;
export const MAX_SEARCH_HISTORY = 30;
const MAX_HISTORY_QUERY_LEN = 256;

const VALID_SCOPES: ReadonlySet<string> = new Set([
  "all",
  "terminals",
  "files",
  "symbols",
  "text",
  "output",
  "actions",
]);

export interface SearchHistoryEntry {
  query: string;
  scope: SearchScopeTab;
  caseSensitive?: boolean;
  regex?: boolean;
  wholeWord?: boolean;
  timestamp: number;
}

export interface SearchHistoryStore {
  entries: () => readonly SearchHistoryEntry[];
  record: (entry: {
    query: string;
    scope: SearchScopeTab;
    options?: Pick<SearchOptions, "caseSensitive" | "regex" | "wholeWord">;
  }) => void;
  remove: (query: string, scope: SearchScopeTab) => void;
  clear: () => void;
}

function sanitizeQuery(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_HISTORY_QUERY_LEN) return null;
  if (trimmed === ">") return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

function entryKey(query: string, scope: SearchScopeTab): string {
  return `${scope}\0${query}`;
}

export function parseSearchHistory(raw: string): SearchHistoryEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const doc = parsed as Record<string, unknown>;
  if (doc.version !== SEARCH_HISTORY_VERSION || !Array.isArray(doc.entries)) return [];

  const out: SearchHistoryEntry[] = [];
  const seen = new Set<string>();
  for (const item of doc.entries) {
    if (out.length >= MAX_SEARCH_HISTORY) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rawEntry = item as Record<string, unknown>;
    if (typeof rawEntry.query !== "string" || typeof rawEntry.scope !== "string") continue;
    if (!VALID_SCOPES.has(rawEntry.scope)) continue;
    const query = sanitizeQuery(rawEntry.query);
    if (!query) continue;
    const scope = rawEntry.scope as SearchScopeTab;
    const key = entryKey(query, scope);
    if (seen.has(key)) continue;
    seen.add(key);
    const ts = typeof rawEntry.timestamp === "number" && Number.isFinite(rawEntry.timestamp)
      ? rawEntry.timestamp
      : 0;
    const entry: SearchHistoryEntry = { query, scope, timestamp: ts };
    if (rawEntry.caseSensitive === true) entry.caseSensitive = true;
    if (rawEntry.regex === true) entry.regex = true;
    if (rawEntry.wholeWord === true) entry.wholeWord = true;
    out.push(entry);
  }
  return out;
}

export function serializeSearchHistory(entries: readonly SearchHistoryEntry[]): string {
  return JSON.stringify({
    version: SEARCH_HISTORY_VERSION,
    entries: entries.slice(0, MAX_SEARCH_HISTORY),
  });
}

/**
 * Creates a reactive Search Everywhere history store.
 * When `persist` is true (never in `TERMLEVEL_PREVIEW=1`), asynchronously hydrates
 * from `Storage["search-history"]` and persists updates back to Storage.
 */
export function createSearchHistoryStore(options: {
  persist?: boolean;
  initial?: readonly SearchHistoryEntry[];
} = {}): SearchHistoryStore {
  const persist = options.persist === true;
  const list = signal<SearchHistoryEntry[]>(
    options.initial ? options.initial.slice(0, MAX_SEARCH_HISTORY) : [],
  );
  let mutatedBeforeLoad = false;

  const save = (next: readonly SearchHistoryEntry[]) => {
    if (!persist) return;
    void Storage.setItem(SEARCH_HISTORY_STORAGE_KEY, serializeSearchHistory(next)).catch(() => {
      // Best-effort persistence; keep in-memory history working.
    });
  };

  if (persist) {
    void Storage.getItem(SEARCH_HISTORY_STORAGE_KEY).then((raw) => {
      if (!raw || mutatedBeforeLoad) return;
      const loaded = parseSearchHistory(raw);
      if (loaded.length > 0) list.set(loaded);
    }).catch(() => {
      // Ignore storage read failures.
    });
  }

  function record(input: {
    query: string;
    scope: SearchScopeTab;
    options?: Pick<SearchOptions, "caseSensitive" | "regex" | "wholeWord">;
  }) {
    const query = sanitizeQuery(input.query);
    if (!query) return;
    mutatedBeforeLoad = true;
    const entry: SearchHistoryEntry = {
      query,
      scope: input.scope,
      timestamp: Date.now(),
      ...(input.scope === "text" && input.options?.caseSensitive ? { caseSensitive: true } : {}),
      ...(input.scope === "text" && input.options?.regex ? { regex: true } : {}),
      ...(input.scope === "text" && input.options?.wholeWord ? { wholeWord: true } : {}),
    };
    const key = entryKey(entry.query, entry.scope);
    const next = [
      entry,
      ...list().filter((item) => entryKey(item.query, item.scope) !== key),
    ].slice(0, MAX_SEARCH_HISTORY);
    list.set(next);
    save(next);
  }

  function remove(query: string, scope: SearchScopeTab) {
    mutatedBeforeLoad = true;
    const key = entryKey(query, scope);
    const next = list().filter((item) => entryKey(item.query, item.scope) !== key);
    if (next.length === list().length) return;
    list.set(next);
    save(next);
  }

  function clear() {
    mutatedBeforeLoad = true;
    if (list().length === 0) return;
    list.set([]);
    save([]);
  }

  return {
    entries: () => list(),
    record,
    remove,
    clear,
  };
}

/** Keyboard cursor (`⌥↑` / `⌥↓`) for stepping through search history while preserving an unsaved draft. */
export function createHistoryCursor(
  getEntries: () => readonly SearchHistoryEntry[],
  getQuery: () => string,
  setQuery: (value: string) => void,
) {
  let index = -1;
  let draft = "";

  function reset() {
    index = -1;
    draft = "";
  }

  function step(delta: -1 | 1): boolean {
    const entries = getEntries();
    if (entries.length === 0) return false;
    if (delta === -1) {
      // Older entry (Alt+Up)
      if (index === -1) {
        draft = getQuery();
        index = 0;
      } else if (index < entries.length - 1) {
        index += 1;
      } else {
        return false;
      }
      setQuery(entries[index].query);
      return true;
    }
    // Newer entry / back to draft (Alt+Down)
    if (index === -1) return false;
    if (index === 0) {
      const restored = draft;
      reset();
      setQuery(restored);
      return true;
    }
    index -= 1;
    setQuery(entries[index].query);
    return true;
  }

  return { step, reset };
}

/** Resolves a recorded history scope to an available tab in the current search context. */
export function resolveHistoryScope(
  scope: SearchScopeTab,
  available: { output: boolean; symbols: boolean; actions: boolean },
): SearchScopeTab {
  if (scope === "output" && !available.output) return "all";
  if (scope === "symbols" && !available.symbols) return "all";
  if (scope === "actions" && !available.actions) return "all";
  return scope;
}
