import { signal, token, View } from "nsh";
import { Button } from "nsh/base";
import type { TransferTaskSnapshot } from "termlevel/native";
import { IconButton } from "../shared/controls";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import type { TransferStore } from "./store";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function statusLine(task: TransferTaskSnapshot): string {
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

function progressRatio(task: TransferTaskSnapshot): number {
  if (task.status === "completed") return 1;
  if (task.bytesTotal > 0) return Math.min(1, Math.max(0, task.bytesDone / task.bytesTotal));
  if (task.filesTotal > 0) return Math.min(1, Math.max(0, (task.filesDone + task.filesSkipped) / task.filesTotal));
  return 0;
}

/** Lightweight bottom-right floating transfer progress card (hidden when empty). */
export function TransfersOverlay(props: {
  store: TransferStore;
  hostLabel?: (hostId: string) => string | undefined;
}) {
  const collapsed = signal(false);
  const store = props.store;

  const isActive = (status: string) => status === "scanning" || status === "awaiting_confirm" || status === "running";

  return <If when={store.tasks().length > 0}>
    <View testID="transfers-overlay"
      class="absolute bottom-3 right-3 w-[340px] flex-col overflow-hidden rounded-(--radius-dialog) border border-border bg-popover"
      style={{ zIndex: 45 }}>
      <View class="h-8 flex-row items-center gap-1.5 border-b border-border bg-editor-tab-bar px-2.5">
        <Icon name={store.activeCount() > 0 ? "upload" : "check"} size={13}
          color={store.activeCount() > 0 ? token("primary") : token("muted-foreground")} />
        <Type role="caption" tone="foreground" class="min-w-0 flex-1 font-medium" lines={1}>
          {store.activeCount() > 0
            ? `Transfers (${store.activeCount()} active)`
            : `Transfers (${store.tasks().length})`}
        </Type>
        <If when={store.finishedCount() > 0}>
          <Button testID="transfers-clear" accessibilityLabel="Clear finished transfers"
            class="rounded-(--radius-control) px-1.5 py-0.5 hover:bg-control-hover"
            onPress={store.clearFinished}>
            <Type role="caption" tone="muted-foreground">Clear</Type>
          </Button>
        </If>
        <IconButton compact icon={collapsed() ? "up" : "down"}
          label={collapsed() ? "Expand transfers" : "Collapse transfers"}
          testID="transfers-toggle"
          onPress={() => collapsed.set(!collapsed())} />
      </View>

      <If when={!collapsed()}>
        <View class="max-h-[260px] flex-col overflow-hidden">
          <Each of={store.tasks().slice(0, 6)}>{(task, index) => {
            const active = () => isActive(task().status);
            const host = () => {
              const hid = task().hostId;
              if (!hid || hid === "local") return "This Mac";
              return props.hostLabel?.(hid) ?? hid;
            };
            const ratio = () => progressRatio(task());
            const failed = () => task().status === "failed";
            return <View testID={`transfer-row-${task().id}`}
              class={index() > 0 ? "flex-col gap-1 border-t border-border px-2.5 py-2" : "flex-col gap-1 px-2.5 py-2"}>
              <View class="flex-row items-center gap-1.5">
                <Icon name={task().direction === "download" ? "download" : "upload"} size={12}
                  color={failed() ? token("destructive") : active() ? token("primary") : token("muted-foreground")} />
                <Type role="body" tone="foreground" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">
                  {task().label}
                </Type>
                <Type role="caption" tone="muted-foreground" class="shrink-0" lines={1}>
                  {host()}
                </Type>
                <If when={active()}>
                  <IconButton compact icon="close" label="Cancel transfer"
                    testID={`transfer-cancel-${task().id}`}
                    onPress={() => store.cancel(task().id)} />
                </If>
                <If when={!active() && task().status === "completed" && !!task().localRevealPath}>
                  <IconButton compact icon="finder" label="Reveal in Finder"
                    testID={`transfer-reveal-${task().id}`}
                    onPress={() => store.revealLocal(task().localRevealPath!)} />
                </If>
                <If when={!active() && (task().status === "failed" || task().status === "cancelled") && task().canRetry}>
                  <IconButton compact icon="refresh" label="Retry transfer"
                    testID={`transfer-retry-${task().id}`}
                    onPress={() => store.retry(task().id)} />
                </If>
                <If when={!active()}>
                  <IconButton compact icon="close" label="Dismiss transfer"
                    testID={`transfer-dismiss-${task().id}`}
                    onPress={() => store.dismiss(task().id)} />
                </If>
              </View>

              <If when={active() || task().status === "completed"}>
                <View class="h-1 w-full overflow-hidden rounded-full bg-muted">
                  <View class={task().status === "completed" ? "h-full bg-git-added" : "h-full bg-primary"}
                    style={{ width: `${Math.round(ratio() * 100)}%` }} />
                </View>
              </If>

              <Type role="caption" tone={failed() ? "destructive" : "muted-foreground"} lines={1} overflow="ellipsis-middle">
                {task().status === "running" && task().currentFile && task().filesTotal > 1
                  ? `${statusLine(task())} · ${task().currentFile}`
                  : statusLine(task())}
              </Type>
            </View>;
          }}</Each>
        </View>
      </If>
    </View>
  </If>;
}
