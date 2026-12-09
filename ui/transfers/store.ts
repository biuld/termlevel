import { cleanup, computed, signal } from "nsh";
import { Transfers, type TransferTaskSnapshot } from "termlevel/native";

export interface TransferStore {
  tasks: () => TransferTaskSnapshot[];
  activeCount: () => number;
  finishedCount: () => number;
  pendingPromptTask: () => TransferTaskSnapshot | null;
  cancel: (id: string) => void;
  retry: (id: string) => void;
  dismiss: (id: string) => void;
  clearFinished: () => void;
  resolvePrompt: (id: string, decision: string) => void;
  revealLocal: (path: string) => void;
}

const ACTIVE_STATUSES = new Set(["scanning", "awaiting_confirm", "running"]);

/** Subscribes reactively to native `Transfers` task snapshots (no-op in preview). */
export function createTransferStore(preview: boolean): TransferStore {
  const tasks = signal<TransferTaskSnapshot[]>([]);

  if (!preview) {
    let closed = false;
    const watchId = Transfers.watchOpen();
    void (async () => {
      while (!closed) {
        try {
          const next = await Transfers.watchNext(watchId);
          if (closed) break;
          tasks.set(next);
        } catch {
          break;
        }
      }
    })();
    cleanup(() => {
      closed = true;
      Transfers.watchClose(watchId);
    });
  }

  const activeCount = computed(() => tasks().filter((t) => ACTIVE_STATUSES.has(t.status)).length);
  const finishedCount = computed(() => tasks().filter((t) => !ACTIVE_STATUSES.has(t.status)).length);
  const pendingPromptTask = computed(() => tasks().find((t) => t.status === "awaiting_confirm" && !!t.pendingPrompt) ?? null);

  return {
    tasks,
    activeCount,
    finishedCount,
    pendingPromptTask,
    cancel: (id) => { if (!preview) Transfers.cancel(id); },
    retry: (id) => { if (!preview) { try { Transfers.retry(id); } catch {} } },
    dismiss: (id) => { if (!preview) Transfers.dismiss(id); },
    clearFinished: () => { if (!preview) Transfers.clearFinished(); },
    resolvePrompt: (id, decision) => { if (!preview) { try { Transfers.resolvePrompt(id, decision); } catch {} } },
    revealLocal: (path) => { if (!preview) void Transfers.revealLocal(path); },
  };
}
