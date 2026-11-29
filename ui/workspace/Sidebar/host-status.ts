import { cleanup, computed, effect, signal, token } from "nsh";
import { Hosts, type HostStatusInfo } from "termlevel/native";
import { errorMessage } from "../../shared/format";
import { hostIconName, LOCAL_HOST_ICON, resolveHostIconId } from "../../shared/host-icons";
import type { IconName } from "../../shared/icons";
import type { Workspace } from "../state";

export type HostVisualState = "connected" | "disconnected" | "error" | "connecting";

export interface HostRowItem {
  id: string;
  label: string;
  kind: "local" | "ssh";
  icon: IconName;
  target: string;
  state: HostVisualState;
  sessionCount: number;
  daemonVersion: string | null;
  daemonPid: number | null;
  error: string | null;
  connectStage: string | null;
}

const HOST_POLL_MS = 3000;

function hostIdFromTab(tabId: string, groupHostId?: string): string {
  const sep = tabId.indexOf("::");
  if (sep > 0) return tabId.slice(0, sep);
  return groupHostId && groupHostId !== "local" ? groupHostId : "local";
}

export function hostStateLabel(state: HostVisualState, stage?: string | null): string {
  switch (state) {
    case "connected": return "Connected";
    case "connecting":
      return stage === "auth"
        ? "Waiting for authentication…"
        : stage === "daemon"
          ? "Starting remote termleveld…"
          : "Connecting…";
    case "error": return "Error";
    default: return "Disconnected";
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

/** Semantic icon color representing host connection health across the sidebar. */
export function hostStatusIconColor(state: HostVisualState): string {
  switch (state) {
    case "connected": return token("notification-success");
    case "connecting": return token("primary");
    case "error": return token("destructive");
    default: return token("subtle-foreground");
  }
}

export interface HostStatusMonitor {
  rows: () => HostRowItem[];
  rowById: (id: string) => HostRowItem | undefined;
  activeHostId: () => string;
  hasRemote: () => boolean;
  connectedCount: () => number;
  hasError: () => boolean;
  connectHost: (item: HostRowItem) => Promise<void>;
  disconnectHost: (item: HostRowItem) => void;
}

/** Polls native host connection status once per sidebar for both group badges and the HOSTS footer. */
export function createHostStatusMonitor(options: {
  store: Workspace;
  preview: boolean;
  refreshTick?: () => number;
  notify?: (level: "info" | "success" | "error", title: string, body: string) => void;
}): HostStatusMonitor {
  const { store, preview } = options;
  const statuses = signal<ReadonlyMap<string, HostStatusInfo>>(new Map());
  const busyIds = signal<ReadonlySet<string>>(new Set());

  function applyStatusList(list: HostStatusInfo[]) {
    const next = new Map<string, HostStatusInfo>();
    for (const item of list) next.set(item.id, item);
    statuses.set(next);
  }

  function refreshStatuses() {
    if (preview) return;
    try {
      const result = Hosts.list() as HostStatusInfo[] | Promise<HostStatusInfo[]>;
      if (Array.isArray(result)) {
        applyStatusList(result);
      } else if (result && typeof result.then === "function") {
        void result.then((resolved) => {
          if (Array.isArray(resolved)) applyStatusList(resolved);
        }, () => {
          // Ignore mocked/unavailable host list errors in headless runs.
        });
      }
    } catch {
      // Headless fixtures without a native Hosts binding fall back to workspace counts.
    }
  }

  effect(() => {
    store.settings.hosts();
    store.tabs();
    store.groups();
    options.refreshTick?.();
    refreshStatuses();
  });

  if (!preview) {
    const timer = setInterval(refreshStatuses, HOST_POLL_MS);
    cleanup(() => clearInterval(timer));
  }

  const activeHostId = computed(() => {
    const key = store.workspaceKey();
    if (key) {
      const hid = store.group(key)?.hostId;
      return hid && hid !== "local" ? hid : "local";
    }
    const active = store.activeTab();
    if (!active) return "local";
    const gid = active.groupId;
    return hostIdFromTab(active.id, gid ? store.group(gid)?.hostId : undefined);
  });

  const rows = computed<HostRowItem[]>(() => {
    const groupHostById = new Map<string, string>();
    for (const group of store.groups()) {
      const hid = group.hostId && group.hostId !== "local" ? group.hostId : "local";
      groupHostById.set(group.id, hid);
    }
    const tabCounts = new Map<string, number>();
    for (const tab of store.tabs()) {
      const hid = hostIdFromTab(tab.id, tab.groupId ? groupHostById.get(tab.groupId) : undefined);
      tabCounts.set(hid, (tabCounts.get(hid) ?? 0) + 1);
    }

    const live = statuses();
    const busy = busyIds();
    const configured = store.settings.hosts();
    const result: HostRowItem[] = [];

    const localInfo = live.get("local");
    const localTabs = tabCounts.get("local") ?? 0;
    const localState: HostVisualState = preview
      ? "connected"
      : localInfo?.state === "error"
        ? "error"
        : localInfo?.state === "disconnected"
          ? "disconnected"
          : "connected";
    result.push({
      id: "local",
      label: localInfo?.label || "This Mac",
      kind: "local",
      icon: LOCAL_HOST_ICON,
      target: "local",
      state: localState,
      sessionCount: !preview && localInfo && localState === "connected"
        ? Math.max(localInfo.sessionCount, localTabs)
        : localTabs,
      daemonVersion: localInfo?.daemonVersion ?? null,
      daemonPid: localInfo?.daemonPid ?? null,
      error: localInfo?.error ?? null,
      connectStage: null,
    });

    for (const host of configured) {
      const info = live.get(host.id);
      const remoteTabs = tabCounts.get(host.id) ?? 0;
      const isBusy = busy.has(host.id) || info?.state === "connecting";
      const state: HostVisualState = isBusy
        ? "connecting"
        : preview
          ? (remoteTabs > 0 ? "connected" : "disconnected")
          : info?.state === "connected"
            ? "connected"
            : info?.state === "error"
              ? "error"
              : "disconnected";
      const targetText = `ssh ${host.target}${host.port ? `:${host.port}` : ""}`;
      result.push({
        id: host.id,
        label: host.label,
        kind: "ssh",
        icon: hostIconName(resolveHostIconId(host, configured)),
        target: targetText,
        state,
        sessionCount: state === "connected"
          ? (!preview && info ? Math.max(info.sessionCount, remoteTabs) : remoteTabs)
          : 0,
        daemonVersion: info?.daemonVersion ?? null,
        daemonPid: info?.daemonPid ?? null,
        error: info?.error ?? null,
        connectStage: info?.connectStage ?? null,
      });
    }

    return result;
  });

  const rowsById = computed(() => {
    const map = new Map<string, HostRowItem>();
    for (const row of rows()) map.set(row.id, row);
    return map;
  });

  const hasRemote = computed(() => rows().length > 1);
  const connectedCount = computed(() => rows().filter((r) => r.state === "connected").length);
  const hasError = computed(() => rows().some((r) => r.state === "error"));

  async function connectHost(item: HostRowItem) {
    if (preview || item.kind === "local" || busyIds().has(item.id)) return;
    busyIds.update((prev) => new Set([...prev, item.id]));
    try {
      const info = await Hosts.connect(item.id);
      if (info && typeof info === "object" && "id" in info) {
        statuses.update((prev) => {
          const next = new Map(prev);
          next.set(info.id, info);
          return next;
        });
      }
      refreshStatuses();
    } catch (error) {
      refreshStatuses();
      options.notify?.("error", `Could not connect to ${item.label}`, errorMessage(error, "SSH connection failed."));
    } finally {
      busyIds.update((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
    }
  }

  function disconnectHost(item: HostRowItem) {
    if (preview || item.kind === "local" || busyIds().has(item.id)) return;
    try {
      const result = Hosts.disconnect(item.id) as unknown;
      if (result && typeof (result as Promise<unknown>).then === "function") {
        void (result as Promise<unknown>).then(
          () => refreshStatuses(),
          (error: unknown) => {
            options.notify?.("error", `Could not disconnect ${item.label}`, errorMessage(error, "Disconnect failed."));
          },
        );
      } else {
        refreshStatuses();
      }
    } catch (error) {
      options.notify?.("error", `Could not disconnect ${item.label}`, errorMessage(error, "Disconnect failed."));
    }
  }

  return {
    rows,
    rowById: (id) => rowsById().get(id),
    activeHostId,
    hasRemote,
    connectedCount,
    hasError,
    connectHost,
    disconnectHost,
  };
}
