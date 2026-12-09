import { token } from "nsh";
import { hostStatusIconColor, type HostVisualState } from "../../../shared/host-icons";
import type { IconName } from "../../../shared/icons";

export { hostStatusIconColor, type HostVisualState };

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

export function hostMetaStyle(state: HostVisualState) {
  switch (state) {
    case "connected":
      return { tone: "git-added" as const, dot: token("notification-success"), hollow: false };
    case "connecting":
      return { tone: "git-modified" as const, dot: token("git-modified"), hollow: false };
    case "error":
      return { tone: "destructive" as const, dot: token("destructive"), hollow: false };
    default:
      return { tone: "subtle-foreground" as const, dot: token("subtle-foreground"), hollow: true };
  }
}
