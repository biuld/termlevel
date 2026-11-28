import { signal, type Signal } from "nsh";
import { parentDirectories } from "../../shared/format";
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
): string[] {
  if (tabs.includes(path)) return [...tabs];
  const next = [...tabs, path];
  while (next.length > limit) {
    const victim = next.findIndex((item) => item !== path && !dirty.has(item));
    if (victim < 0) break;
    next.splice(victim, 1);
  }
  return next;
}

/** Persisted unified Editor view for one group. Listings and unsaved text stay in memory. */
export interface FilesState {
  open: boolean;
  showing: boolean;
  showHidden: boolean;
  treeOpen: boolean;
  panelMode: EditorPanelMode;
  expanded: string[];
  openTabs: string[];
  selected: string | null;
}

export function emptyFiles(): FilesState {
  return { open: false, showing: false, showHidden: false, treeOpen: true, panelMode: "files", expanded: [], openTabs: [], selected: null };
}

/** A one-shot request to reveal a file position in the Files editor. */
export interface FilesReveal {
  id: string;
  path: string;
  line?: number;
  column?: number;
  nonce: number;
}

/** A leave that waits until unsaved edits are saved or discarded. */
export type FilesLeave = { id: string; action: "hide" | "close" | "switch" | "quit"; then?: () => void };

export function createFiles(initial: Record<string, FilesState>) {
  const files = signal(initial);
  const unsaved = signal(false);
  const dirtyPaths = signal<ReadonlySet<string>>(new Set());
  const leave = signal<FilesLeave | null>(null);
  const reveal = signal<FilesReveal | null>(null);
  // Session-only preview mode overrides per group and path (not persisted across restarts).
  const previewModes = signal<Record<string, Readonly<Record<string, boolean>>>>({});
  let revealNonce = 0;
  const write = (id: string, next: FilesState) => {
    files.update((all) => ({ ...all, [id]: next }));
  };
  const prunePreviewModes = (id: string, openTabs: readonly string[]) => {
    const existing = previewModes()[id];
    if (!existing) return;
    const keep = new Set(openTabs);
    let changed = false;
    const next: Record<string, boolean> = {};
    for (const [path, enabled] of Object.entries(existing)) {
      if (keep.has(path)) next[path] = enabled;
      else changed = true;
    }
    if (!changed) return;
    previewModes.update((all) => {
      const copy = { ...all };
      if (Object.keys(next).length > 0) copy[id] = next;
      else delete copy[id];
      return copy;
    });
  };
  const setPreviewMode = (id: string, path: string, enabled: boolean) => {
    const existing = previewModes()[id];
    if (existing?.[path] === enabled) return;
    previewModes.update((all) => ({ ...all, [id]: { ...(all[id] ?? {}), [path]: enabled } }));
  };
  const current = (id: string) => files()[id] ?? emptyFiles();
  const blocked = (id: string, action: "hide" | "close" | "switch", then?: () => void) => {
    const old = files()[id];
    if (!unsaved() || !old?.showing) return false;
    leave.set({ id, action, then });
    return true;
  };
  const applyHide = (id: string) => {
    const old = files()[id];
    if (!old?.showing) return;
    write(id, { ...old, showing: false });
  };
  const applyClose = (id: string) => {
    const old = files()[id];
    if (!old?.open && !old?.showing) return;
    write(id, { ...(old ?? emptyFiles()), open: false, showing: false });
  };
  return {
    files: files as Signal<Record<string, FilesState>>,
    previewModes,
    setPreviewMode,
    unsaved,
    dirtyPaths,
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
      const hidden = relative.split("/").some((part) => part.startsWith("."));
      const openTabs = addCappedTab(state.openTabs, relative, dirtyPaths());
      write(id, {
        ...state,
        open: true,
        showing: true,
        openTabs,
        selected: relative,
        expanded,
        ...(hidden || state.showHidden ? { showHidden: true } : {}),
      });
      prunePreviewModes(id, openTabs);
      reveal.set({ id, path: relative, line, column, nonce: ++revealNonce });
      return true;
    },
    /** Opens or activates a relative file path as a tab without leaving Files. */
    openTab(id: string, relative: string) {
      const state = current(id);
      const openTabs = addCappedTab(state.openTabs, relative, dirtyPaths());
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
    clearReveal() {
      reveal.set(null);
    },
    /** Completes a blocked hide or close after the edits are saved or discarded. */
    release() {
      const request = leave();
      unsaved.set(false);
      dirtyPaths.set(new Set());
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
      if (blocked(id, "hide", then)) return false;
      applyHide(id);
      then?.();
      return true;
    },
    /** Guards switching away from a group without clearing its remembered `showing` flag. */
    guardSwitch(id: string, then?: () => void): boolean {
      if (blocked(id, "switch", then)) return false;
      then?.();
      return true;
    },
    close(id: string, then?: () => void): boolean {
      if (blocked(id, "close", then)) return false;
      applyClose(id);
      then?.();
      return true;
    },
    patch(id: string, patch: Partial<FilesState>) {
      const state = current(id);
      const next: FilesState = { ...state, ...patch };
      if (patch.selected && !next.openTabs.includes(patch.selected)) {
        next.openTabs = addCappedTab(next.openTabs, patch.selected, dirtyPaths());
      }
      write(id, next);
      if (patch.openTabs !== undefined || patch.selected !== undefined) {
        prunePreviewModes(id, next.openTabs);
      }
    },
    forget(id: string) {
      files.update((all) => {
        if (!(id in all)) return all;
        const copy = { ...all };
        delete copy[id];
        return copy;
      });
      previewModes.update((all) => {
        if (!(id in all)) return all;
        const copy = { ...all };
        delete copy[id];
        return copy;
      });
      if (reveal()?.id === id) reveal.set(null);
    },
  };
}
