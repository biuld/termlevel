import type { OutputMatch, PathMatch, RecentFileHit, SearchMatch, SearchScopeTab, TerminalHit } from "./types";

export type Scope = SearchScopeTab;

export type Row =
  | { kind: "header"; id: string; label: string; note: string; actionScope?: Exclude<Scope, "all">; actionLabel?: string }
  | { kind: "terminal"; id: string; hit: TerminalHit; badge?: string }
  | { kind: "recent-file"; id: string; file: RecentFileHit; index: number }
  | { kind: "path"; id: string; match: PathMatch; index: number; badge?: string }
  | { kind: "file"; id: string; match: SearchMatch; index: number; grouped: boolean }
  | { kind: "output"; id: string; hit: OutputMatch; terminal: TerminalHit }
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
