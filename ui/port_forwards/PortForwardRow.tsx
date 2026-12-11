import { signal, token, View } from "nsh";
import { Switch } from "nsh/base";
import { Action, IconButton } from "../shared/controls";
import { Type } from "../shared/type";
import { formatForwardBytes, forwardDisplayUrl, type PortForwardItem } from "./store";

export function PortForwardRow(props: {
  item: () => PortForwardItem;
  preview: boolean;
  onToggle: () => void;
  onAutoStartChange: (enabled: boolean) => void;
  onAssignFreePort: () => void;
  onOpenBrowser: () => void;
  onCopy: () => Promise<void>;
  onRemove: () => void;
}) {
  const copied = signal(false);
  let copyTimer: ReturnType<typeof setTimeout> | null = null;

  const item = props.item;
  const active = () => item().status === "active";
  const waiting = () => item().status === "waiting_host";
  const isError = () => item().status === "error";
  const enabled = () => active() || waiting();
  const displayLocalPort = () => {
    const it = item();
    if (it.boundPort != null) return String(it.boundPort);
    return it.localPort === 0 ? "auto" : String(it.localPort);
  };
  const mappingText = () => {
    const it = item();
    const lhsHost = it.localHost === "::1" ? "[::1]" : it.localHost;
    const rhsHost = it.remoteHost.includes(":") ? `[${it.remoteHost}]` : it.remoteHost;
    return `${lhsHost}:${displayLocalPort()} → ${rhsHost}:${it.remotePort}`;
  };
  const statusDot = () => {
    if (active()) return token("notification-success");
    if (waiting()) return token("notification-warning");
    if (isError()) return token("destructive");
    return token("subtle-foreground");
  };
  const statusSummary = () => {
    const it = item();
    if (props.preview) return "Preview mode";
    if (it.status === "active") {
      const parts: string[] = [];
      if (it.activeConnections > 0) {
        parts.push(it.activeConnections === 1 ? "1 active conn" : `${it.activeConnections} active conns`);
      } else {
        parts.push("Listening");
      }
      const totalBytes = it.bytesSent + it.bytesReceived;
      if (totalBytes > 0) parts.push(formatForwardBytes(totalBytes));
      else if (it.totalConnections > 0) parts.push(`${it.totalConnections} total`);
      if (it.localPort === 0 && it.boundPort != null) parts.push("auto port");
      return parts.join(" · ");
    }
    if (it.status === "waiting_host") return "Waiting for host connection";
    if (it.status === "error") return "Error";
    return "Stopped";
  };

  function handleCopy() {
    void props.onCopy().then(() => {
      copied.set(true);
      if (copyTimer !== null) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copied.set(false);
        copyTimer = null;
      }, 1400);
    });
  }

  return <View
    testID={`port-forward-row-${item().id}`}
    class="gap-2 rounded-(--radius-tab) border border-border bg-sidebar px-3 py-2.5"
  >
    <View class="flex-row items-center justify-between gap-2">
      <View class="min-w-0 flex-1 gap-0.5">
        <View class="flex-row items-center gap-1.5">
          <View class="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: statusDot() }} />
          <Type role="mono" class="min-w-0 flex-1 font-medium" lines={1}>{mappingText()}</Type>
          <If when={item().localHost === "0.0.0.0"}>
            <View class="h-4 shrink-0 items-center justify-center rounded-full border border-notification-warning/40 bg-notification-warning/12 px-1.5">
              <Type role="caption" tone="git-modified" class="font-medium">LAN</Type>
            </View>
          </If>
          <If when={!!item().label}>
            <View class="h-4 shrink-0 items-center justify-center rounded-full border border-border bg-chrome px-1.5">
              <Type role="caption" tone="muted-foreground" lines={1}>{item().label}</Type>
            </View>
          </If>
        </View>
        <View class="flex-row items-center gap-2 pl-3.5">
          <Type role="caption" tone={isError() ? "destructive" : "muted-foreground"} lines={1}>
            {statusSummary()}
          </Type>
          <If when={item().autoStart}>
            <Type role="caption" tone="subtle-foreground" lines={1}>· Auto-start</Type>
          </If>
        </View>
      </View>

      <View class="shrink-0 flex-row items-center gap-1">
        <If when={active()}>
          <IconButton
            compact
            icon="externalLink"
            label={`Open ${forwardDisplayUrl(item())}`}
            testID={`port-forward-open-${item().id}`}
            onPress={props.onOpenBrowser}
          />
          <IconButton
            compact
            icon={copied() ? "check" : "copy"}
            label={copied() ? "Copied" : `Copy ${forwardDisplayUrl(item())}`}
            testID={`port-forward-copy-${item().id}`}
            onPress={handleCopy}
          />
        </If>
        <Switch
          testID={`port-forward-toggle-${item().id}`}
          accessibilityLabel={`Toggle forward ${mappingText()}`}
          checked={enabled()}
          disabled={props.preview}
          onChange={() => props.onToggle()}
          class="mx-1 shrink-0"
          trackClass="h-4 w-7 rounded-full bg-muted p-0.5 checked:bg-primary transition-colors"
          thumbClass="h-3 w-3 rounded-full bg-background checked:translate-x-3 transition-transform"
        />
        <IconButton
          compact
          icon="trash"
          label="Remove port forward"
          testID={`port-forward-remove-${item().id}`}
          onPress={props.onRemove}
        />
      </View>
    </View>

    <If when={!!item().error}>
      <View class="flex-row items-center justify-between gap-2 rounded-(--radius-control) border border-destructive/30 bg-destructive/8 px-2.5 py-1.5">
        <Type role="caption" tone="destructive" class="min-w-0 flex-1" lines={2}>
          {item().error}
        </Type>
        <If when={item().errorCode === "port_in_use"}>
          <Action testID={`port-forward-auto-port-${item().id}`} onPress={props.onAssignFreePort}>
            Use free port
          </Action>
        </If>
      </View>
    </If>

    <View class="flex-row items-center justify-between border-t border-border/50 pt-1.5">
      <Type role="caption" tone="subtle-foreground">Start automatically when host connects</Type>
      <Switch
        testID={`port-forward-autostart-${item().id}`}
        accessibilityLabel="Auto-start port forward on connect"
        checked={item().autoStart}
        onChange={({ checked }) => props.onAutoStartChange(checked)}
        class="shrink-0"
        trackClass="h-4 w-7 rounded-full bg-muted p-0.5 checked:bg-primary transition-colors"
        thumbClass="h-3 w-3 rounded-full bg-background checked:translate-x-3 transition-transform"
      />
    </View>
  </View>;
}
