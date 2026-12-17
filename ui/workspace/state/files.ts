import { signal, type Signal } from "nsh";
import { parentDirectories } from "../../shared/format";
import type { SessionStore } from "../../state";
import type { EditorPanelMode } from "../workspace-snapshot";

const MAX_EXPANDED = 128;
const MAX_OPEN_TABS = 32;

function mergeExpanded(previous: readonly string[], next: readonly string[]): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const item of previous) {
    if (next.includes(item) && !seen.has(item)) {
      seen.add(item);
      kept.push(item);
    }
  }
  for (const item of next) {
    if (!seen.has(item)) {
      seen.add(item);
      kept.push(item);
    }
  }
  return kept.slice(0, MAX_EXPANDED);
}

export function addCappedTab(
  tabs: readonly string[],
  path: string,
  dirty: ReadonlySet<string>,
  limit = MAX_OPEN_TABS,
  pinned?: ReadonlySet<string>,
): string[] {
  if (tabs.includes(path)) return [...tabs];
  const next = [...tabs, path];
  while (next.length > limit) {
    const victim = next.findIndex((item) => item !== path && !dirty.has(item) && !pinned?.has(item));
    if (victim < 0) break;
    next.splice(victim, 1);
  }
  return next;
}

function matchesPrefix(path: string, target: string): boolean {
  return path === target || path.startsWith(`${target}/`);
}

function remapPrefix(path: string, from: string, to: string): string {
  if (path === from) return to;
  if (path.startsWith(`${from}/`)) return `${to}${path.slice(from.length)}`;
  return path;
}

/** Persisted unified Editor view for one group. Listings and unsaved text stay in memory. */
export interface FilesState {
  open: boolean;
  showing: boolean;
  treeOpen: boolean;
  panelMode: EditorPanelMode;
  expanded: string[];
  openTabs: string[];
  selected: string | null;
}

export function emptyFiles(): FilesState {
  return { open: false, showing: false, treeOpen: true, panelMode: "files", expanded: [], openTabs: [], selected: null };
}

/** A one-shot request to reveal a file position or directory in the Files view. */
export interface FilesReveal {
  id: string;
  path: string;
  kind?: "file" | "dir";
  line?: number;
  column?: number;
  nonce: number;
}

/** A leave that waits until unsaved edits are saved or discarded. */
export type FilesLeave = { id: string; action: "hide" | "close" | "switch" | "quit"; then?: () => void };

export function createFiles(
  initial: Record<string, FilesState>,
  session: SessionStore,
  activeWorkspaceKey?: () => string,
) {
  const files = signal(initial);
  const unsaved = signal(false);
  const dirtyPaths = signal<ReadonlySet<string>>(new Set());
  const dirtyByGroup = signal<Record<string, ReadonlySet<string>>>({});
  const leave = signal<FilesLeave | null>(null);
  const reveal = signal<FilesReveal | null>(null);
  let revealNonce = 0;
  const write = (id: string, next: FilesState) => {
    files.update((all) => ({ ...all, [id]: next }));
  };
  const setGroupDirtyPaths = (id: string, paths: ReadonlySet<string>) => {
    if (!id) return;
    dirtyByGroup.update((all) => {
      const prev = all[id];
      if (paths.size === 0) {
        if (!prev || prev.size === 0) return all;
        const copy = { ...all };
        delete copy[id];
        return copy;
      }
      if (prev && prev.size === paths.size && [...paths].every((p) => prev.has(p))) return all;
      return { ...all, [id]: paths };
    });
  };
  const isActiveGroup = (id: string): boolean => !activeWorkspaceKey || activeWorkspaceKey() === id;
  const groupDirtyPaths = (id: string): ReadonlySet<string> => {
    const tracked = dirtyByGroup()[id];
    if (tracked && tracked.size > 0) return tracked;
    const state = files()[id];
    if (state?.showing && isActiveGroup(id) && dirtyPaths().size > 0) return dirtyPaths();
    return new Set();
  };
  const groupHasUnsaved = (id: string): boolean => {
    const state = files()[id];
    if (!state?.open) return false;
    if ((dirtyByGroup()[id]?.size ?? 0) > 0) return true;
    return !!state.showing && isActiveGroup(id) && unsaved();
  };
  const firstUnsavedGroupId = (exclude?: ReadonlySet<string>): string | null => {
    const all = files();
    let hiddenHit: string | null = null;
    for (const id of Object.keys(all)) {
      if (exclude?.has(id)) continue;
      if (!groupHasUnsaved(id)) continue;
      if (all[id]?.showing) return id;
      if (!hiddenHit) hiddenHit = id;
    }
    return hiddenHit;
  };
  const prunePreviewModes = (id: string, openTabs: readonly string[]) => {
    session.prunePreviewModes(id, openTabs);
  };
  const setPreviewMode = (id: string, path: string, enabled: boolean) => {
    session.setPreviewMode(id, path, enabled);
  };
  const current = (id: string) => files()[id] ?? emptyFiles();
  const applyHide = (id: string) => {
    const old = files()[id];
    if (!old?.showing) return;
    write(id, { ...old, showing: false });
  };
  const applyClose = (id: string) => {
    const old = files()[id];
    if (!old?.open && !old?.showing) return;
    setGroupDirtyPaths(id, new Set());
    write(id, { ...(old ?? emptyFiles()), open: false, showing: false });
  };
  return {
    files: files as Signal<Record<string, FilesState>>,
    previewModes: session.previewModes,
    setPreviewMode,
    unsaved,
    dirtyPaths,
    dirtyByGroup,
    setGroupDirtyPaths,
    groupDirtyPaths,
    groupHasUnsaved,
    firstUnsavedGroupId,
    leave,
    reveal,
    /** Requests one editor reveal; the nonce makes the same path retrigger. */
    revealFile(id: string, path: string, line?: number, column?: number) {
      reveal.set({ id, path, line, column, nonce: ++revealNonce });
    },
    /**
     * Opens a group-relative path as a tab in Files, expanding parent
     * directories and requesting an editor reveal.
     */
    openRelative(id: string, relative: string, line?: number, column?: number): boolean {
      const state = current(id);
      const parents = parentDirectories(relative);
      if (parents.length > MAX_EXPANDED) return false;
      const expanded = mergeExpanded(state.expanded, [...state.expanded, ...parents]);
      if (!parents.every((parent) => expanded.includes(parent))) return false;
      const openTabs = addCappedTab(state.openTabs, relative, groupDirtyPaths(id), MAX_OPEN_TABS, new Set(session.pinnedTabsFor(id)));
      write(id, {
        ...state,
        open: true,
        showing: true,
        panelMode: "files",
        openTabs,
        selected: relative,
        expanded,
      });
      prunePreviewModes(id, openTabs);
      reveal.set({ id, path: relative, kind: "file", line, column, nonce: ++revealNonce });
      return true;
    },
    /** Opens the Files tree for `id`, expands `relative` and its parents, and reveals the directory. */
    revealDirectory(id: string, relative: string): boolean {
      const clean = relative.replace(/^\/+|\/+$/g, "");
      if (!clean) return false;
      const state = current(id);
      const parents = [...parentDirectories(clean), clean];
      if (parents.length > MAX_EXPANDED) return false;
      const expanded = mergeExpanded(state.expanded, [...state.expanded, ...parents]);
      if (!parents.every((parent) => expanded.includes(parent))) return false;
      write(id, {
        ...state,
        open: true,
        showing: true,
        treeOpen: true,
        panelMode: "files",
        expanded,
      });
      reveal.set({ id, path: clean, kind: "dir", nonce: ++revealNonce });
      return true;
    },
    /** Opens or activates a relative file path as a tab without leaving Files. */
    openTab(id: string, relative: string) {
      const state = current(id);
      const openTabs = addCappedTab(state.openTabs, relative, groupDirtyPaths(id), MAX_OPEN_TABS, new Set(session.pinnedTabsFor(id)));
      write(id, {
        ...state,
        openTabs,
        selected: relative,
      });
      prunePreviewModes(id, openTabs);
    },
    /** Removes a tab from the group's open tabs and picks a neighbor if active. */
    closeTab(id: string, relative: string) {
      const state = current(id);
      const index = state.openTabs.indexOf(relative);
      if (index < 0 && state.selected !== relative) return;
      const openTabs = state.openTabs.filter((item) => item !== relative);
      const selected = state.selected === relative
        ? (openTabs[Math.min(index, openTabs.length - 1)] ?? null)
        : state.selected;
      write(id, { ...state, openTabs, selected });
      prunePreviewModes(id, openTabs);
    },
    /** Closes a file tab or all open tabs under a deleted folder prefix. */
    closePrefix(id: string, target: string) {
      if (!target) return;
      const state = current(id);
      const openTabs = state.openTabs.filter((item) => !matchesPrefix(item, target));
      const expanded = state.expanded.filter((dir) => !matchesPrefix(dir, target));
      const selected = state.selected && matchesPrefix(state.selected, target)
        ? (openTabs[openTabs.length - 1] ?? null)
        : state.selected;
      if (
        openTabs.length === state.openTabs.length
        && expanded.length === state.expanded.length
        && selected === state.selected
      ) {
        return;
      }
      write(id, { ...state, openTabs, selected, expanded });
      prunePreviewModes(id, openTabs);
    },
    /** Migrates open tabs, selection, expansion, and session state after renaming a file or folder. */
    renamePath(id: string, from: string, to: string) {
      if (!from || from === to) return;
      const state = current(id);
      const seenTabs = new Set<string>();
      const openTabs: string[] = [];
      for (const tab of state.openTabs) {
        const mapped = remapPrefix(tab, from, to);
        if (!seenTabs.has(mapped)) {
          seenTabs.add(mapped);
          openTabs.push(mapped);
        }
      }
      const seenExpanded = new Set<string>();
      const expanded: string[] = [];
      for (const dir of state.expanded) {
        const mapped = remapPrefix(dir, from, to);
        if (!seenExpanded.has(mapped)) {
          seenExpanded.add(mapped);
          expanded.push(mapped);
        }
      }
      const selected = state.selected ? remapPrefix(state.selected, from, to) : null;
      session.renameScopePrefix(id, from, to);
      write(id, { ...state, openTabs, selected, expanded });
      prunePreviewModes(id, openTabs);
    },
    clearReveal() {
      reveal.set(null);
    },
    /** Completes a blocked close after edits are saved or discarded. */
    release() {
      const request = leave();
      if (!request?.id || isActiveGroup(request.id)) {
        unsaved.set(false);
        dirtyPaths.set(new Set());
      }
      if (request?.id) setGroupDirtyPaths(request.id, new Set());
      leave.set(null);
      if (!request) return;
      if (request.action === "close") applyClose(request.id);
      else if (request.action === "hide") applyHide(request.id);
      request.then?.();
    },
    show(id: string, mode?: EditorPanelMode) {
      const state = current(id);
      write(id, { ...state, open: true, showing: true, ...(mode ? { panelMode: mode } : {}) });
    },
    setMode(id: string, mode: EditorPanelMode) {
      const state = current(id);
      write(id, { ...state, panelMode: mode });
    },
    hide(id: string, then?: () => void): boolean {
      applyHide(id);
      then?.();
      return true;
    },
    /** Switching away from a group keeps its mounted Editor and unsaved buffers intact. */
    guardSwitch(_id: string, then?: () => void): boolean {
      then?.();
      return true;
    },
    close(id: string, then?: () => void): boolean {
      if (groupHasUnsaved(id)) {
        leave.set({ id, action: "close", then });
        return false;
      }
      applyClose(id);
      then?.();
      return true;
    },
    patch(id: string, patch: Partial<FilesState>) {
      const state = current(id);
      const next: FilesState = { ...state, ...patch };
      if (patch.selected && !next.openTabs.includes(patch.selected)) {
        next.openTabs = addCappedTab(next.openTabs, patch.selected, groupDirtyPaths(id), MAX_OPEN_TABS, new Set(session.pinnedTabsFor(id)));
      }
      write(id, next);
      if (patch.openTabs !== undefined || patch.selected !== undefined) {
        prunePreviewModes(id, next.openTabs);
      }
    },
    forget(id: string) {
      setGroupDirtyPaths(id, new Set());
      files.update((all) => {
        if (!(id in all)) return all;
        const copy = { ...all };
        delete copy[id];
        return copy;
      });
      session.forgetScope(id);
      if (reveal()?.id === id) reveal.set(null);
    },
  };
}
