import { cleanup, computed, effect, signal, untracked } from "nsh";
import { Hosts, Sessions, type HostStatusInfo } from "termlevel/native";
import { groupHostId, homeWorkspaceHostId, resolveTabHostId, sessionHostId } from "../../../hosts";
import { errorMessage } from "../../../shared/format";
import {
  hostIconName,
  LOCAL_HOST_ICON,
  resolveHostIconId,
  type HostVisualState,
} from "../../../shared/host-icons";
import { resolveHostAutoConnect } from "../../../state";
import type { DaemonGroupMeta, SessionListItem, Workspace } from "../../state";
import { normalizeTransportMode, type HostRowItem } from "./format";
import { createHostReconnectManager } from "./reconnect";

const HOST_POLL_MS = 3000;

function hostIdFromTab(tabId: string, groupHost?: string): string {
  return resolveTabHostId(tabId, groupHost ? { hostId: groupHost } : undefined);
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
  disconnectHostById: (hostId: string) => void;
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
  const reconnect = createHostReconnectManager();
  let disposed = false;
  cleanup(() => { disposed = true; });

  function tabsForHost(hostId: string) {
    return untracked(() => store.tabs()).filter((tab) => {
      const fromId = sessionHostId(tab.id);
      if (fromId !== "local") return fromId === hostId;
      const gHost = tab.groupId ? groupHostId(untracked(() => store.group(tab.groupId!))) : "local";
      return gHost === hostId;
    });
  }

  function hasPendingDisconnectedTabs(hostId: string): boolean {
    return tabsForHost(hostId).some((tab) => untracked(() => store.tabRuntime(tab.id).state) === "disconnected");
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
    if (preview || !hostId || reconciling.has(hostId)) return;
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

  async function tryAutoReconnect(hostId: string): Promise<boolean> {
    if (disposed || preview || manuallyDisconnected.has(hostId) || busyIds().has(hostId)) {
      return false;
    }
    const connectFn = (Hosts as unknown as {
      connect?: (id: string) => Promise<HostStatusInfo>;
    }).connect;
    if (typeof connectFn !== "function") return false;
    busyIds.update((prev) => new Set([...prev, hostId]));
    try {
      const info = await connectFn(hostId);
      if (disposed) return false;
      if (info && typeof info === "object" && "id" in info) {
        applyStatusList([
          ...Array.from(untracked(statuses).values()).filter((entry) => entry.id !== info.id),
          info,
        ]);
        if (info.state === "connected") {
          await reconcileHost(hostId);
          return true;
        }
      }
      refreshStatuses();
      return untracked(() => statuses().get(hostId)?.state) === "connected";
    } catch {
      refreshStatuses();
      return false;
    } finally {
      busyIds.update((prev) => {
        const next = new Set(prev);
        next.delete(hostId);
        return next;
      });
    }
  }

  function applyStatusList(list: HostStatusInfo[]) {
    if (disposed) return;
    const next = new Map<string, HostStatusInfo>();
    const toReconcile: string[] = [];
    const toMarkDisconnected: string[] = [];
    const toAutoReconnect: Array<{ id: string; label: string; announce: boolean }> = [];
    const recovered: Array<{ id: string; label: string }> = [];
    for (const item of list) {
      next.set(item.id, item);
      const prev = prevStates.get(item.id);
      prevStates.set(item.id, item.state);
      const wasLost = reconnect.peek(item.id).connectionLost;
      if (item.state === "connected") {
        manuallyDisconnected.delete(item.id);
        selectAutoTried.delete(item.id);
        reconnect.clear(item.id);
        if (wasLost) recovered.push({ id: item.id, label: item.label || item.id });
        const needsReconcile = item.id === "local"
          ? (prev != null && prev !== "connected") || hasPendingDisconnectedTabs("local")
          : prev !== "connected" || hasPendingDisconnectedTabs(item.id);
        if (needsReconcile) {
          toReconcile.push(item.id);
        }
      } else if (item.state === "disconnected" || item.state === "error") {
        const droppedFromConnected = prev === "connected";
        const reportedLost = typeof item.connectionLost === "boolean" ? item.connectionLost : droppedFromConnected;
        const unexpected = !manuallyDisconnected.has(item.id) && reportedLost;
        if (droppedFromConnected || (item.id === "local" && unexpected)) {
          toMarkDisconnected.push(item.id);
        }
        if (unexpected) {
          reconnect.markLost(item.id);
          toAutoReconnect.push({
            id: item.id,
            label: item.label || item.id,
            announce: !wasLost,
          });
        }
      }
    }
    statuses.set(next);
    for (const hid of toMarkDisconnected) {
      store.markHostDisconnected(hid);
      if (hid !== "local") options.onHostDisconnected?.(hid);
    }
    for (const entry of toAutoReconnect) {
      if (entry.announce) {
        options.notify?.(
          "error",
          entry.id === "local" ? "Local daemon disconnected" : `Connection to ${entry.label} lost`,
          "Reconnecting automatically…",
        );
      }
      reconnect.schedule(entry.id, () => tryAutoReconnect(entry.id));
    }
    for (const entry of recovered) {
      options.notify?.(
        "success",
        entry.id === "local" ? "Local daemon reconnected" : `Reconnected to ${entry.label}`,
        "Checking open terminal sessions.",
      );
    }
    for (const hid of toReconcile) {
      if (hid !== "local") options.onHostConnected?.(hid);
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
    const homeHost = homeWorkspaceHostId(key);
    if (homeHost) return homeHost;
    const hid = store.group(key)?.hostId;
    return hid && hid !== "local" ? hid : "local";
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
    const localRc = reconnect.stateFor("local");
    const localBusy = busy.has("local") || localInfo?.state === "connecting";
    const localState: HostVisualState = preview
      ? "connected"
      : localBusy
        ? "connecting"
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
      connectStage: localInfo?.connectStage ?? null,
      connectionLost: localState !== "connected" && (localRc.connectionLost || Boolean(localInfo?.connectionLost)),
      reconnecting: localState !== "connected" && (localRc.scheduled || (localBusy && localRc.connectionLost)),
      reconnectAttempt: localRc.attempt,
      reconnectMaxAttempts: localRc.maxAttempts,
    });

    for (const host of configured) {
      const info = live.get(host.id);
      const rc = reconnect.stateFor(host.id);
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
      const targetText = `${host.target.slice(0, 12)}…`;
      result.push({
        id: host.id,
        label: host.label,
        kind: host.kind,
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
        connectionLost: state !== "connected" && (rc.connectionLost || Boolean(info?.connectionLost)),
        reconnecting: state !== "connected" && (rc.scheduled || (isBusy && rc.connectionLost)),
        reconnectAttempt: rc.attempt,
        reconnectMaxAttempts: rc.maxAttempts,
        transportMode: state === "connected" ? normalizeTransportMode(info?.transportMode) : null,
        transportAddr: state === "connected" ? (info?.transportAddr ?? null) : null,
        rttMs: state === "connected" ? (info?.rttMs ?? null) : null,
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
    if (preview || !hostId || busyIds().has(hostId)) return;
    const item = rowsById().get(hostId);
    const label = item?.label ?? hostId;
    manuallyDisconnected.delete(hostId);
    reconnect.clear(hostId);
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
      options.notify?.("error", `Could not connect to ${label}`, errorMessage(error, "Could not reach daemon."));
    } finally {
      busyIds.update((prev) => {
        const next = new Set(prev);
        next.delete(hostId);
        return next;
      });
    }
  }

  async function connectHost(item: HostRowItem) {
    await connectHostById(item.id);
  }

  function disconnectHostById(hostId: string) {
    if (preview || !hostId || hostId === "local") return;
    const label = rowsById().get(hostId)?.label ?? hostId;
    manuallyDisconnected.add(hostId);
    reconnect.clear(hostId);
    store.markHostDisconnected(hostId);
    try {
      const result = Hosts.disconnect(hostId) as unknown;
      if (result && typeof (result as Promise<unknown>).then === "function") {
        void (result as Promise<unknown>).then(
          () => refreshStatuses(),
          (error: unknown) => {
            options.notify?.("error", `Could not disconnect ${label}`, errorMessage(error, "Disconnect failed."));
          },
        );
      } else {
        refreshStatuses();
      }
    } catch (error) {
      options.notify?.("error", `Could not disconnect ${label}`, errorMessage(error, "Disconnect failed."));
    }
  }

  function disconnectHost(item: HostRowItem) {
    if (item.kind !== "local") disconnectHostById(item.id);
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
    disconnectHostById,
  };
}
