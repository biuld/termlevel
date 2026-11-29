import { signal } from "nsh";
import { Hosts, Sessions, type HostStatusInfo } from "termlevel/native";
import type { NotificationCenter } from "../notifications/notifications";
import { errorMessage } from "../shared/format";
import type { Workspace } from "../workspace/state";
import type { HostStatusMonitor } from "../workspace/Sidebar/host-status";

export const GLOBAL_REFRESH_COOLDOWN_MS = 1_000;

export interface RefreshGate {
  isRefreshing: () => boolean;
  trigger: (options?: { force?: boolean }) => Promise<boolean>;
}

/**
 * Pure single-flight + cooldown gate so rapid clicks or repeated ⌘R presses
 * cannot stack concurrent daemon/SSH refresh work.
 */
export function createRefreshGate(input: {
  cooldownMs?: number;
  now?: () => number;
  onRefreshingChange?: (active: boolean) => void;
  run: () => Promise<void> | void;
}): RefreshGate {
  const cooldownMs = input.cooldownMs ?? GLOBAL_REFRESH_COOLDOWN_MS;
  const now = input.now ?? Date.now;
  let inFlight = false;
  let lastTriggerAt = -Infinity;

  const setRefreshing = (active: boolean) => {
    inFlight = active;
    input.onRefreshingChange?.(active);
  };

  async function trigger(options?: { force?: boolean }): Promise<boolean> {
    if (inFlight) return false;
    const timestamp = now();
    if (!options?.force && timestamp - lastTriggerAt < cooldownMs) return false;
    lastTriggerAt = timestamp;
    setRefreshing(true);
    try {
      await input.run();
      return true;
    } finally {
      setRefreshing(false);
    }
  }

  return {
    isRefreshing: () => inFlight,
    trigger,
  };
}

function activeHostId(store: Workspace): string {
  const key = store.workspaceKey();
  if (key) {
    const hid = store.group(key)?.hostId;
    return hid && hid !== "local" ? hid : "local";
  }
  const active = store.activeTab();
  if (!active) return "local";
  const sep = active.id.indexOf("::");
  if (sep > 0) return active.id.slice(0, sep);
  const hid = active.groupId ? store.group(active.groupId)?.hostId : undefined;
  return hid && hid !== "local" ? hid : "local";
}

async function listHostsSafe(): Promise<HostStatusInfo[]> {
  try {
    const result = Hosts.list() as HostStatusInfo[] | Promise<HostStatusInfo[]>;
    if (Array.isArray(result)) return result;
    if (result && typeof result.then === "function") {
      const resolved = await result;
      return Array.isArray(resolved) ? resolved : [];
    }
  } catch {
    // Headless fixtures without native Hosts bindings skip host status checks.
  }
  return [];
}

function syncSessionsSafe(store: Workspace) {
  try {
    const live = Sessions.list();
    if (!Array.isArray(live)) return;
    for (const info of live) {
      const existing = store.tabStructural(info.id);
      if (!existing) continue;
      if (info.state === "exited" && info.exitCode === 0 && !info.error) {
        store.closeCleanExit(info.id);
        continue;
      }
      store.patchTab(info.id, {
        state: info.state,
        exitCode: info.exitCode,
        error: info.error,
        inputWarning: info.inputWarning,
        progress: info.progress ?? undefined,
        activity: info.activity ?? undefined,
        status: info.status,
        statusRevision: info.statusRevision,
        shellPhase: info.shellPhase,
        lastCommand: info.lastCommand ?? undefined,
        lastExitCode: info.lastExitCode ?? undefined,
        liveCwd: info.currentCwd ?? undefined,
        iconName: info.iconName,
        context: info.context,
        comment: info.comment,
        userVars: info.userVars,
        mouseShape: info.mouseShape,
        atPrompt: info.atPrompt,
        ...(!existing.customTitle && (info.title || info.iconName) ? { title: info.title || info.iconName } : {}),
      });
    }
  } catch {
    // Ignore mocked/unavailable Sessions bindings in headless fixtures.
  }
}

/**
 * Window-level throttled refresh coordinating active daemon/SSH host health,
 * live terminal session metadata, notifications, and the mounted Editor view.
 */
export function createGlobalRefresh(options: {
  store: Workspace;
  preview: boolean;
  notifications: NotificationCenter;
  hostMonitor?: HostStatusMonitor;
  onHostsRefresh: () => void;
  cooldownMs?: number;
}) {
  const { store, preview, notifications, hostMonitor, onHostsRefresh } = options;
  const refreshing = signal(false);

  const gate = createRefreshGate({
    cooldownMs: options.cooldownMs,
    onRefreshingChange: (active) => refreshing.set(active),
    run: async () => {
      if (!preview) {
        const targetHost = activeHostId(store);
        const hosts = await listHostsSafe();
        const entry = hosts.find((item) => item.id === targetHost);
        if (entry && (entry.state === "disconnected" || entry.state === "error")) {
          if (hostMonitor && targetHost !== "local") {
            await hostMonitor.connectHostById(targetHost);
          } else {
            try {
              await Hosts.connect(targetHost);
            } catch (error) {
              notifications.publish(
                "error",
                `Could not reconnect to ${entry.label}`,
                errorMessage(error, "Daemon connection failed."),
              );
            }
          }
        } else if (hostMonitor && targetHost !== "local") {
          await hostMonitor.reconcileHost(targetHost);
        }
        onHostsRefresh();
        notifications.refresh();
        syncSessionsSafe(store);
      }

      if (store.filesShowing() || store.editorShowing()) {
        await store.editorActions.refresh?.();
      }
    },
  });

  return {
    refreshing,
    refresh: (triggerOptions?: { force?: boolean }) => gate.trigger(triggerOptions),
  };
}
