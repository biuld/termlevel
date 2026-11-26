import { cleanup, effect, signal, untracked, type Signal } from "nsh";
import { Application } from "nsh/desktop";
import type { FilesLeave } from "../../workspace/state/files";

export type PendingLeave =
  | { kind: "select"; id: string }
  | { kind: "quit" }
  | { kind: "hide"; id: string }
  | { kind: "close"; id: string };

export function createLeaveGuard(input: {
  dirty: () => boolean;
  isClean: () => boolean;
  filesUnsaved: Signal<boolean>;
  filesLeave: Signal<FilesLeave | null>;
  releaseFiles: () => void;
  onSelected: (path: string | null) => void;
}) {
  const confirmDiscard = signal(false);
  const pending = signal<PendingLeave | null>(null);

  effect(() => { input.filesUnsaved.set(input.dirty()); });
  cleanup(() => input.filesUnsaved.set(false));

  effect(() => {
    const leave = input.filesLeave();
    if (!leave || untracked(() => pending()?.kind === "quit")) return;
    pending.set({ kind: leave.action, id: leave.id });
    confirmDiscard.set(true);
  });

  effect(() => {
    Application.setQuitRequestOptions({ mainWindowClose: true });
    const stop = Application.on("quitRequest", () => {
      if (untracked(input.isClean)) {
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

  function requestSelect(id: string) {
    pending.set({ kind: "select", id });
    confirmDiscard.set(true);
  }

  function keepEditing() {
    const leaving = pending()?.kind === "quit";
    confirmDiscard.set(false);
    pending.set(null);
    input.filesLeave.set(null);
    if (leaving) Application.cancelQuitRequest();
  }

  function finishLeave() {
    const next = pending();
    confirmDiscard.set(false);
    pending.set(null);
    input.filesUnsaved.set(false);
    if (next?.kind === "select") {
      input.filesLeave.set(null);
      input.onSelected(next.id);
      return;
    }
    if (next?.kind === "quit") {
      input.filesLeave.set(null);
      Application.quit();
      return;
    }
    input.releaseFiles();
  }

  return { confirmDiscard, pending, requestSelect, keepEditing, finishLeave };
}
