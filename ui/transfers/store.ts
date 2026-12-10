import { cleanup, computed, signal } from "nsh";
import { Transfers, type TransferTaskSnapshot } from "termlevel/native";
import { isTransferActive, transferProgressRatio } from "./format";

export interface TransferStoreOptions {
  /** Whether the notification center panel is currently open. */
  isOpen?: () => boolean;
  /** Called once when a task transitions to `"completed"` or `"failed"`. */
  onTaskFinished?: (task: TransferTaskSnapshot) => void;
}

export interface TransferStore {
  tasks: () => TransferTaskSnapshot[];
  activeCount: () => number;
  finishedCount: () => number;
  unseenCount: () => number;
  /** Aggregate progress in `[0, 1]` across active tasks, or `null` when idle. */
  aggregateProgress: () => number | null;
  pendingPromptTask: () => TransferTaskSnapshot | null;
  markSeen: () => void;
  cancel: (id: string) => void;
  retry: (id: string) => void;
  dismiss: (id: string) => void;
  clearFinished: () => void;
  resolvePrompt: (id: string, decision: string) => void;
  revealLocal: (path: string) => void;
}

/** Subscribes reactively to native `Transfers` task snapshots (no-op in preview). */
export function createTransferStore(preview: boolean, options: TransferStoreOptions = {}): TransferStore {
  const tasks = signal<TransferTaskSnapshot[]>([]);
  const unseenIds = signal<ReadonlySet<string>>(new Set());
  const previousStatus = new Map<string, string>();
  let seeded = false;

  function applySnapshot(next: TransferTaskSnapshot[]) {
    const currentIds = new Set(next.map((task) => task.id));
    let nextUnseen: Set<string> | null = null;
    const ensureUnseen = () => {
      if (!nextUnseen) nextUnseen = new Set(unseenIds());
      return nextUnseen;
    };

    for (const id of unseenIds()) {
      if (!currentIds.has(id)) ensureUnseen().delete(id);
    }

    const newlyFinished: TransferTaskSnapshot[] = [];
    for (const task of next) {
      const prev = previousStatus.get(task.id);
      if (seeded && (task.status === "completed" || task.status === "failed") && prev !== task.status) {
        newlyFinished.push(task);
        if (!options.isOpen?.()) ensureUnseen().add(task.id);
      }
      previousStatus.set(task.id, task.status);
    }
    for (const id of [...previousStatus.keys()]) {
      if (!currentIds.has(id)) previousStatus.delete(id);
    }
    seeded = true;

    if (nextUnseen) unseenIds.set(nextUnseen);
    tasks.set(next);
    for (const task of newlyFinished) options.onTaskFinished?.(task);
  }

  if (!preview) {
    let closed = false;
    const watchId = Transfers.watchOpen();
    void (async () => {
      while (!closed) {
        try {
          const next = await Transfers.watchNext(watchId);
          if (closed) break;
          applySnapshot(next);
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

  const activeCount = computed(() => tasks().filter((t) => isTransferActive(t.status)).length);
  const finishedCount = computed(() => tasks().filter((t) => !isTransferActive(t.status)).length);
  const unseenCount = computed(() => unseenIds().size);
  const aggregateProgress = computed(() => {
    const active = tasks().filter((t) => isTransferActive(t.status));
    if (active.length === 0) return null;
    let totalBytes = 0;
    let doneBytes = 0;
    for (const task of active) {
      if (task.bytesTotal > 0) {
        totalBytes += task.bytesTotal;
        doneBytes += Math.min(task.bytesDone, task.bytesTotal);
      }
    }
    if (totalBytes > 0) return Math.min(1, Math.max(0, doneBytes / totalBytes));
    const sum = active.reduce((acc, task) => acc + transferProgressRatio(task), 0);
    return sum / active.length;
  });
  const pendingPromptTask = computed(() => tasks().find((t) => t.status === "awaiting_confirm" && !!t.pendingPrompt) ?? null);

  return {
    tasks,
    activeCount,
    finishedCount,
    unseenCount,
    aggregateProgress,
    pendingPromptTask,
    markSeen: () => { if (unseenIds().size > 0) unseenIds.set(new Set()); },
    cancel: (id) => { if (!preview) Transfers.cancel(id); },
    retry: (id) => { if (!preview) { try { Transfers.retry(id); } catch {} } },
    dismiss: (id) => {
      if (unseenIds().has(id)) {
        const next = new Set(unseenIds());
        next.delete(id);
        unseenIds.set(next);
      }
      if (!preview) Transfers.dismiss(id);
    },
    clearFinished: () => {
      if (unseenIds().size > 0) unseenIds.set(new Set());
      if (!preview) Transfers.clearFinished();
    },
    resolvePrompt: (id, decision) => { if (!preview) { try { Transfers.resolvePrompt(id, decision); } catch {} } },
    revealLocal: (path) => { if (!preview) void Transfers.revealLocal(path); },
  };
}
