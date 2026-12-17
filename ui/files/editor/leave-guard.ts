import { batch, cleanup, effect, signal, untracked, type Signal } from "nsh";
import { Application } from "nsh/desktop";
import type { BufferStore } from "./buffer-store";
import type { PendingEditorLeave } from "./LeaveDialog";

export interface ExternalLeaveSignal {
  id?: string;
  action: "hide" | "close" | "switch" | "quit";
  then?: () => void;
}

/**
 * Coordinates unsaved-changes confirmation across single-tab closes, explicit
 * editor closes, and application quit requests for both Files and StandaloneEditor.
 */
export function createEditorLeaveGuard(input: {
  buffers: BufferStore;
  groupId?: () => string | undefined;
  active?: () => boolean;
  unsavedSignal: Signal<boolean>;
  dirtyPathsSignal?: Signal<ReadonlySet<string>>;
  onDirtyPathsChange?: (paths: ReadonlySet<string>) => void;
  leaveSignal: Signal<ExternalLeaveSignal | null>;
  releaseLeave: () => void;
  closeTab: (path: string) => void;
}) {
  const confirmDiscard = signal(false);
  const pending = signal<PendingEditorLeave | null>(null);
  let queuedCloseTabs: string[] = [];
  const isActive = () => input.active ? input.active() : true;

  // Keep per-scope dirty tracking synchronized even while hidden so sidebar
  // badges, close actions, and app quit guard every mounted editor reliably.
  // When per-group tracking (`onDirtyPathsChange`) is supplied, avoid mirroring
  // into the legacy global `unsavedSignal` so one group's dirty state never
  // bleeds into other groups' sidebar badges.
  effect(() => {
    const dirty = input.buffers.dirtyPaths();
    const dirtySet = new Set(dirty);
    if (input.onDirtyPathsChange) {
      input.onDirtyPathsChange(dirtySet);
    } else {
      input.unsavedSignal.set(dirty.length > 0);
      input.dirtyPathsSignal?.set(dirtySet);
    }
  });
  cleanup(() => {
    if (input.onDirtyPathsChange) {
      input.onDirtyPathsChange(new Set());
    } else {
      input.unsavedSignal.set(false);
      input.dirtyPathsSignal?.set(new Set());
    }
  });

  effect(() => {
    const leave = input.leaveSignal();
    if (!leave) return;
    const gid = input.groupId?.();
    if (gid !== undefined && leave.id !== undefined && leave.id !== gid) return;
    if (gid === undefined && !isActive()) return;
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
    if (input.onDirtyPathsChange) input.onDirtyPathsChange(new Set());
    else input.unsavedSignal.set(false);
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
    if (input.onDirtyPathsChange) input.onDirtyPathsChange(new Set());
    else input.unsavedSignal.set(false);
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
