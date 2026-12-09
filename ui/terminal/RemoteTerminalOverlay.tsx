import { token, View } from "nsh";
import { Action } from "../shared/controls";
import { Icon, type IconName } from "../shared/icons";
import { Type } from "../shared/type";
import type { HostVisualState } from "../workspace/Sidebar";

/**
 * Full-surface placeholder or non-destructive top banner for local or remote
 * terminals whose daemon connection dropped/is reconnecting or whose session ended.
 */
export function RemoteTerminalOverlay(props: {
  mode: "card" | "banner";
  kind: "disconnected" | "missing";
  isLocal?: boolean;
  hostLabel: string;
  hostIcon: IconName;
  hostState: HostVisualState;
  hostError?: string | null;
  connectStage?: string | null;
  connectionLost?: boolean;
  reconnecting?: boolean;
  reconnectAttempt?: number;
  reconnectMaxAttempts?: number;
  onReconnect: () => void;
  onStartNew: () => void;
  onClose: () => void;
}) {
  const connecting = () => props.hostState === "connecting";
  const isError = () => props.hostState === "error";
  const attemptSuffix = () =>
    props.reconnecting && props.reconnectAttempt
      ? ` (attempt ${props.reconnectAttempt}/${props.reconnectMaxAttempts ?? 5})`
      : "";
  const connectHeadline = () => {
    if (props.isLocal) {
      if (connecting()) return `Restarting local termleveld${attemptSuffix()}…`;
      if (props.reconnecting) return `Local daemon disconnected · Reconnecting${attemptSuffix()}…`;
      if (isError()) return "Could not reconnect to local termleveld";
      return "Local daemon disconnected";
    }
    if (connecting()) {
      if (props.connectStage === "daemon") return `Starting termleveld on ${props.hostLabel}…`;
      return props.connectionLost
        ? `Reconnecting to ${props.hostLabel}${attemptSuffix()}…`
        : `Connecting to ${props.hostLabel}…`;
    }
    if (props.reconnecting) {
      return `Connection to ${props.hostLabel} lost · Reconnecting${attemptSuffix()}…`;
    }
    if (isError()) return `Could not connect to ${props.hostLabel}`;
    if (props.connectionLost) return `Connection to ${props.hostLabel} lost`;
    return `Disconnected from ${props.hostLabel}`;
  };

  if (props.mode === "banner") {
    return <View
      testID="remote-terminal-banner"
      class="absolute left-2 right-2 top-2 flex-row items-center justify-between gap-2 rounded-(--radius-control) border border-border bg-popover px-3 py-1.5"
      style={{ zIndex: 15, boxShadow: [{ x: 0, y: 4, blur: 16, color: token("panel-shadow") }] }}
    >
      <View class="min-w-0 flex-1 flex-row items-center gap-2">
        <Icon
          name={props.hostIcon}
          size={13}
          color={token(connecting() || props.reconnecting ? "primary" : isError() ? "destructive" : "subtle-foreground")}
        />
        <Type role="caption" tone={isError() && !props.reconnecting ? "destructive" : "foreground"} lines={1} class="min-w-0 flex-1">
          {connecting() || props.reconnecting
            ? connectHeadline()
            : isError() && props.hostError
              ? `${connectHeadline()} · ${props.hostError}`
              : props.isLocal
                ? `${connectHeadline()} · Reconnect to recover sessions`
                : `${connectHeadline()} · Remote session stays running`}
        </Type>
      </View>
      <Action
        testID="remote-terminal-reconnect"
        primary={!connecting()}
        disabled={connecting()}
        onPress={props.onReconnect}
      >
        {connecting() ? "Connecting…" : props.reconnecting ? "Reconnect now" : "Reconnect"}
      </Action>
    </View>;
  }

  if (props.kind === "missing") {
    const heading = props.isLocal
      ? "Session ended after daemon restart"
      : `Session ended on ${props.hostLabel}`;
    const body = props.isLocal
      ? "The local terminal daemon restarted and this session ended. Start a new terminal in this slot or close the tab."
      : `This terminal session is no longer running on ${props.hostLabel}. Start a new terminal in this slot or close the tab.`;
    return <View
      testID="remote-terminal-missing"
      class="flex-1 items-center justify-center gap-3 bg-terminal-background px-6"
    >
      <View class="h-10 w-10 items-center justify-center rounded-(--radius-panel) border border-border bg-muted">
        <Icon name="terminal" size={18} color={token("subtle-foreground")} />
      </View>
      <Type role="heading">{heading}</Type>
      <Type role="body" tone="muted-foreground" class="max-w-[380px] text-center">
        {body}
      </Type>
      <View class="flex-row items-center gap-2">
        <Action primary testID="remote-terminal-start-new" onPress={props.onStartNew}>
          Start new terminal
        </Action>
        <Action testID="remote-terminal-close" onPress={props.onClose}>
          Close
        </Action>
      </View>
    </View>;
  }

  return <View
    testID="remote-terminal-disconnected"
    class="flex-1 items-center justify-center gap-3 bg-terminal-background px-6"
  >
    <View class="h-10 w-10 items-center justify-center rounded-(--radius-panel) border border-border bg-muted">
      <Icon
        name={props.hostIcon}
        size={18}
        color={token(connecting() || props.reconnecting ? "primary" : isError() ? "destructive" : "subtle-foreground")}
      />
    </View>
    <Type role="heading">{connectHeadline()}</Type>
    <Type role="body" tone={isError() && !props.reconnecting ? "destructive" : "muted-foreground"} class="max-w-[400px] text-center" lines={3}>
      {isError() && props.hostError
        ? props.hostError
        : props.isLocal
          ? "Reconnect to restart the local terminal daemon and recover your workspace."
          : "Remote sessions stay running on the host. Reconnect to reattach this terminal."}
    </Type>
    <Action
      primary
      testID="remote-terminal-reconnect"
      disabled={connecting()}
      onPress={props.onReconnect}
    >
      {connecting() ? "Connecting…" : props.reconnecting ? "Reconnect now" : isError() || props.connectionLost ? "Reconnect" : "Connect"}
    </Action>
  </View>;
}
