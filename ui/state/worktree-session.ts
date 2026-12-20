import { signal } from "nsh";
import { EMPTY_WORKTREE_OVERVIEW, type GroupWorktreeOverview } from "../git/worktrees";

/**
 * Ephemeral per-group worktree inspection state shared between the Workspace
 * Sidebar and the unified Editor without persisting temporary agent worktrees.
 */
export function createWorktreeSessionState() {
  const activeWorktrees = signal<Record<string, string | null>>({});
  const overviews = signal<Record<string, GroupWorktreeOverview>>({});
  const expandedByWorktree = signal<Record<string, readonly string[]>>({});
  const refreshers = new Map<string, () => void>();

  function activeWorktreeFor(scope: string): string | null {
    return activeWorktrees()[scope] ?? null;
  }

  function setActiveWorktree(scope: string, root: string | null) {
    const normalized = root?.trim() ? root : null;
    if ((activeWorktrees()[scope] ?? null) === normalized) return;
    activeWorktrees.update((all) => {
      if (normalized === null) {
        if (!(scope in all)) return all;
        const copy = { ...all };
        delete copy[scope];
        return copy;
      }
      return { ...all, [scope]: normalized };
    });
  }

  function worktreeOverviewFor(scope: string): GroupWorktreeOverview {
    return overviews()[scope] ?? EMPTY_WORKTREE_OVERVIEW;
  }

  function setWorktreeOverview(scope: string, next: GroupWorktreeOverview) {
    overviews.update((all) => {
      if (all[scope] === next) return all;
      return { ...all, [scope]: next };
    });
  }

  function expandedKey(scope: string, wtRoot: string): string {
    return `${scope}\0${wtRoot}`;
  }

  function worktreeExpandedFor(scope: string, wtRoot: string): string[] {
    return [...(expandedByWorktree()[expandedKey(scope, wtRoot)] ?? [])];
  }

  function setWorktreeExpanded(scope: string, wtRoot: string, paths: readonly string[]) {
    const key = expandedKey(scope, wtRoot);
    expandedByWorktree.update((all) => ({ ...all, [key]: [...paths] }));
  }

  function registerWorktreeObserver(scope: string, refresh: () => void): () => void {
    refreshers.set(scope, refresh);
    return () => {
      if (refreshers.get(scope) === refresh) refreshers.delete(scope);
    };
  }

  function hasWorktreeObserver(scope: string): boolean {
    return refreshers.has(scope);
  }

  function refreshWorktrees(scope: string) {
    refreshers.get(scope)?.();
  }

  function forgetScope(scope: string) {
    refreshers.delete(scope);
    activeWorktrees.update((all) => {
      if (!(scope in all)) return all;
      const copy = { ...all };
      delete copy[scope];
      return copy;
    });
    overviews.update((all) => {
      if (!(scope in all)) return all;
      const copy = { ...all };
      delete copy[scope];
      return copy;
    });
    const prefix = `${scope}\0`;
    expandedByWorktree.update((all) => {
      let changed = false;
      const copy: Record<string, readonly string[]> = {};
      for (const [k, v] of Object.entries(all)) {
        if (k.startsWith(prefix)) changed = true;
        else copy[k] = v;
      }
      return changed ? copy : all;
    });
  }

  return {
    activeWorktreeFor,
    setActiveWorktree,
    worktreeOverviewFor,
    setWorktreeOverview,
    worktreeExpandedFor,
    setWorktreeExpanded,
    registerWorktreeObserver,
    hasWorktreeObserver,
    refreshWorktrees,
    forgetScope,
  };
}
