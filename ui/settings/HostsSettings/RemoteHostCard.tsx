import { token, View } from "nsh";
import { Switch } from "nsh/base";
import type { HostStatusInfo } from "termlevel/native";
import { Action } from "../../shared/controls";
import { hostIconName, hostStatusIconColor, resolveHostIconId, type HostVisualState } from "../../shared/host-icons";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { RemoteHostConfig } from "../../state";
import { HostErrorCard } from "./HostErrorCard";
import {
  formatEndpointDisplay,
  formatHostTargetSummary,
  hostStageText,
  normalizeHostRoute,
} from "./helpers";

/** Redesigned remote host card surfacing live Direct vs. Relay routing, RTT, and daemon health. */
export function RemoteHostCard(props: {
  host: RemoteHostConfig;
  allHosts: readonly RemoteHostConfig[];
  info: () => HostStatusInfo | undefined;
  busy: () => boolean;
  preview: boolean;
  autoConnect: boolean;
  localClientId: () => string | null;
  note: () => { ok: boolean; text: string } | null;
  onConnect: () => void;
  onDisconnect: () => void;
  onEdit: () => void;
  onRemove: () => void;
  onPortForwards?: () => void;
  activeForwards?: () => number;
  onAutoConnectChange: (enabled: boolean) => void;
}) {
  const { host } = props;
  const connected = () => !props.preview && props.info()?.state === "connected";
  const isError = () => !props.preview && !props.busy() && props.info()?.state === "error";
  const isStale = () => connected() && !!props.info()?.daemonStale;
  const routeMode = () => connected() ? normalizeHostRoute(props.info()?.transportMode) : null;
  const endpointDisplay = () => connected() ? formatEndpointDisplay(props.info()?.transportAddr) : null;
  const rttMs = () => {
    const val = props.info()?.rttMs;
    return connected() && typeof val === "number" && val > 0 ? val : null;
  };

  const visualState = (): HostVisualState => connected()
    ? "connected"
    : props.busy()
      ? "connecting"
      : isError()
        ? "error"
        : "disconnected";
  const iconColor = () => hostStatusIconColor(visualState());

  const targetSummary = formatHostTargetSummary(host.target, host.relayUrl);

  const routeBadgeLabel = () => {
    const mode = routeMode();
    if (!mode) return null;
    const base = mode === "direct" ? "Direct" : "Relay";
    const rtt = rttMs();
    return rtt != null ? `${base} · ${rtt} ms` : base;
  };

  const statusPill = () => {
    if (props.preview) return { label: "Preview", tone: "muted-foreground" as const, dot: token("subtle-foreground") };
    if (props.busy()) return { label: hostStageText(props.info()?.connectStage), tone: "git-modified" as const, dot: token("git-modified") };
    if (isError()) return { label: "Error", tone: "destructive" as const, dot: token("destructive") };
    if (connected()) return { label: "Connected", tone: "git-added" as const, dot: token("notification-success") };
    return { label: "Disconnected", tone: "muted-foreground" as const, dot: token("subtle-foreground") };
  };

  const daemonLine = () => {
    const info = props.info();
    const parts: string[] = [];
    if (info?.daemonVersion) parts.push(`termleveld v${info.daemonVersion}`);
    else parts.push("termleveld");
    const count = info?.sessionCount ?? 0;
    parts.push(count === 1 ? "1 session" : `${count} sessions`);
    if (info?.daemonPid != null) parts.push(`PID ${info.daemonPid}`);
    return parts.join(" · ");
  };

  return <View testID={`host-row-${host.id}`} class="overflow-hidden rounded-(--radius-tab) border border-border bg-chrome">
    <View class="gap-2.5 px-3 py-2.5">
      <View class="flex-row items-center justify-between gap-2">
        <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
          <View class="h-8 w-8 shrink-0 items-center justify-center rounded-(--radius-control) border border-border bg-sidebar">
            <Icon name={hostIconName(resolveHostIconId(host, props.allHosts))} size={15} color={iconColor()} />
          </View>
          <View class="min-w-0 flex-1 gap-0.5">
            <View class="flex-row items-center gap-1.5">
              <Type role="body" class="font-medium" lines={1}>{host.label}</Type>
              <If when={routeMode() !== null}>
                <View
                  testID={`host-route-${host.id}`}
                  class={routeMode() === "direct"
                    ? "h-4 shrink-0 flex-row items-center gap-1 rounded-full border border-notification-success/35 bg-notification-success/12 px-1.5"
                    : "h-4 shrink-0 flex-row items-center gap-1 rounded-full border border-notification-warning/40 bg-notification-warning/12 px-1.5"}
                >
                  <Icon
                    name={routeMode() === "direct" ? "routeDirect" : "routeRelay"}
                    size={10}
                    color={token(routeMode() === "direct" ? "notification-success" : "notification-warning")}
                  />
                  <Type
                    role="caption"
                    tone={routeMode() === "direct" ? "git-added" : "git-modified"}
                    class="font-medium tabular-nums"
                    lines={1}
                  >
                    {routeBadgeLabel()}
                  </Type>
                </View>
              </If>
              <If when={routeMode() === null}>
                <View class="h-4 shrink-0 flex-row items-center gap-1 rounded-full border border-border bg-sidebar px-1.5">
                  <View class="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: statusPill().dot }} />
                  <Type role="caption" tone={statusPill().tone} class="font-medium" lines={1}>
                    {statusPill().label}
                  </Type>
                </View>
              </If>
            </View>
            <Type role="mono" tone="muted-foreground" lines={1}>{targetSummary}</Type>
          </View>
        </View>
        <View class="shrink-0 flex-row items-center gap-1">
          <If when={!props.preview && !connected()}>
            <Action testID={`host-connect-${host.id}`} disabled={props.busy()} onPress={props.onConnect}>
              {props.busy() ? "Connecting…" : isError() ? "Reconnect" : "Connect"}
            </Action>
          </If>
          <If when={!props.preview && connected()}>
            <Action testID={`host-disconnect-${host.id}`} onPress={props.onDisconnect}>Disconnect</Action>
          </If>
          <If when={!!props.onPortForwards}>
            <Action testID={`host-ports-${host.id}`} onPress={() => props.onPortForwards?.()}>
              {(props.activeForwards?.() ?? 0) > 0 ? `Ports (${props.activeForwards?.()})` : "Ports"}
            </Action>
          </If>
          <Action testID={`host-edit-${host.id}`} onPress={props.onEdit}>Edit</Action>
          <Action testID={`host-remove-${host.id}`} destructive onPress={props.onRemove}>Remove</Action>
        </View>
      </View>

      <If when={connected()}>
        <View
          testID={`host-route-detail-${host.id}`}
          class="gap-1.5 rounded-(--radius-control) border border-border/75 bg-sidebar/80 px-2.5 py-2"
        >
          <If when={routeMode() !== null}>
            <View class="flex-row items-center justify-between gap-2">
              <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
                <Icon
                  name={routeMode() === "direct" ? "routeDirect" : "routeRelay"}
                  size={12}
                  color={token(routeMode() === "direct" ? "notification-success" : "notification-warning")}
                />
                <Type
                  role="caption"
                  tone={routeMode() === "direct" ? "git-added" : "git-modified"}
                  class="shrink-0 font-medium"
                  lines={1}
                >
                  {routeMode() === "direct" ? "Direct P2P" : "Via Relay"}
                </Type>
                <If when={!!endpointDisplay()}>
                  <Type role="mono" tone="muted-foreground" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">
                    {endpointDisplay()!}
                  </Type>
                </If>
              </View>
              <If when={rttMs() !== null}>
                <Type role="mono" tone="muted-foreground" class="shrink-0 tabular-nums" lines={1}>
                  {`${rttMs()} ms`}
                </Type>
              </If>
            </View>
          </If>
          <View class="flex-row items-center justify-between gap-2">
            <Type role="caption" tone={isStale() ? "git-modified" : "muted-foreground"} class="min-w-0 flex-1" lines={1}>
              {isStale()
                ? `${daemonLine()} · update termleveld on host`
                : daemonLine()}
            </Type>
            <If when={routeMode() === "relay"}>
              <Type role="caption" tone="subtle-foreground" class="shrink-0" lines={1}>
                {host.relayUrl ? "Custom relay" : "Encrypted relay"}
              </Type>
            </If>
          </View>
        </View>
      </If>

      <If when={isError()}>
        <HostErrorCard
          testID={`host-error-${host.id}`}
          code={props.info()?.errorCode}
          summary={props.info()?.error || "Connection failed"}
          detail={props.info()?.errorDetail}
          localClientId={props.localClientId()}
          onRetry={props.onConnect}
        />
      </If>

      <If when={!isError() && !!props.note()}>
        <Type role="caption" tone={props.note()!.ok ? "git-added" : "destructive"}>{props.note()!.text}</Type>
      </If>
    </View>

    <View class="flex-row items-center justify-between gap-2 border-t border-sidebar-border/80 bg-sidebar/35 px-3 py-1.5">
      <Type role="caption" tone="muted-foreground">Auto-connect on startup</Type>
      <Switch
        testID={`host-auto-connect-${host.id}`}
        accessibilityLabel={`Auto-connect ${host.label} on startup`}
        checked={props.autoConnect}
        onChange={({ checked }) => props.onAutoConnectChange(checked)}
        class="shrink-0"
        trackClass="h-5 w-8 rounded-full bg-muted p-0.5 checked:bg-primary transition-colors"
        thumbClass="h-4 w-4 rounded-full bg-background checked:translate-x-3 transition-transform"
      />
    </View>
  </View>;
}
