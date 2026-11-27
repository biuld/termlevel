import { cleanup, effect, signal, untracked, type Signal } from "nsh";
import { Application } from "nsh/desktop";
import type { BufferStore } from "./buffer-store";
import type { PendingEditorLeave } from "./LeaveDialog";

export interface ExternalLeaveSignal {
  action: "hide" | "close";
}

/**
 * Coordinates unsaved-changes confirmation across single-tab closes, view
 * hide/close transitions, and application quit requests for both Files and
 * StandaloneEditor.
 */
export function createEditorLeaveGuard(input: {
  buffers: BufferStore;
  unsavedSignal: Signal<boolean>;
  leaveSignal: Signal<ExternalLeaveSignal | null>;
  releaseLeave: () => void;
  closeTab: (path: string) => void;
  closeOthers?: (keepPath: string) => void;
}) {
  const confirmDiscard = signal(false);
  const pending = signal<PendingEditorLeave | null>(null);
  let queuedCloseTabs: string[] = [];

  effect(() => { input.unsavedSignal.set(input.buffers.hasDirty()); });
  cleanup(() => input.unsavedSignal.set(false));

  effect(() => {
    const leave = input.leaveSignal();
    if (!leave || untracked(() => pending()?.kind === "quit")) return;
    pending.set({ kind: leave.action });
    confirmDiscard.set(true);
  });

  effect(() => {
    Application.setQuitRequestOptions({ mainWindowClose: true });
    const stop = Application.on("quitRequest", () => {
      if (!untracked(input.buffers.hasDirty)) {
        Application.quit();
        return;
      }
      pending.set({ kind: "quit" });
      confirmDiscard.set(true);
    });
    cleanup(() => {
      stop();
      Application.setQuitRequestOptions({ mainWindowClose: false });
    });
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

  function requestCloseOthers(keepPath: string, openTabs: readonly string[]) {
    const others = openTabs.filter((item) => item !== keepPath);
    const clean = others.filter((item) => !input.buffers.isDirty(item));
    for (const item of clean) input.closeTab(item);
    const dirty = others.filter((item) => input.buffers.isDirty(item));
    if (dirty.length === 0) return;
    queuedCloseTabs = dirty.slice(1);
    pending.set({ kind: "close-tab", path: dirty[0] });
    confirmDiscard.set(true);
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
      input.leaveSignal.set(null);
      Application.quit();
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
      input.leaveSignal.set(null);
      Application.quit();
      return;
    }
    input.releaseLeave();
  }

  return {
    confirmDiscard,
    pending,
    requestCloseTab,
    requestCloseOthers,
    keepEditing,
    discardAndContinue,
    saveAndContinue,
  };
}
