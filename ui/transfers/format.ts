import type { TransferTaskSnapshot } from "termlevel/native";

const ACTIVE_STATUSES = new Set(["scanning", "awaiting_confirm", "running"]);

/** True while a transfer task is still in progress or awaiting user input. */
export function isTransferActive(status: string): boolean {
  return ACTIVE_STATUSES.has(status);
}

/** Human-readable binary byte size (B / KB / MB / GB). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

/** Progress ratio in `[0, 1]` for a single transfer task. */
export function transferProgressRatio(task: TransferTaskSnapshot): number {
  if (task.status === "completed") return 1;
  if (task.bytesTotal > 0) return Math.min(1, Math.max(0, task.bytesDone / task.bytesTotal));
  if (task.filesTotal > 0) return Math.min(1, Math.max(0, (task.filesDone + task.filesSkipped) / task.filesTotal));
  return 0;
}

/** Concise status summary for a transfer row (size, throughput, counts, or result). */
export function transferStatusLine(task: TransferTaskSnapshot): string {
  if (task.status === "scanning") return "Preparing…";
  if (task.status === "awaiting_confirm") {
    return task.pendingPrompt?.kind === "conflict" ? "Waiting for conflict choice…" : "Waiting for confirmation…";
  }
  if (task.status === "running") {
    const bytes = task.bytesTotal > 0 ? `${formatBytes(task.bytesDone)} / ${formatBytes(task.bytesTotal)}` : formatBytes(task.bytesDone);
    const rate = task.bytesPerSec > 0 ? ` · ${formatBytes(task.bytesPerSec)}/s` : "";
    const count = task.filesTotal > 1 ? ` · ${task.filesDone}/${task.filesTotal}` : "";
    return `${bytes}${rate}${count}`;
  }
  if (task.status === "completed") {
    const skipped = task.filesSkipped > 0 ? ` (${task.filesSkipped} skipped)` : "";
    return `${formatBytes(task.bytesTotal)}${skipped} · Done`;
  }
  if (task.status === "cancelled") return "Cancelled";
  return task.error ?? "Transfer failed";
}
