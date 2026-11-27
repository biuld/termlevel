import { signal, type Signal } from "nsh";

/** Standalone editor state, not tied to any group directory. Ephemeral across restarts. */
export interface StandaloneEditorState {
  open: boolean;
  showing: boolean;
  path: string | null;
}

/** One-shot request to focus a line and column in the standalone editor. */
export interface StandaloneReveal {
  path: string;
  line?: number;
  column?: number;
  nonce: number;
}

/** A pending standalone editor transition blocked by unsaved edits. */
export type StandaloneLeave =
  | { action: "hide" | "close" }
  | { action: "open"; path: string; line?: number; column?: number };

export function createStandaloneEditor() {
  const state = signal<StandaloneEditorState>({ open: false, showing: false, path: null });
  const unsaved = signal(false);
  const leave = signal<StandaloneLeave | null>(null);
  const reveal = signal<StandaloneReveal | null>(null);
  let revealNonce = 0;

  const applyOpen = (path: string, line?: number, column?: number) => {
    state.set({ open: true, showing: true, path });
    reveal.set({ path, line, column, nonce: ++revealNonce });
  };

  const applyHide = () => {
    const old = state();
    if (!old.showing) return;
    state.set({ ...old, showing: false });
  };

  const applyClose = () => {
    const old = state();
    if (!old.open && !old.showing) return;
    state.set({ open: false, showing: false, path: null });
    reveal.set(null);
  };

  return {
    state: state as Signal<StandaloneEditorState>,
    unsaved,
    leave,
    reveal,
    openFile(path: string, line?: number, column?: number): boolean {
      const current = state();
      if (unsaved() && current.showing && current.path && current.path !== path) {
        leave.set({ action: "open", path, line, column });
        return false;
      }
      applyOpen(path, line, column);
      return true;
    },
    show() {
      const current = state();
      if (!current.open || !current.path) return;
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
      else if (request.action === "hide") applyHide();
      else if (request.action === "open") applyOpen(request.path, request.line, request.column);
    },
  };
}
