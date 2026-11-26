import { signal, type Signal } from "nsh";
import { parentDirectories } from "../../shared/format";

const MAX_EXPANDED = 64;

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

/** Persisted file view for one group. Listings and unsaved text stay in memory. */
export interface FilesState {
  open: boolean;
  showing: boolean;
  showHidden: boolean;
  expanded: string[];
  selected: string | null;
}

export function emptyFiles(): FilesState {
  return { open: false, showing: false, showHidden: false, expanded: [], selected: null };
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
     * Opens a group-relative path in Files, expanding parent directories and
     * guarding unsaved edits in another file. Returns false when blocked.
     */
    openRelative(id: string, relative: string, line?: number, column?: number): boolean {
      const state = files()[id];
      if (unsaved() && state?.showing && state.selected && state.selected !== relative) return false;
      const parents = parentDirectories(relative);
      if (parents.length > MAX_EXPANDED) return false;
      const expanded = mergeExpanded(state?.expanded ?? [], [...(state?.expanded ?? []), ...parents]);
      if (!parents.every((parent) => expanded.includes(parent))) return false;
      const hidden = relative.split("/").some((part) => part.startsWith("."));
      write(id, {
        ...current(id),
        open: true,
        showing: true,
        selected: relative,
        expanded,
        ...(hidden || state?.showHidden ? { showHidden: true } : {}),
      });
      reveal.set({ id, path: relative, line, column, nonce: ++revealNonce });
      return true;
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
    show(id: string) {
      write(id, { ...current(id), open: true, showing: true });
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
      write(id, { ...current(id), ...patch });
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
