import { token, View } from "nsh";
import { Button } from "nsh/base";
import type { TransferTaskSnapshot } from "termlevel/native";
import { IconButton } from "../shared/controls";
import { Icon, type IconName } from "../shared/icons";
import { Type } from "../shared/type";
import { isTransferActive, transferProgressRatio, transferStatusLine } from "../transfers";

export function TransferRow(props: {
  task: TransferTaskSnapshot;
  hostLabel?: string;
  onCancel: () => void;
  onRetry: () => void;
  onDismiss: () => void;
  onReveal: (path: string) => void;
}) {
  const active = () => isTransferActive(props.task.status);
  const failed = () => props.task.status === "failed";
  const completed = () => props.task.status === "completed";
  const waiting = () => props.task.status === "awaiting_confirm";
  const ratio = () => transferProgressRatio(props.task);

  const category = () => {
    const dl = props.task.direction === "download";
    switch (props.task.status) {
      case "scanning": return dl ? "Preparing download" : "Preparing upload";
      case "awaiting_confirm": return "Needs confirmation";
      case "running": return dl ? "Downloading" : "Uploading";
      case "completed": return dl ? "Downloaded" : "Uploaded";
      case "cancelled": return "Cancelled";
      default: return dl ? "Download failed" : "Upload failed";
    }
  };

  const icon = (): IconName => {
    if (failed()) return "xCircle";
    if (waiting()) return "alert";
    return props.task.direction === "download" ? "download" : "upload";
  };

  const tone = () => failed() ? "destructive"
    : waiting() ? "notification-warning"
    : completed() ? "notification-success"
    : props.task.status === "cancelled" ? "muted-foreground"
    : "notification-info";

  const tint = () => failed() ? "bg-notification-error-muted"
    : waiting() ? "bg-notification-warning-muted"
    : completed() ? "bg-notification-success-muted"
    : props.task.status === "cancelled" ? "bg-muted"
    : "bg-notification-info-muted";

  const origin = () => props.hostLabel ? `${props.hostLabel} · Transfer` : "Transfer";
  const canReveal = () => !active() && completed() && !!props.task.localRevealPath;
  const canRetry = () => !active() && (failed() || props.task.status === "cancelled") && props.task.canRetry;
  const hasFooter = () => active() || canReveal() || canRetry();

  const detailLine = () => {
    const base = transferStatusLine(props.task);
    if (props.task.status === "running" && props.task.currentFile && props.task.filesTotal > 1) {
      return `${base} · ${props.task.currentFile}`;
    }
    if (!active() && !failed() && props.task.targetLabel) {
      return `${props.task.targetLabel} · ${base}`;
    }
    return base;
  };

  return <View class="flex-row items-start gap-3 px-3 py-3">
    <View testID={`transfer-icon-${props.task.id}`} accessibilityLabel={category()} role="image"
      class={`mt-0.5 shrink-0 items-center justify-center rounded-(--radius-dialog) ${tint()}`}
      style={{ width: token("size-notification-icon"), height: token("size-notification-icon") }}>
      <Icon name={icon()} size={18} color={token(tone())} />
    </View>
    <View class="min-w-0 flex-1 gap-1 overflow-hidden">
      <View class="min-w-0 flex-row items-center gap-2">
        <Type role="caption" class="min-w-0 flex-1" lines={1}>{origin()} · {category()}</Type>
        <If when={props.task.createdAt > 0}>
          <Type role="caption" tone="subtle-foreground">
            {new Date(props.task.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
          </Type>
        </If>
        <If when={!hasFooter()}>
          <IconButton icon="close" label={`Dismiss ${props.task.label} transfer`}
            testID={`transfer-dismiss-${props.task.id}`} onPress={props.onDismiss} />
        </If>
      </View>

      <Type testID={`transfer-content-${props.task.id}`} role="body" class="min-w-0 font-semibold" tone="popover-foreground"
        lines={1} overflow="ellipsis-middle">
        {props.task.label}
      </Type>

      <If when={active()}>
        <View testID={`transfer-progress-${props.task.id}`} class="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <View class={waiting() ? "h-full rounded-full bg-notification-warning" : "h-full rounded-full bg-primary"}
            style={{ width: `${Math.max(props.task.status === "scanning" ? 12 : 0, Math.round(ratio() * 100))}%` }} />
        </View>
      </If>

      <Type role={failed() ? "body" : "caption"} tone={failed() ? "destructive" : "muted-foreground"}
        lines={failed() ? 2 : 1} overflow="ellipsis-middle">
        {detailLine()}
      </Type>

      <If when={hasFooter()}>
        <View class="mt-1 min-w-0 flex-row items-center gap-1">
          <If when={active()}>
            <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">
              {props.task.targetLabel}
            </Type>
            <Button testID={`transfer-cancel-${props.task.id}`}
              accessibilityLabel={`Cancel ${props.task.label} transfer`}
              onPress={props.onCancel}
              class="shrink-0 rounded-(--radius-control) px-1.5 py-1 hover:bg-control-hover focus-visible:ring-2 ring-ring">
              <Type role="caption">Cancel</Type>
            </Button>
          </If>
          <If when={!active()}>
            <If when={canReveal()}>
              <Button testID={`transfer-reveal-${props.task.id}`}
                accessibilityLabel={`Reveal ${props.task.label} in Finder`}
                onPress={() => props.onReveal(props.task.localRevealPath!)}
                class="shrink-0 flex-row items-center gap-1 rounded-(--radius-control) px-1.5 py-1 hover:bg-control-hover focus-visible:ring-2 ring-ring">
                <Icon name="finder" size={12} />
                <Type role="caption">Reveal in Finder</Type>
              </Button>
            </If>
            <If when={canRetry()}>
              <Button testID={`transfer-retry-${props.task.id}`}
                accessibilityLabel={`Retry ${props.task.label} transfer`}
                onPress={props.onRetry}
                class="shrink-0 flex-row items-center gap-1 rounded-(--radius-control) px-1.5 py-1 hover:bg-control-hover focus-visible:ring-2 ring-ring">
                <Icon name="refresh" size={12} />
                <Type role="caption">Retry</Type>
              </Button>
            </If>
            <View class="flex-1" />
            <IconButton icon="close" label={`Dismiss ${props.task.label} transfer`}
              testID={`transfer-dismiss-${props.task.id}`} onPress={props.onDismiss} />
          </If>
        </View>
      </If>
    </View>
  </View>;
}
