import { signal, type Signal } from "nsh";
import { addCappedTab } from "./files";

const MAX_STANDALONE_TABS = 32;

/** Standalone multi-tab editor state, not tied to any group directory. Ephemeral across restarts. */
export interface StandaloneEditorState {
  open: boolean;
  showing: boolean;
  openTabs: string[];
  activePath: string | null;
}

/** One-shot request to focus a line and column in the standalone editor. */
export interface StandaloneReveal {
  path: string;
  line?: number;
  column?: number;
  nonce: number;
}

/** A pending standalone editor transition blocked by unsaved edits. */
export type StandaloneLeave = { action: "hide" | "close" | "quit"; then?: () => void };

export function createStandaloneEditor() {
  const state = signal<StandaloneEditorState>({ open: false, showing: false, openTabs: [], activePath: null });
  const previewModes = signal<Record<string, boolean>>({});
  const unsaved = signal(false);
  const dirtyPaths = signal<ReadonlySet<string>>(new Set());
  const leave = signal<StandaloneLeave | null>(null);
  const reveal = signal<StandaloneReveal | null>(null);
  let revealNonce = 0;

  const prunePreviewModes = (openTabs: readonly string[]) => {
    const existing = previewModes();
    const keep = new Set(openTabs);
    let changed = false;
    const next: Record<string, boolean> = {};
    for (const [path, enabled] of Object.entries(existing)) {
      if (keep.has(path)) next[path] = enabled;
      else changed = true;
    }
    if (changed) previewModes.set(next);
  };

  const setPreviewMode = (path: string, enabled: boolean) => {
    if (previewModes()[path] === enabled) return;
    previewModes.update((all) => ({ ...all, [path]: enabled }));
  };

  const applyHide = () => {
    const old = state();
    if (!old.showing) return;
    state.set({ ...old, showing: false });
  };

  const applyClose = () => {
    const old = state();
    if (!old.open && !old.showing) return;
    state.set({ open: false, showing: false, openTabs: [], activePath: null });
    previewModes.set({});
    reveal.set(null);
  };

  return {
    state: state as Signal<StandaloneEditorState>,
    previewModes,
    setPreviewMode,
    unsaved,
    dirtyPaths,
    leave,
    reveal,
    openFile(path: string, line?: number, column?: number): boolean {
      if (!path) return false;
      const current = state();
      const openTabs = addCappedTab(current.openTabs, path, dirtyPaths(), MAX_STANDALONE_TABS);
      state.set({
        open: true,
        showing: true,
        openTabs,
        activePath: path,
      });
      prunePreviewModes(openTabs);
      reveal.set({ path, line, column, nonce: ++revealNonce });
      return true;
    },
    selectTab(path: string) {
      const current = state();
      if (!current.openTabs.includes(path)) return;
      state.set({ ...current, activePath: path });
    },
    setTabs(openTabs: string[], activePath: string | null) {
      const current = state();
      if (openTabs.length === 0) {
        applyClose();
        return;
      }
      const active = activePath && openTabs.includes(activePath) ? activePath : openTabs[0];
      state.set({ ...current, openTabs, activePath: active });
      prunePreviewModes(openTabs);
    },
    closeTab(path: string) {
      const current = state();
      const index = current.openTabs.indexOf(path);
      if (index < 0) return;
      const openTabs = current.openTabs.filter((item) => item !== path);
      if (openTabs.length === 0) {
        applyClose();
        return;
      }
      const activePath = current.activePath === path
        ? openTabs[Math.min(index, openTabs.length - 1)]
        : current.activePath;
      state.set({ ...current, openTabs, activePath });
      prunePreviewModes(openTabs);
    },
    show() {
      const current = state();
      if (!current.open || current.openTabs.length === 0) return;
      state.set({ ...current, showing: true });
    },
    hide(then?: () => void): boolean {
      const current = state();
      if (!current.showing) {
        then?.();
        return true;
      }
      if (unsaved()) {
        leave.set({ action: "hide", then });
        return false;
      }
      applyHide();
      then?.();
      return true;
    },
    close(then?: () => void): boolean {
      const current = state();
      if (!current.open && !current.showing) {
        then?.();
        return true;
      }
      if (unsaved() && current.showing) {
        leave.set({ action: "close", then });
        return false;
      }
      applyClose();
      then?.();
      return true;
    },
    clearReveal() {
      reveal.set(null);
    },
    release() {
      const request = leave();
      unsaved.set(false);
      dirtyPaths.set(new Set());
      leave.set(null);
      if (!request) return;
      if (request.action === "close") applyClose();
      else if (request.action === "hide") applyHide();
      request.then?.();
    },
  };
}
