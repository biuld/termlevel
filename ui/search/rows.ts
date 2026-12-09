import type {
  OutputMatch, PathMatch, RecentFileHit, SearchActionMatch, SearchDirectoryScope,
  SearchHistoryEntry, SearchHostOption, SearchMatch, SearchScopeTab, SymbolMatch, TerminalHit,
} from "./types";

export type Scope = SearchScopeTab;

export type Row =
  | {
    kind: "header";
    id: string;
    label: string;
    note: string;
    actionScope?: Exclude<Scope, "all">;
    actionLabel?: string;
    headerAction?: "clear-history";
  }
  | { kind: "terminal"; id: string; hit: TerminalHit; badge?: string }
  | { kind: "recent-file"; id: string; file: RecentFileHit; index: number }
  | { kind: "path"; id: string; match: PathMatch; index: number; badge?: string }
  | { kind: "symbol"; id: string; match: SymbolMatch; index: number; badge?: string }
  | { kind: "file"; id: string; match: SearchMatch; index: number; grouped: boolean }
  | { kind: "output"; id: string; hit: OutputMatch; terminal: TerminalHit }
  | { kind: "action"; id: string; match: SearchActionMatch; index: number; badge?: string }
  | { kind: "history"; id: string; entry: SearchHistoryEntry; index: number }
  | { kind: "more"; id: string; scope: Exclude<Scope, "all">; label: string }
  | { kind: "hint"; id: string; text: string };

export function groupBy<T>(items: readonly T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    const group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  return groups;
}

/** Give each source a first result before adding more from any one source. */
export function previewRows<T>(groups: Map<string, T[]>, limit: number) {
  const selected = new Set<T>();
  for (let index = 0; selected.size < limit; index++) {
    let found = false;
    for (const group of groups.values()) {
      if (index >= group.length) continue;
      found = true;
      selected.add(group[index]);
      if (selected.size === limit) break;
    }
    if (!found) break;
  }
  return [...groups.values()].flatMap((group) => group.filter((item) => selected.has(item)));
}

export function sameSearchHost(a: SearchHostOption | undefined, b: SearchHostOption | undefined): boolean {
  return a === b || (
    !!a && !!b && a.id === b.id && a.label === b.label && a.isLocal === b.isLocal
    && a.state === b.state && !!a.daemonStale === !!b.daemonStale
  );
}

export function sameDirScope(a: SearchDirectoryScope | undefined, b: SearchDirectoryScope | undefined): boolean {
  return a === b || (
    !!a && !!b && a.id === b.id && a.kind === b.kind && a.label === b.label
    && a.detail === b.detail && a.root === b.root && a.groupId === b.groupId
  );
}

export function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function sameTerminalHits(a: readonly TerminalHit[], b: readonly TerminalHit[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id || x.title !== y.title || x.group !== y.group || x.cwd !== y.cwd
      || x.host !== y.host || x.hostId !== y.hostId || x.groupColor !== y.groupColor
      || !!x.pinned !== !!y.pinned || x.status !== y.status
    ) {
      return false;
    }
  }
  return true;
}
