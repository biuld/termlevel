import { effect, signal } from "nsh";
import type { DockAreaLayout, DockNode } from "nsh/base";
import { Sessions } from "termlevel/native";
import { createWorktreeSessionState } from "./worktree-session";

export const STANDALONE_EDITOR_SCOPE = "\0standalone";

export type PinnedDiffMode = "head" | "unstaged" | "staged" | "base";

export interface EditorScrollOffset {
  x: number;
  y: number;
}

export interface TabOrderState {
  ordered: readonly string[];
  activeVirtual: string | null;
}

export interface DockPreferences {
  treeWidth: number;
  historyInspectorOpen: boolean;
  historyInspectorWidth: number;
  pinnedDiffModes: Readonly<Record<string, PinnedDiffMode>>;
}

export const DEFAULT_DOCK_PREFERENCES: DockPreferences = {
  treeWidth: 260,
  historyInspectorOpen: true,
  historyInspectorWidth: 310,
  pinnedDiffModes: {},
};

/**
 * Single owner of session-scoped ephemeral application state: preserved across
 * tab, terminal, group and editor view switches during a run, and intentionally
 * reset on application restart (never written to Storage).
 */
export function createSessionStore() {
  const clipboardRead = signal(false);
  effect(() => { Sessions.setClipboardRead(clipboardRead()); });

  // Per-scope (`groupId` or `STANDALONE_EDITOR_SCOPE`) editor & DockArea session state.
  const previewModes = signal<Record<string, Readonly<Record<string, boolean>>>>({});
  const pinnedTabs = signal<Record<string, readonly string[]>>({});
  const dockPreferences = signal<Record<string, DockPreferences>>({});
  const dockLayouts = new Map<string, DockAreaLayout>();
  const tabOrders = new Map<string, TabOrderState>();
  const lastPanelModes = new Map<string, string>();
  const previewScrollOffsets = new Map<string, Map<string, number>>();
  const editorScrollOffsets = new Map<string, Map<string, EditorScrollOffset>>();
  const diffScrollOffsets = new Map<string, Map<string, number>>();
  const closedTabs = new Map<string, string[]>();
  const worktrees = createWorktreeSessionState();
  const MAX_CLOSED_TABS = 20;

  function prefsFor(scope: string): DockPreferences {
    return dockPreferences()[scope] ?? DEFAULT_DOCK_PREFERENCES;
  }

  function updatePrefs(scope: string, updater: (current: DockPreferences) => DockPreferences | null) {
    dockPreferences.update((all) => {
      const current = all[scope] ?? DEFAULT_DOCK_PREFERENCES;
      const next = updater(current);
      if (!next || next === current) return all;
      return { ...all, [scope]: next };
    });
  }

  function previewModesFor(scope: string): Readonly<Record<string, boolean>> | undefined {
    return previewModes()[scope];
  }

  function setPreviewMode(scope: string, path: string, enabled: boolean) {
    if (previewModes()[scope]?.[path] === enabled) return;
    previewModes.update((all) => ({ ...all, [scope]: { ...(all[scope] ?? {}), [path]: enabled } }));
  }

  function pruneScrollMaps(scope: string, keep: ReadonlySet<string>) {
    const previewMap = previewScrollOffsets.get(scope);
    if (previewMap) {
      for (const path of [...previewMap.keys()]) {
        if (!keep.has(path)) previewMap.delete(path);
      }
      if (previewMap.size === 0) previewScrollOffsets.delete(scope);
    }
    const editorMap = editorScrollOffsets.get(scope);
    if (editorMap) {
      for (const path of [...editorMap.keys()]) {
        if (!keep.has(path)) editorMap.delete(path);
      }
      if (editorMap.size === 0) editorScrollOffsets.delete(scope);
    }
  }

  function prunePreviewModes(scope: string, openTabs: readonly string[]) {
    const keep = new Set(openTabs);
    pruneScrollMaps(scope, keep);
    const existing = previewModes()[scope];
    if (!existing) return;
    let changed = false;
    const next: Record<string, boolean> = {};
    for (const [path, enabled] of Object.entries(existing)) {
      if (keep.has(path)) next[path] = enabled;
      else changed = true;
    }
    if (!changed) return;
    previewModes.update((all) => {
      const copy = { ...all };
      if (Object.keys(next).length > 0) copy[scope] = next;
      else delete copy[scope];
      return copy;
    });
  }

  function previewScrollFor(scope: string, path: string): number {
    return previewScrollOffsets.get(scope)?.get(path) ?? 0;
  }

  function setPreviewScroll(scope: string, path: string, y: number) {
    const clamped = Number.isFinite(y) ? Math.max(0, y) : 0;
    let map = previewScrollOffsets.get(scope);
    if (clamped <= 0) {
      if (map) {
        map.delete(path);
        if (map.size === 0) previewScrollOffsets.delete(scope);
      }
      return;
    }
    if (!map) {
      map = new Map<string, number>();
      previewScrollOffsets.set(scope, map);
    }
    map.set(path, clamped);
  }

  function editorScrollFor(scope: string, path: string): EditorScrollOffset | undefined {
    return editorScrollOffsets.get(scope)?.get(path);
  }

  function diffScrollFor(scope: string, tabId: string): number {
    return diffScrollOffsets.get(scope)?.get(tabId) ?? 0;
  }

  function setDiffScroll(scope: string, tabId: string, y: number) {
    const clamped = Number.isFinite(y) ? Math.max(0, y) : 0;
    let map = diffScrollOffsets.get(scope);
    if (clamped <= 0) {
      if (map) {
        map.delete(tabId);
        if (map.size === 0) diffScrollOffsets.delete(scope);
      }
      return;
    }
    if (!map) {
      map = new Map<string, number>();
      diffScrollOffsets.set(scope, map);
    }
    map.set(tabId, clamped);
  }

  function setEditorScroll(scope: string, path: string, offset: EditorScrollOffset) {
    const x = Number.isFinite(offset.x) ? Math.max(0, offset.x) : 0;
    const y = Number.isFinite(offset.y) ? Math.max(0, offset.y) : 0;
    let map = editorScrollOffsets.get(scope);
    if (x <= 0 && y <= 0) {
      if (map) {
        map.delete(path);
        if (map.size === 0) editorScrollOffsets.delete(scope);
      }
      return;
    }
    if (!map) {
      map = new Map<string, EditorScrollOffset>();
      editorScrollOffsets.set(scope, map);
    }
    map.set(path, { x, y });
  }

  function dockLayoutFor(scope: string): DockAreaLayout | undefined {
    return dockLayouts.get(scope);
  }

  function setDockLayout(scope: string, layout: DockAreaLayout) {
    dockLayouts.set(scope, layout);
  }

  function tabOrderFor(scope: string): TabOrderState | undefined {
    return tabOrders.get(scope);
  }

  function pinnedTabsFor(scope: string): readonly string[] {
    return pinnedTabs()[scope] ?? [];
  }

  function togglePinnedTab(scope: string, id: string) {
    pinnedTabs.update((all) => {
      const current = all[scope] ?? [];
      const next = current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id];
      if (next.length === 0) {
        if (!(scope in all)) return all;
        const copy = { ...all };
        delete copy[scope];
        return copy;
      }
      return { ...all, [scope]: next };
    });
  }

  function prunePinnedTabs(scope: string, openTabs: readonly string[]) {
    const existing = pinnedTabs()[scope];
    if (!existing || existing.length === 0) return;
    const openSet = new Set(openTabs);
    const kept = existing.filter((id) => openSet.has(id));
    if (kept.length === existing.length) return;
    pinnedTabs.update((all) => {
      const copy = { ...all };
      if (kept.length > 0) copy[scope] = kept;
      else delete copy[scope];
      return copy;
    });
  }

  function setTabOrder(scope: string, state: TabOrderState) {
    tabOrders.set(scope, { ordered: [...state.ordered], activeVirtual: state.activeVirtual });
    prunePinnedTabs(scope, state.ordered);
    const openSet = new Set(state.ordered);
    const diffMap = diffScrollOffsets.get(scope);
    if (diffMap) {
      for (const tabId of [...diffMap.keys()]) {
        if (!openSet.has(tabId)) diffMap.delete(tabId);
      }
      if (diffMap.size === 0) diffScrollOffsets.delete(scope);
    }
    // Prune diff mode overrides for tabs that have been closed.
    const existingModes = dockPreferences()[scope]?.pinnedDiffModes;
    if (!existingModes || Object.keys(existingModes).length === 0) return;
    let changed = false;
    const kept: Record<string, PinnedDiffMode> = {};
    for (const [tabId, mode] of Object.entries(existingModes)) {
      if (openSet.has(tabId)) kept[tabId] = mode;
      else changed = true;
    }
    if (changed) {
      updatePrefs(scope, (current) => ({ ...current, pinnedDiffModes: kept }));
    }
  }

  function lastPanelMode(scope: string): string | undefined {
    return lastPanelModes.get(scope);
  }

  function setLastPanelMode(scope: string, mode: string) {
    lastPanelModes.set(scope, mode);
  }

  function treeWidth(scope: string): number {
    return prefsFor(scope).treeWidth;
  }

  function setTreeWidth(scope: string, width: number) {
    updatePrefs(scope, (current) => (current.treeWidth === width ? null : { ...current, treeWidth: width }));
  }

  function historyInspectorOpen(scope: string): boolean {
    return prefsFor(scope).historyInspectorOpen;
  }

  function setHistoryInspectorOpen(scope: string, open: boolean) {
    updatePrefs(scope, (current) => (current.historyInspectorOpen === open ? null : { ...current, historyInspectorOpen: open }));
  }

  function historyInspectorWidth(scope: string): number {
    return prefsFor(scope).historyInspectorWidth;
  }

  function setHistoryInspectorWidth(scope: string, width: number) {
    updatePrefs(scope, (current) => (current.historyInspectorWidth === width ? null : { ...current, historyInspectorWidth: width }));
  }

  function pinnedDiffMode(scope: string, tabId: string): PinnedDiffMode {
    return prefsFor(scope).pinnedDiffModes[tabId] ?? "head";
  }

  function setPinnedDiffMode(scope: string, tabId: string, mode: PinnedDiffMode) {
    updatePrefs(scope, (current) => {
      if ((current.pinnedDiffModes[tabId] ?? "head") === mode) return null;
      return { ...current, pinnedDiffModes: { ...current.pinnedDiffModes, [tabId]: mode } };
    });
  }

  function pushClosedTab(scope: string, path: string) {
    if (!path || path.startsWith("\0")) return;
    const prev = closedTabs.get(scope) ?? [];
    const next = [...prev.filter((item) => item !== path), path].slice(-MAX_CLOSED_TABS);
    closedTabs.set(scope, next);
  }

  function popClosedTab(scope: string): string | null {
    const stack = closedTabs.get(scope);
    if (!stack || stack.length === 0) return null;
    const popped = stack.pop() ?? null;
    if (stack.length === 0) closedTabs.delete(scope);
    return popped;
  }

  function remapKey(path: string, from: string, to: string): string {
    if (path === from) return to;
    if (path.startsWith(`${from}/`)) return `${to}${path.slice(from.length)}`;
    return path;
  }

  function remapDockNode(node: DockNode, from: string, to: string): DockNode {
    if (node.type === "tabs") {
      return { ...node, panels: node.panels.map((panel) => remapKey(panel, from, to)) };
    }
    return { ...node, children: node.children.map((child) => remapDockNode(child, from, to)) };
  }

  function renameScopePrefix(scope: string, from: string, to: string) {
    if (!from || from === to) return;
    const layout = dockLayouts.get(scope);
    if (layout) {
      dockLayouts.set(scope, { ...layout, center: remapDockNode(layout.center, from, to) });
    }
    const order = tabOrders.get(scope);
    if (order) {
      tabOrders.set(scope, {
        ordered: order.ordered.map((id) => remapKey(id, from, to)),
        activeVirtual: order.activeVirtual,
      });
    }
    const remapMap = <T,>(holder: Map<string, Map<string, T>>) => {
      const map = holder.get(scope);
      if (!map) return;
      const next = new Map<string, T>();
      for (const [k, v] of map) next.set(remapKey(k, from, to), v);
      holder.set(scope, next);
    };
    remapMap(previewScrollOffsets);
    remapMap(editorScrollOffsets);
    const closed = closedTabs.get(scope);
    if (closed && closed.length > 0) {
      closedTabs.set(scope, closed.map((id) => remapKey(id, from, to)));
    }
    previewModes.update((all) => {
      const existing = all[scope];
      if (!existing) return all;
      const next: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(existing)) next[remapKey(k, from, to)] = v;
      return { ...all, [scope]: next };
    });
    pinnedTabs.update((all) => {
      const existing = all[scope];
      if (!existing || existing.length === 0) return all;
      return { ...all, [scope]: existing.map((id) => remapKey(id, from, to)) };
    });
  }

  function forgetScope(scope: string) {
    worktrees.forgetScope(scope);
    dockLayouts.delete(scope);
    tabOrders.delete(scope);
    lastPanelModes.delete(scope);
    previewScrollOffsets.delete(scope);
    editorScrollOffsets.delete(scope);
    diffScrollOffsets.delete(scope);
    closedTabs.delete(scope);
    previewModes.update((all) => {
      if (!(scope in all)) return all;
      const copy = { ...all };
      delete copy[scope];
      return copy;
    });
    pinnedTabs.update((all) => {
      if (!(scope in all)) return all;
      const copy = { ...all };
      delete copy[scope];
      return copy;
    });
    dockPreferences.update((all) => {
      if (!(scope in all)) return all;
      const copy = { ...all };
      delete copy[scope];
      return copy;
    });
  }

  return {
    clipboardRead,
    previewModes,
    previewModesFor,
    setPreviewMode,
    prunePreviewModes,
    previewScrollFor,
    setPreviewScroll,
    editorScrollFor,
    setEditorScroll,
    diffScrollFor,
    setDiffScroll,
    pinnedTabsFor,
    togglePinnedTab,
    prunePinnedTabs,
    dockLayoutFor,
    setDockLayout,
    tabOrderFor,
    setTabOrder,
    lastPanelMode,
    setLastPanelMode,
    treeWidth,
    setTreeWidth,
    historyInspectorOpen,
    setHistoryInspectorOpen,
    historyInspectorWidth,
    setHistoryInspectorWidth,
    pinnedDiffMode,
    setPinnedDiffMode,
    pushClosedTab,
    popClosedTab,
    renameScopePrefix,
    forgetScope,
    activeWorktreeFor: worktrees.activeWorktreeFor,
    setActiveWorktree: worktrees.setActiveWorktree,
    worktreeOverviewFor: worktrees.worktreeOverviewFor,
    setWorktreeOverview: worktrees.setWorktreeOverview,
    worktreeExpandedFor: worktrees.worktreeExpandedFor,
    setWorktreeExpanded: worktrees.setWorktreeExpanded,
    registerWorktreeObserver: worktrees.registerWorktreeObserver,
    hasWorktreeObserver: worktrees.hasWorktreeObserver,
    refreshWorktrees: worktrees.refreshWorktrees,
  };
}

export type SessionStore = ReturnType<typeof createSessionStore>;
