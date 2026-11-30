import { batch, cleanup, effect, signal, untracked, type Signal } from "nsh";
import { Application } from "nsh/desktop";
import type { BufferStore } from "./buffer-store";
import type { PendingEditorLeave } from "./LeaveDialog";

export interface ExternalLeaveSignal {
  action: "hide" | "close" | "switch" | "quit";
  then?: () => void;
}

/**
 * Coordinates unsaved-changes confirmation across single-tab closes, view
 * hide/close transitions, and application quit requests for both Files and
 * StandaloneEditor.
 */
export function createEditorLeaveGuard(input: {
  buffers: BufferStore;
  active?: () => boolean;
  unsavedSignal: Signal<boolean>;
  dirtyPathsSignal?: Signal<ReadonlySet<string>>;
  leaveSignal: Signal<ExternalLeaveSignal | null>;
  releaseLeave: () => void;
  closeTab: (path: string) => void;
}) {
  const confirmDiscard = signal(false);
  const pending = signal<PendingEditorLeave | null>(null);
  let queuedCloseTabs: string[] = [];
  const isActive = () => input.active ? input.active() : true;

  effect(() => {
    if (!isActive()) return;
    const dirty = input.buffers.dirtyPaths();
    input.unsavedSignal.set(dirty.length > 0);
    input.dirtyPathsSignal?.set(new Set(dirty));
  });
  cleanup(() => {
    if (!untracked(isActive)) return;
    input.unsavedSignal.set(false);
    input.dirtyPathsSignal?.set(new Set());
  });

  effect(() => {
    if (!isActive()) return;
    const leave = input.leaveSignal();
    if (!leave) return;
    if (leave.action !== "quit" && untracked(() => pending()?.kind === "quit")) return;
    pending.set({ kind: leave.action });
    confirmDiscard.set(true);
  });

  function requestCloseTab(path: string) {
    if (!input.buffers.isDirty(path)) {
      input.closeTab(path);
      return;
    }
    queuedCloseTabs = [];
    pending.set({ kind: "close-tab", path });
    confirmDiscard.set(true);
  }

  function requestCloseTabs(paths: readonly string[]) {
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const item of paths) {
      if (!seen.has(item)) {
        seen.add(item);
        unique.push(item);
      }
    }
    if (unique.length === 0) return;
    const clean = unique.filter((item) => !input.buffers.isDirty(item));
    if (clean.length > 0) {
      batch(() => {
        for (const item of clean) input.closeTab(item);
      });
    }
    const dirty = unique.filter((item) => input.buffers.isDirty(item));
    if (dirty.length === 0) return;
    queuedCloseTabs = dirty.slice(1);
    pending.set({ kind: "close-tab", path: dirty[0] });
    confirmDiscard.set(true);
  }

  function requestCloseOthers(keepPath: string, openTabs: readonly string[]) {
    requestCloseTabs(openTabs.filter((item) => item !== keepPath));
  }

  function keepEditing() {
    const leaving = pending()?.kind === "quit";
    queuedCloseTabs = [];
    confirmDiscard.set(false);
    pending.set(null);
    input.leaveSignal.set(null);
    if (leaving) Application.cancelQuitRequest();
  }

  function advanceQueue() {
    while (queuedCloseTabs.length > 0) {
      const next = queuedCloseTabs.shift()!;
      if (input.buffers.isDirty(next)) {
        pending.set({ kind: "close-tab", path: next });
        confirmDiscard.set(true);
        return;
      }
      input.closeTab(next);
    }
  }

  function discardAndContinue() {
    const next = pending();
    confirmDiscard.set(false);
    pending.set(null);
    if (!next) return;
    if (next.kind === "close-tab") {
      input.buffers.discard(next.path);
      input.closeTab(next.path);
      advanceQueue();
      return;
    }
    input.buffers.discardAll();
    input.unsavedSignal.set(false);
    if (next.kind === "quit") {
      const onQuit = untracked(input.leaveSignal)?.then;
      input.leaveSignal.set(null);
      if (onQuit) onQuit();
      else Application.quit();
      return;
    }
    input.releaseLeave();
  }

  async function saveAndContinue() {
    const next = pending();
    if (!next) return;
    if (next.kind === "close-tab") {
      const ok = await input.buffers.save(next.path);
      if (!ok) return;
      confirmDiscard.set(false);
      pending.set(null);
      input.closeTab(next.path);
      advanceQueue();
      return;
    }
    const ok = await input.buffers.saveAll();
    if (!ok) return;
    confirmDiscard.set(false);
    pending.set(null);
    input.unsavedSignal.set(false);
    if (next.kind === "quit") {
      const onQuit = untracked(input.leaveSignal)?.then;
      input.leaveSignal.set(null);
      if (onQuit) onQuit();
      else Application.quit();
      return;
    }
    input.releaseLeave();
  }

  return {
    confirmDiscard,
    pending,
    requestCloseTab,
    requestCloseTabs,
    requestCloseOthers,
    keepEditing,
    discardAndContinue,
    saveAndContinue,
  };
}
