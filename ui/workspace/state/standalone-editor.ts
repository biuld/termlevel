import { signal, type Signal } from "nsh";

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
export type StandaloneLeave = { action: "hide" | "close" };

function addPath(tabs: readonly string[], path: string): string[] {
  if (tabs.includes(path)) return [...tabs];
  const next = [...tabs, path];
  return next.length > MAX_STANDALONE_TABS ? next.slice(next.length - MAX_STANDALONE_TABS) : next;
}

export function createStandaloneEditor() {
  const state = signal<StandaloneEditorState>({ open: false, showing: false, openTabs: [], activePath: null });
  const unsaved = signal(false);
  const leave = signal<StandaloneLeave | null>(null);
  const reveal = signal<StandaloneReveal | null>(null);
  let revealNonce = 0;

  const applyHide = () => {
    const old = state();
    if (!old.showing) return;
    state.set({ ...old, showing: false });
  };

  const applyClose = () => {
    const old = state();
    if (!old.open && !old.showing) return;
    state.set({ open: false, showing: false, openTabs: [], activePath: null });
    reveal.set(null);
  };

  return {
    state: state as Signal<StandaloneEditorState>,
    unsaved,
    leave,
    reveal,
    openFile(path: string, line?: number, column?: number): boolean {
      if (!path) return false;
      const current = state();
      state.set({
        open: true,
        showing: true,
        openTabs: addPath(current.openTabs, path),
        activePath: path,
      });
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
    },
    show() {
      const current = state();
      if (!current.open || current.openTabs.length === 0) return;
      state.set({ ...current, showing: true });
    },
    hide(): boolean {
      const current = state();
      if (!current.showing) return true;
      if (unsaved()) {
        leave.set({ action: "hide" });
        return false;
      }
      applyHide();
      return true;
    },
    close(): boolean {
      const current = state();
      if (!current.open && !current.showing) return true;
      if (unsaved() && current.showing) {
        leave.set({ action: "close" });
        return false;
      }
      applyClose();
      return true;
    },
    clearReveal() {
      reveal.set(null);
    },
    release() {
      const request = leave();
      unsaved.set(false);
      leave.set(null);
      if (!request) return;
      if (request.action === "close") applyClose();
      else applyHide();
    },
  };
}
