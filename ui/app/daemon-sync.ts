import { batch, cleanup } from "nsh";
import { Hosts, Sessions, type DaemonSyncBatch, type Notice } from "termlevel/native";
import { noticeHostId, type NotificationCenter } from "../notifications/notifications";
import { startPushWatch } from "../shared/watch";
import type { HostStatusMonitor } from "../workspace/Sidebar/host-status";
import type { DaemonGroupMeta, SessionListItem, Workspace } from "../workspace/state";
import { daemonGroupId, groupHostId, sessionHostId } from "../workspace/state/daemon-sync";

/**
 * Workspace-scoped remote notification filter:
 * - Local notices always show.
 * - Remote session notices show while that session is mounted in this workspace,
 *   and already-received notices remain visible after the session closes.
 * - Notices from unmounted or detached remote sessions are filtered out.
 */
export function createWorkspaceNoticeFilter(store: Workspace): (notice: Notice) => boolean {
  const acceptedRemoteNotices = new Set<string>();
  return (notice: Notice) => {
    const hid = noticeHostId(notice);
    if (hid === "local") return true;
    if (notice.sessionId) {
      if (store.tabStructural(notice.sessionId)) {
        acceptedRemoteNotices.add(notice.id);
        return true;
      }
      return acceptedRemoteNotices.has(notice.id);
    }
    if (store.groups().some((g) => g.hostId === hid) || store.tabs().some((t) => t.id.startsWith(`${hid}::`))) {
      acceptedRemoteNotices.add(notice.id);
      return true;
    }
    return acceptedRemoteNotices.has(notice.id);
  };
}

export interface DaemonSyncDeps {
  store: Workspace;
  hostMonitor?: Pick<HostStatusMonitor, "refreshStatuses" | "rowById">;
  notifications?: Pick<NotificationCenter, "refresh">;
  onAuthPromptChanged?: () => void;
  readGroups?: (hostId: string) => { revision: number; groups: DaemonGroupMeta[] } | null;
}

export interface DaemonSyncState {
  seenDaemonGroups: Map<string, Set<string>>;
}

export function createDaemonSyncState(): DaemonSyncState {
  return { seenDaemonGroups: new Map() };
}

function isBatchEmpty(batchData: DaemonSyncBatch): boolean {
  return batchData.hostsChanged.length === 0
    && batchData.groupsChanged.length === 0
    && batchData.sessionsRemoved.length === 0
    && batchData.sessionsUpserted.length === 0
    && !batchData.notificationsChanged
    && !batchData.authPromptChanged;
}

function defaultReadGroups(hostId: string): { revision: number; groups: DaemonGroupMeta[] } | null {
  const revFn = (Sessions as unknown as { groupsRevision?: (hid: string | null) => number }).groupsRevision;
  const cacheFn = (Sessions as unknown as { cachedGroups?: (hid: string | null) => DaemonGroupMeta[] }).cachedGroups;
  if (typeof revFn !== "function" || typeof cacheFn !== "function") return null;
  try {
    const revision = revFn(hostId);
    if (typeof revision !== "number") return null;
    const groups = cacheFn(hostId);
    return Array.isArray(groups) ? { revision, groups } : null;
  } catch {
    return null;
  }
}

function findMountedLocalGroupId(store: Workspace, hostId: string, remoteDaemonGroupId: string | null | undefined): string | null {
  if (!remoteDaemonGroupId) return null;
  const match = store.groups().find((g) => groupHostId(g) === hostId && daemonGroupId(g) === remoteDaemonGroupId);
  return match?.id ?? null;
}

/**
 * Projects one coalesced daemon Watch batch into local workspace state without
 * echoing mutations back to `termleveld`:
 * 1. Explicitly removed sessions drop from UI locally (`closeRemoved`).
 * 2. Session upserts sync group moves, clean exits, and silently attach new
 *    sessions opened inside an already-mounted group (without stealing focus).
 * 3. Authoritative group updates apply metadata changes and remove/ungroup
 *    groups that were previously observed on the daemon and are now deleted.
 * 4. Host connection changes and aggregated notifications refresh immediately.
 */
export function applyDaemonSyncBatch(
  batchData: DaemonSyncBatch,
  deps: DaemonSyncDeps,
  state: DaemonSyncState,
) {
  const { store, hostMonitor, notifications } = deps;
  const readGroups = deps.readGroups ?? defaultReadGroups;

  batch(() => {
    for (const id of batchData.sessionsRemoved) {
      store.closeRemoved(id);
    }

    for (const info of batchData.sessionsUpserted) {
      const existing = store.tabStructural(info.id);
      const hostId = sessionHostId(info.id);
      const targetGroupId = findMountedLocalGroupId(store, hostId, info.groupId);
      const cleanExit = info.state === "exited" && info.exitCode === 0 && !info.error;

      if (existing) {
        if (cleanExit) {
          store.closeCleanExit(info.id);
          continue;
        }
        if (existing.groupId !== targetGroupId) {
          store.applySessionGroup(info.id, targetGroupId);
        }
        continue;
      }

      if (info.state === "closed" || cleanExit) continue;
      if (targetGroupId !== null) {
        const item: SessionListItem = {
          id: info.id,
          cwd: info.cwd,
          currentCwd: info.currentCwd,
          title: info.title,
          state: info.state,
          exitCode: info.exitCode,
          error: info.error,
          progress: info.progress,
          activity: info.activity,
          iconName: info.iconName,
          context: info.context,
          comment: info.comment,
          userVars: info.userVars,
          mouseShape: info.mouseShape,
          atPrompt: info.atPrompt,
          status: info.status,
          statusRevision: info.statusRevision,
          shellPhase: info.shellPhase,
          lastCommand: info.lastCommand,
          lastExitCode: info.lastExitCode,
          groupId: info.groupId,
        };
        store.attachSession(item, targetGroupId, false);
      }
    }

    for (const hostId of batchData.groupsChanged) {
      const snapshot = readGroups(hostId);
      if (!snapshot) continue;
      const nextIds = new Set(snapshot.groups.map((g) => g.id));
      const prevIds = state.seenDaemonGroups.get(hostId);
      let removedIds: Set<string> | undefined;
      if (prevIds) {
        for (const id of prevIds) {
          if (!nextIds.has(id)) {
            removedIds ??= new Set();
            removedIds.add(id);
          }
        }
      }
      state.seenDaemonGroups.set(hostId, nextIds);
      store.applyDaemonGroups(hostId, snapshot.groups, removedIds);
    }
  });

  if (batchData.hostsChanged.length > 0) {
    hostMonitor?.refreshStatuses();
    for (const hostId of batchData.hostsChanged) {
      const row = hostMonitor?.rowById(hostId);
      if (row && row.state !== "connected") {
        state.seenDaemonGroups.delete(hostId);
      }
    }
  }

  if (batchData.notificationsChanged) {
    notifications?.refresh();
  }

  if (batchData.authPromptChanged) {
    deps.onAuthPromptChanged?.();
  }
}

export function supportsNativeDaemonWatch(): boolean {
  const hostsApi = Hosts as unknown as {
    watchOpen?: () => number;
    watchNext?: (id: number) => Promise<DaemonSyncBatch>;
    watchClose?: (id: number) => void;
  };
  return typeof hostsApi.watchOpen === "function"
    && typeof hostsApi.watchNext === "function"
    && typeof hostsApi.watchClose === "function";
}

/**
 * Installs the single push-driven daemon Watch coordinator for `WorkspaceApp`.
 * Call `stop()` before tearing down daemon sessions on app quit so shutdown
 * removals never strip persisted local tabs/groups or switch hosts.
 */
export function installDaemonSyncCoordinator(
  options: DaemonSyncDeps & { preview: boolean },
): { active: boolean; stop: () => void } {
  if (options.preview || !supportsNativeDaemonWatch()) {
    return { active: false, stop: () => {} };
  }
  const hostsApi = Hosts as unknown as {
    watchOpen: () => number;
    watchNext: (id: number) => Promise<DaemonSyncBatch>;
    watchClose: (id: number) => void;
  };

  const state = createDaemonSyncState();
  const readGroups = options.readGroups ?? defaultReadGroups;
  // Seed already-known daemon groups for hosts already connected during startup restore.
  const initialHosts = new Set<string>(["local", ...options.store.groups().map((g) => groupHostId(g))]);
  for (const hostId of initialHosts) {
    const snap = readGroups(hostId);
    if (snap && (snap.revision > 0 || snap.groups.length > 0)) {
      state.seenDaemonGroups.set(hostId, new Set(snap.groups.map((g) => g.id)));
      options.store.applyDaemonGroups(hostId, snap.groups);
    }
  }

  const initialId = hostsApi.watchOpen();
  if (typeof initialId === "number" && initialId <= 0) {
    return { active: false, stop: () => {} };
  }
  let reusedInitialId = false;
  const watch = startPushWatch({
    open: () => {
      if (!reusedInitialId) {
        reusedInitialId = true;
        return initialId;
      }
      return hostsApi.watchOpen();
    },
    next: (id) => hostsApi.watchNext(id),
    close: (id) => hostsApi.watchClose(id),
    isEmpty: isBatchEmpty,
    onBatch: (next) => applyDaemonSyncBatch(next, options, state),
  });
  cleanup(() => watch.stop());

  return { active: true, stop: () => watch.stop() };
}
