import { groupColorIds, type GroupColor } from "../../shared/theme";
import type { DaemonGroupMeta, SessionListItem, SessionTransport, Tab, TabGroup } from "./types";

export function tabFromSession(
  session: SessionListItem | undefined,
  defaults: { id: string; title: string; groupId: string | null; cwd: string },
): Tab {
  return {
    ...session,
    id: session?.id ?? defaults.id,
    title: session?.title || defaults.title,
    groupId: defaults.groupId,
    pinned: false,
    cwd: session?.cwd ?? defaults.cwd,
    liveCwd: session?.currentCwd ?? undefined,
    iconName: session?.iconName,
    context: session?.context ?? undefined,
    comment: session?.comment,
    userVars: session?.userVars,
    mouseShape: session?.mouseShape,
    atPrompt: session?.atPrompt,
    status: session?.status,
    statusRevision: session?.statusRevision,
    shellPhase: session?.shellPhase,
    lastCommand: session?.lastCommand ?? undefined,
    lastExitCode: session?.lastExitCode ?? undefined,
  };
}

export function normalizeGroupColor(value?: string | null): GroupColor {
  return typeof value === "string" && (groupColorIds as readonly string[]).includes(value)
    ? value as GroupColor
    : "purple";
}

export function daemonGroupId(group: Pick<TabGroup, "id" | "remoteGroupId">): string {
  return group.remoteGroupId?.trim() || group.id;
}

export function groupHostId(group?: Pick<TabGroup, "hostId">): string {
  const hid = group?.hostId?.trim();
  return hid && hid !== "local" ? hid : "local";
}

export function sessionHostId(sessionId: string): string {
  const sep = sessionId.indexOf("::");
  return sep > 0 ? sessionId.slice(0, sep) : "local";
}

export function isRemoteGroup(group?: Pick<TabGroup, "hostId">): boolean {
  return groupHostId(group) !== "local";
}

export function isRemoteSession(sessionId: string, group?: Pick<TabGroup, "hostId">): boolean {
  return sessionHostId(sessionId) !== "local" || isRemoteGroup(group);
}

export function toDaemonGroupMeta(group: TabGroup): DaemonGroupMeta {
  return {
    id: daemonGroupId(group),
    title: group.title.trim() || "Untitled group",
    cwd: group.cwd || "~",
    color: group.color,
  };
}

export function syncGroupToDaemon(transport: SessionTransport | undefined, group: TabGroup) {
  if (!transport?.upsertGroup) return;
  try {
    transport.upsertGroup(group.hostId, toDaemonGroupMeta(group));
  } catch {
    // Ignore unavailable daemon bindings in mocked headless tests.
  }
}

export function removeGroupFromDaemon(transport: SessionTransport | undefined, group: TabGroup | undefined) {
  if (!group || !transport?.removeGroup) return;
  try {
    transport.removeGroup(group.hostId, daemonGroupId(group));
  } catch {
    // Ignore unavailable daemon bindings in mocked headless tests.
  }
}

export function syncSessionGroupToDaemon(
  transport: SessionTransport | undefined,
  sessionId: string,
  group: TabGroup | undefined,
) {
  if (!transport?.setSessionGroup) return;
  const targetGroupId = group && groupHostId(group) === sessionHostId(sessionId)
    ? daemonGroupId(group)
    : null;
  try {
    transport.setSessionGroup(sessionId, targetGroupId);
  } catch {
    // Ignore unavailable daemon bindings in mocked headless tests.
  }
}

export function syncInitialWorkspaceToDaemon(
  transport: SessionTransport | undefined,
  groups: TabGroup[],
  tabs: Tab[],
) {
  if (!transport) return;
  const hostReady = (hostId: string) => hostId === "local" || (transport.isHostConnected ? transport.isHostConnected(hostId) : true);
  const groupById = new Map(groups.map((g) => [g.id, g]));
  for (const group of groups) {
    if (!hostReady(groupHostId(group))) continue;
    syncGroupToDaemon(transport, group);
  }
  for (const tab of tabs) {
    if (!tab.groupId) continue;
    const group = groupById.get(tab.groupId);
    if (group && groupHostId(group) === sessionHostId(tab.id) && hostReady(groupHostId(group))) {
      syncSessionGroupToDaemon(transport, tab.id, group);
    }
  }
}
