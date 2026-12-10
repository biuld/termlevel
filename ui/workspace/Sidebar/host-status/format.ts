import { token } from "nsh";
import { hostStatusIconColor, type HostVisualState } from "../../../shared/host-icons";
import type { IconName } from "../../../shared/icons";

export { hostStatusIconColor, type HostVisualState };

export type HostTransportMode = "direct" | "relay";

export interface HostRowItem {
  id: string;
  label: string;
  kind: "local" | "remote";
  icon: IconName;
  target: string;
  state: HostVisualState;
  sessionCount: number;
  daemonVersion: string | null;
  daemonPid: number | null;
  daemonStale?: boolean;
  error: string | null;
  connectStage: string | null;
  connectionLost?: boolean;
  reconnecting?: boolean;
  reconnectAttempt?: number;
  reconnectMaxAttempts?: number;
  transportMode?: HostTransportMode | null;
  transportAddr?: string | null;
  rttMs?: number | null;
}

export function normalizeTransportMode(raw: string | null | undefined): HostTransportMode | null {
  if (raw === "direct" || raw === "relay") return raw;
  return null;
}

export function formatTransportAddr(addr: string | null | undefined): string | null {
  const trimmed = addr?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

export function hostRouteLabel(mode: HostTransportMode | null | undefined): string | null {
  if (mode === "direct") return "Direct";
  if (mode === "relay") return "Relay";
  return null;
}

export function hostTooltipMeta(item: HostRowItem): string {
  const base = hostStateLabel(
    item.state,
    item.connectStage,
    item.reconnecting,
    item.reconnectAttempt,
    item.reconnectMaxAttempts,
  );
  if (item.state !== "connected" || item.kind === "local") return base;
  const route = hostRouteLabel(item.transportMode);
  if (!route) return base;
  return item.rttMs != null && item.rttMs > 0
    ? `${base} · ${route} · ${item.rttMs} ms`
    : `${base} · ${route}`;
}

export function hostTooltipPath(item: HostRowItem): string {
  if (item.state === "connected" && item.kind !== "local") {
    const addr = formatTransportAddr(item.transportAddr);
    if (addr) return addr;
  }
  return item.target;
}

export function hostStateLabel(
  state: HostVisualState,
  stage?: string | null,
  reconnecting?: boolean,
  attempt?: number,
  maxAttempts?: number,
): string {
  switch (state) {
    case "connected": return "Connected";
    case "connecting":
      if (stage === "local_daemon") return "Restarting local termleveld…";
      if (stage === "daemon") return "Connecting to remote termleveld…";
      return reconnecting && attempt
        ? `Reconnecting (${attempt}/${maxAttempts ?? 5})…`
        : "Connecting…";
    case "error":
      return reconnecting && attempt
        ? `Reconnecting (${attempt}/${maxAttempts ?? 5})…`
        : "Error";
    default:
      return reconnecting && attempt
        ? `Reconnecting (${attempt}/${maxAttempts ?? 5})…`
        : "Disconnected";
  }
}

export function hostDetail(item: HostRowItem, preview: boolean): string | undefined {
  if (item.state === "error" && item.error) return item.error;
  const parts: string[] = [];
  if (preview && item.kind === "local") parts.push("Preview mode");
  else if (item.daemonVersion) parts.push(`termleveld v${item.daemonVersion}`);
  if (item.daemonPid != null) parts.push(`PID ${item.daemonPid}`);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

export function hostMetaStyle(state: HostVisualState, transportMode?: HostTransportMode | null) {
  switch (state) {
    case "connected":
      if (transportMode === "relay") {
        return { tone: "git-modified" as const, dot: token("notification-warning"), hollow: false };
      }
      return { tone: "git-added" as const, dot: token("notification-success"), hollow: false };
    case "connecting":
      return { tone: "git-modified" as const, dot: token("git-modified"), hollow: false };
    case "error":
      return { tone: "destructive" as const, dot: token("destructive"), hollow: false };
    default:
      return { tone: "subtle-foreground" as const, dot: token("subtle-foreground"), hollow: true };
  }
}
