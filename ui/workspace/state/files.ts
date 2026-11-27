import { signal, type Signal } from "nsh";
import { parentDirectories } from "../../shared/format";
import type { EditorPanelMode } from "../workspace-snapshot";

const MAX_EXPANDED = 64;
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

function addTab(tabs: readonly string[], path: string): string[] {
  if (tabs.includes(path)) return [...tabs];
  const next = [...tabs, path];
  return next.length > MAX_OPEN_TABS ? next.slice(next.length - MAX_OPEN_TABS) : next;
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
export type FilesLeave = { id: string; action: "hide" | "close" };

export function createFiles(initial: Record<string, FilesState>) {
  const files = signal(initial);
  const unsaved = signal(false);
  const leave = signal<FilesLeave | null>(null);
  const reveal = signal<FilesReveal | null>(null);
  let revealNonce = 0;
  const write = (id: string, next: FilesState) => {
    files.update((all) => ({ ...all, [id]: next }));
  };
  const current = (id: string) => files()[id] ?? emptyFiles();
  const blocked = (id: string, action: FilesLeave["action"]) => {
    const old = files()[id];
    if (!unsaved() || !old?.showing) return false;
    leave.set({ id, action });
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
    unsaved,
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
      write(id, {
        ...state,
        open: true,
        showing: true,
        openTabs: addTab(state.openTabs, relative),
        selected: relative,
        expanded,
        ...(hidden || state.showHidden ? { showHidden: true } : {}),
      });
      reveal.set({ id, path: relative, line, column, nonce: ++revealNonce });
      return true;
    },
    /** Opens or activates a relative file path as a tab without leaving Files. */
    openTab(id: string, relative: string) {
      const state = current(id);
      write(id, {
        ...state,
        openTabs: addTab(state.openTabs, relative),
        selected: relative,
      });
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
    },
    clearReveal() {
      reveal.set(null);
    },
    /** Completes a blocked hide or close after the edits are saved or discarded. */
    release() {
      const request = leave();
      unsaved.set(false);
      leave.set(null);
      if (!request) return;
      if (request.action === "close") applyClose(request.id);
      else applyHide(request.id);
    },
    show(id: string, mode?: EditorPanelMode) {
      const state = current(id);
      write(id, { ...state, open: true, showing: true, ...(mode ? { panelMode: mode } : {}) });
    },
    setMode(id: string, mode: EditorPanelMode) {
      const state = current(id);
      write(id, { ...state, panelMode: mode });
    },
    hide(id: string) {
      if (blocked(id, "hide")) return;
      applyHide(id);
    },
    close(id: string) {
      if (blocked(id, "close")) return;
      applyClose(id);
    },
    patch(id: string, patch: Partial<FilesState>) {
      const state = current(id);
      const next: FilesState = { ...state, ...patch };
      if (patch.selected && !next.openTabs.includes(patch.selected)) {
        next.openTabs = addTab(next.openTabs, patch.selected);
      }
      write(id, next);
    },
    forget(id: string) {
      files.update((all) => {
        if (!(id in all)) return all;
        const copy = { ...all };
        delete copy[id];
        return copy;
      });
      if (reveal()?.id === id) reveal.set(null);
    },
  };
}
