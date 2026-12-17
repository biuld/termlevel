import { token, View, type ViewRef } from "nsh";
import type { TransferTaskSnapshot } from "termlevel/native";
import { IconButton } from "../shared/controls";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import { formatBytes, type TransferStore } from "../transfers";
import type { NotificationCenter, ToastNotice } from "./notifications";

/** Builds a transient toast payload when a background transfer fails or finishes in the workspace. */
export function transferFinishedToast(task: TransferTaskSnapshot): ToastNotice | null {
  if (task.status === "failed") {
    return {
      level: "error",
      title: task.direction === "download" ? "Download failed" : "Upload failed",
      body: `${task.label} · ${task.error ?? "Transfer failed"}`,
    };
  }
  if (task.status === "completed" && task.kind === "workspace") {
    return {
      level: "success",
      title: task.direction === "download" ? "Download complete" : "Upload complete",
      body: `${task.label} · ${formatBytes(task.bytesTotal)}`,
    };
  }
  return null;
}

/** Title-bar bell button with unread dot and inline active-transfer progress track. */
export function NotificationBell(props: {
  notifications: NotificationCenter;
  transfers: TransferStore;
  open: () => boolean;
  onToggle: () => void;
  anchorRef: (ref: ViewRef | undefined) => void;
}) {
  const bellLabel = () => {
    const active = props.transfers.activeCount();
    const unread = props.notifications.unread();
    const unseen = props.transfers.unseenCount();
    const parts: string[] = [];
    if (active > 0) {
      const pct = props.transfers.aggregateProgress();
      parts.push(pct != null && pct > 0
        ? `${active} ${active === 1 ? "transfer" : "transfers"} · ${Math.round(pct * 100)}%`
        : `${active} active ${active === 1 ? "transfer" : "transfers"}`);
    }
    if (unread > 0) parts.push(`${unread} unread`);
    else if (unseen > 0) parts.push(`${unseen} finished`);
    return parts.length > 0 ? `Notifications (${parts.join(" · ")})` : "Notifications";
  };

  return <View ref={props.anchorRef} class="relative">
    <IconButton icon="bell" tooltipPlacement="bottom" label={bellLabel()} testID="notifications"
      color={props.transfers.activeCount() > 0 ? token("primary") : undefined}
      selected={props.open()} hasPopup expanded={props.open()}
      onPress={props.onToggle} />
    <If when={props.notifications.unread() > 0 || props.transfers.unseenCount() > 0}>
      <View testID="notifications-unread" class="absolute right-0 top-0 h-2 w-2 rounded-full bg-primary" style={{ pointerEvents: "none" }} />
    </If>
    <If when={props.transfers.activeCount() > 0}>
      <View testID="notifications-transfer-progress"
        class="absolute bottom-0.5 left-1 right-1 h-0.5 overflow-hidden rounded-full bg-muted"
        style={{ pointerEvents: "none" }}>
        <View class="h-full rounded-full bg-primary"
          style={{ width: `${Math.max(15, Math.round((props.transfers.aggregateProgress() ?? 0) * 100))}%` }} />
      </View>
    </If>
  </View>;
}

/** Transient top-right notification toast for completed operations and failures. */
export function NotificationToast(props: {
  notifications: NotificationCenter;
  windowWidth: () => number;
}) {
  return <If when={props.notifications.toast()}>{(notice) => {
    const toastIcon = () => notice().level === "error" ? "xCircle"
      : notice().git?.action === "fetch" ? "gitFetch"
      : notice().git?.action === "pull" ? "gitPull"
      : notice().git?.action === "push" ? "gitPush"
      : notice().level === "success" ? "check" : "info";
    const toastTone = () => notice().level === "error" ? "destructive"
      : notice().level === "success" ? "notification-success" : "notification-info";
    const toastTint = () => notice().level === "error" ? "bg-notification-error-muted"
      : notice().level === "success" ? "bg-notification-success-muted" : "bg-notification-info-muted";
    return <View testID="notification-toast" role={notice().level === "error" ? "alert" : "status"}
      class="absolute flex-row items-center gap-2.5 rounded-(--radius-overlay) border border-border bg-popover px-3 py-2.5"
      style={{ top: token("height-titlebar") + token("gap-pane"), right: token("gap-pane"), width: Math.min(360, props.windowWidth() - 2 * token("gap-pane")), zIndex: 100, boxShadow: [{ x: 0, y: 8, blur: 24, color: token("panel-shadow") }] }}>
      <View class={`h-7 w-7 shrink-0 items-center justify-center rounded-(--radius-tab) ${toastTint()}`}>
        <Icon name={toastIcon()} size={15} color={token(toastTone())} />
      </View>
      <View class="min-w-0 flex-1 gap-0.5">
        <Type role="body" class="font-semibold" tone="popover-foreground" lines={1}>{notice().title}</Type>
        <If when={!!notice().body}><Type role="caption" tone="muted-foreground" lines={2}>{notice().body}</Type></If>
      </View>
      <IconButton icon="close" label="Dismiss notification" testID="toast-dismiss" onPress={props.notifications.dismissToast} />
    </View>;
  }}</If>;
}
