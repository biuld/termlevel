import { cleanup, computed, effect, signal, token, untracked } from "nsh";
import { Hosts, Sessions, type HostStatusInfo } from "termlevel/native";
import { groupHostId, resolveTabHostId, sessionHostId } from "../../hosts";
import { errorMessage } from "../../shared/format";
import { hostIconName, LOCAL_HOST_ICON, resolveHostIconId } from "../../shared/host-icons";
import type { IconName } from "../../shared/icons";
import { resolveHostAutoConnect } from "../../state";
import type { DaemonGroupMeta, SessionListItem, Workspace } from "../state";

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
  daemonStale?: boolean;
  error: string | null;
  connectStage: string | null;
}

const HOST_POLL_MS = 3000;

function hostIdFromTab(tabId: string, groupHost?: string): string {
  return resolveTabHostId(tabId, groupHost ? { hostId: groupHost } : undefined);
}

export function hostStateLabel(state: HostVisualState, stage?: string | null): string {
  switch (state) {
    case "connected": return "Connected";
    case "connecting":
      return stage === "auth"
        ? "Waiting for authentication…"
        : stage === "daemon"
          ? "Connecting to remote termleveld…"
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
  refreshStatuses: () => void;
  reconcileHost: (hostId: string) => Promise<void>;
  connectHost: (item: HostRowItem) => Promise<void>;
  connectHostById: (hostId: string) => Promise<void>;
  disconnectHost: (item: HostRowItem) => void;
}

/** Polls native host status, auto-reattaches open remote tabs on reconnect, and supports silent startup connect. */
export function createHostStatusMonitor(options: {
  store: Workspace;
  preview: boolean;
  refreshTick?: () => number;
  pushDriven?: boolean;
  onHostConnected?: (hostId: string) => void;
  onHostDisconnected?: (hostId: string) => void;
  notify?: (level: "info" | "success" | "error", title: string, body: string) => void;
}): HostStatusMonitor {
  const { store, preview } = options;
  const statuses = signal<ReadonlyMap<string, HostStatusInfo>>(new Map());
  const busyIds = signal<ReadonlySet<string>>(new Set());
  const prevStates = new Map<string, string>();
  const reconciling = new Set<string>();
  const manuallyDisconnected = new Set<string>();
  const silentTried = new Set<string>();
  const selectAutoTried = new Set<string>();
  let disposed = false;
  cleanup(() => { disposed = true; });

  function remoteTabsForHost(hostId: string) {
    return untracked(() => store.tabs()).filter((tab) => {
      const fromId = sessionHostId(tab.id);
      if (fromId !== "local") return fromId === hostId;
      return tab.groupId ? groupHostId(untracked(() => store.group(tab.groupId!))) === hostId : false;
    });
  }

  function hasPendingDisconnectedTabs(hostId: string): boolean {
    return remoteTabsForHost(hostId).some((tab) => untracked(() => store.tabRuntime(tab.id).state) === "disconnected");
  }

  function hostsUsedByWorkspace(): Set<string> {
    const used = new Set<string>();
    for (const group of store.groups()) {
      const hid = groupHostId(group);
      if (hid !== "local") used.add(hid);
    }
    for (const tab of store.tabs()) {
      const hid = sessionHostId(tab.id);
      if (hid !== "local") used.add(hid);
    }
    return used;
  }

  async function reconcileHost(hostId: string) {
    if (preview || !hostId || hostId === "local" || reconciling.has(hostId)) return;
    const fn = (Sessions as unknown as {
      listHostWorkspace?: (id: string) => Promise<{
        hostId: string;
        connected: boolean;
        groups: DaemonGroupMeta[];
        sessions: SessionListItem[];
      }>;
    }).listHostWorkspace;
    if (typeof fn !== "function") return;
    reconciling.add(hostId);
    try {
      const snap = await fn(hostId);
      if (disposed || !snap?.connected) return;
      store.reconcileHostSessions(
        hostId,
        Array.isArray(snap.groups) ? snap.groups : [],
        Array.isArray(snap.sessions) ? snap.sessions : [],
      );
    } catch {
      // Ignore mocked/unavailable workspace query failures in headless runs.
    } finally {
      reconciling.delete(hostId);
    }
  }

  function applyStatusList(list: HostStatusInfo[]) {
    if (disposed) return;
    const next = new Map<string, HostStatusInfo>();
    const toReconcile: string[] = [];
    const toMarkDisconnected: string[] = [];
    for (const item of list) {
      next.set(item.id, item);
      if (item.id === "local") continue;
      const prev = prevStates.get(item.id);
      prevStates.set(item.id, item.state);
      if (item.state === "connected") {
        manuallyDisconnected.delete(item.id);
        selectAutoTried.delete(item.id);
        if (prev !== "connected" || hasPendingDisconnectedTabs(item.id)) {
          toReconcile.push(item.id);
        }
      } else if (prev === "connected" && (item.state === "disconnected" || item.state === "error")) {
        toMarkDisconnected.push(item.id);
      }
    }
    statuses.set(next);
    for (const hid of toMarkDisconnected) {
      store.markHostDisconnected(hid);
      options.onHostDisconnected?.(hid);
    }
    for (const hid of toReconcile) {
      options.onHostConnected?.(hid);
      void reconcileHost(hid);
    }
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

  // Non-interactive background auto-connect once on startup for remote hosts
  // opted into startup auto-connect (legacy configs without an explicit choice
  // fall back to hosts already used by open groups/tabs).
  let startupAutoConnectDone = false;
  effect(() => {
    if (preview || startupAutoConnectDone) return;
    startupAutoConnectDone = true;
    const configured = untracked(() => store.settings.hosts());
    const used = untracked(() => hostsUsedByWorkspace());
    const live = untracked(() => statuses());
    const connectSilentFn = (Hosts as unknown as {
      connectSilent?: (id: string) => Promise<HostStatusInfo>;
    }).connectSilent;
    if (typeof connectSilentFn !== "function") return;
    for (const host of configured) {
      if (!resolveHostAutoConnect(host, used) || silentTried.has(host.id) || manuallyDisconnected.has(host.id)) continue;
      const current = live.get(host.id);
      if (current && current.state !== "disconnected") continue;
      silentTried.add(host.id);
      void connectSilentFn(host.id).then(
        (info) => {
          if (disposed) return;
          if (info && typeof info === "object" && "id" in info) {
            applyStatusList([
              ...Array.from(untracked(statuses).values()).filter((item) => item.id !== info.id),
              info,
            ]);
          }
          refreshStatuses();
        },
        () => {
          // Stay quietly disconnected when password/host-key auth or network is needed.
        },
      );
    }
  });

  if (!preview && !options.pushDriven) {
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
      daemonStale: !!localInfo?.daemonStale,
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
        daemonStale: !!info?.daemonStale,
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

  async function connectHostById(hostId: string) {
    if (preview || !hostId || hostId === "local" || busyIds().has(hostId)) return;
    const item = rowsById().get(hostId);
    const label = item?.label ?? hostId;
    manuallyDisconnected.delete(hostId);
    busyIds.update((prev) => new Set([...prev, hostId]));
    try {
      const info = await Hosts.connect(hostId);
      if (info && typeof info === "object" && "id" in info) {
        applyStatusList([
          ...Array.from(untracked(statuses).values()).filter((entry) => entry.id !== info.id),
          info,
        ]);
      }
      refreshStatuses();
      await reconcileHost(hostId);
    } catch (error) {
      refreshStatuses();
      options.notify?.("error", `Could not connect to ${label}`, errorMessage(error, "SSH connection failed."));
    } finally {
      busyIds.update((prev) => {
        const next = new Set(prev);
        next.delete(hostId);
        return next;
      });
    }
  }

  async function connectHost(item: HostRowItem) {
    if (item.kind === "local") return;
    await connectHostById(item.id);
  }

  function disconnectHost(item: HostRowItem) {
    if (preview || item.kind === "local" || busyIds().has(item.id)) return;
    manuallyDisconnected.add(item.id);
    store.markHostDisconnected(item.id);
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

  // Trigger interactive connect once when the user actively switches to a
  // disconnected remote tab (never on initial startup, and never immediately
  // after an explicit user Disconnect).
  let seenInitialActive = false;
  let prevActiveTabId: string | null = null;
  effect(() => {
    const active = store.activeId();
    if (!seenInitialActive) {
      seenInitialActive = true;
      prevActiveTabId = active;
      return;
    }
    if (preview || !active || active === prevActiveTabId) {
      prevActiveTabId = active;
      return;
    }
    prevActiveTabId = active;
    const tab = untracked(() => store.tabStructural(active));
    if (!tab) return;
    const hid = hostIdFromTab(tab.id, tab.groupId ? untracked(() => store.group(tab.groupId!))?.hostId : undefined);
    if (hid === "local" || manuallyDisconnected.has(hid) || selectAutoTried.has(hid)) return;
    const row = untracked(() => rowsById().get(hid));
    if (row?.state === "disconnected") {
      selectAutoTried.add(hid);
      void connectHostById(hid);
    }
  });

  return {
    rows,
    rowById: (id) => rowsById().get(id),
    activeHostId,
    hasRemote,
    connectedCount,
    hasError,
    refreshStatuses,
    reconcileHost,
    connectHost,
    connectHostById,
    disconnectHost,
  };
}
