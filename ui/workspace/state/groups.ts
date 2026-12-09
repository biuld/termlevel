import { batch, type Signal } from "nsh";
import { canCombineHosts, canJoinGroup, groupHostId, homeWorkspaceKey, remoteHostId, resolveTabHostId, sessionHostId } from "../../hosts";
import { groupPalette, type GroupColor } from "../../shared/theme";
import { panes, type Pane, type TilingState } from "../tiling";
import { daemonGroupId, normalizeGroupColor, removeGroupFromDaemon, syncGroupToDaemon, syncSessionGroupToDaemon } from "./daemon-sync";
import { groupName } from "./initial";
import type { DaemonGroupMeta, SessionListItem, SessionTransport, Tab, TabGroup } from "./types";

type State<T> = Signal<T>;
type Context = {
  transport?: SessionTransport;
  groups: State<TabGroup[]>; tabs: State<Tab[]>; expanded: State<boolean>;
  workspaceKey: State<string>; layouts: State<Record<string, TilingState>>;
  activeId: () => string | null; nextSequence: () => number;
  tab: (id: string) => Tab | undefined; group: (id: string) => TabGroup | undefined;
  addTab: (id?: string | null, focus?: boolean) => unknown;
  attachSession: (session: SessionListItem, groupId: string | null, focus?: boolean) => string;
  closeTabs: (ids: string[]) => void; detachTabs: (ids: string[]) => void;
  layoutOf: (key: string) => TilingState; layoutKey: (id: string | null | undefined, hostId?: string | null) => string;
  layoutSessions: (id: string | null, hostId?: string | null) => string[]; placeSplit: (from: string | null, to: string | null, hostId?: string | null) => void;
  select: (id: string, acknowledge?: boolean) => void; forgetSession: (id: string) => void;
  patchGroup: (id: string, patch: Partial<Omit<TabGroup, "id">>) => void;
  forgetFiles: (id: string) => void;
  nextPane: (id: string) => Pane; setLayout: (key: string, state: TilingState) => void;
};

export function groupOperations(context: Context) {
  const { transport, groups, tabs, expanded, workspaceKey, layouts, activeId, nextSequence, tab, group, addTab, attachSession, closeTabs, detachTabs, layoutOf, layoutKey, layoutSessions, placeSplit, select, forgetSession, patchGroup, nextPane, setLayout, forgetFiles } = context;
  /** A palette color not already on a group (reserving gray for `~` first), or any color once all are used. */
  function nextGroupColor(): GroupColor {
    const used = new Set<GroupColor>(["gray", ...groups().map((item) => item.color)]);
    const open = groupPalette.filter((item) => !used.has(item.id));
    const pool = open.length > 0 ? open : [...groupPalette];
    return pool[Math.floor(Math.random() * pool.length)].id;
  }

  function addGroup(cwd: string, hostId?: string) {
    const directory = cwd.trim() || "~";
    const seq = nextSequence();
    const id = `group-${seq}`;
    const color = nextGroupColor();
    const remoteHost = hostId && hostId !== "local" ? hostId : undefined;
    const remoteGroupId = remoteHost ? `group-${Date.now().toString(36)}-${seq}` : undefined;
    const created: TabGroup = {
      id, title: groupName(directory, remoteHost), cwd: directory, color, collapsed: false,
      ...(remoteHost ? { hostId: remoteHost, remoteGroupId } : {}),
    };
    batch(() => {
      groups.update((all) => [...all, created]);
      expanded.set(true);
    });
    syncGroupToDaemon(transport, created);
    addTab(id);
    return id;
  }

  function attachRemoteGroup(hostId: string, remoteGroup: DaemonGroupMeta, remoteSessions: SessionListItem[]) {
    const isLocal = !hostId || hostId === "local";
    const normalizedColor = normalizeGroupColor(remoteGroup.color);
    const existing = groups().find((g) =>
      (isLocal ? (!g.hostId || g.hostId === "local") : g.hostId === hostId)
      && daemonGroupId(g) === remoteGroup.id,
    );
    let targetId: string;
    batch(() => {
      if (existing) {
        targetId = existing.id;
        groups.update((all) => all.map((g) => g.id === existing.id
          ? { ...g, title: remoteGroup.title, cwd: remoteGroup.cwd, color: normalizedColor, collapsed: false }
          : g));
      } else {
        targetId = isLocal && !group(remoteGroup.id) ? remoteGroup.id : `group-${nextSequence()}`;
        groups.update((all) => [...all, {
          id: targetId,
          title: remoteGroup.title,
          cwd: remoteGroup.cwd,
          color: normalizedColor,
          collapsed: false,
          ...(isLocal ? {} : { hostId, remoteGroupId: remoteGroup.id }),
        }]);
      }
      expanded.set(true);
      let firstAttached: string | null = null;
      for (const session of remoteSessions) {
        const attachedId = attachSession(session, targetId, false);
        if (!firstAttached) firstAttached = attachedId;
      }
      const focusId = firstAttached ?? tabs().find((t) => t.groupId === targetId)?.id ?? null;
      if (focusId) select(focusId);
      else workspaceKey.set(targetId);
    });
    return targetId!;
  }

  function ungroupLocal(id: string, syncDaemon: boolean) {
    const target = group(id);
    const homeKey = homeWorkspaceKey(groupHostId(target));
    const members = tabs().filter(t => t.groupId === id);
    const viewing = workspaceKey() === id;
    const groupLayout = layoutOf(id);
    const loose = layoutOf(homeKey);
    const kept = panes(groupLayout.root).find(p => p.id === groupLayout.focusedPaneId)?.sessionId ?? members[0]?.id;
    if (syncDaemon) {
      for (const member of members) syncSessionGroupToDaemon(transport, member.id, undefined);
      removeGroupFromDaemon(transport, target);
    }
    batch(() => {
      forgetFiles(id);
      tabs.update((all) => all.map((t) => t.groupId === id ? { ...t, groupId: null } : t));
      groups.update((all) => all.filter((g) => g.id !== id));
      // An empty ungrouped workspace inherits the group's arrangement. A workspace
      // that already has panes keeps it; the terminal on screen is placed into it.
      const adopted = !loose.root && groupLayout.root ? groupLayout : loose;
      layouts.update(all => {
        const copy: Record<string, TilingState> = { ...all, [homeKey]: adopted };
        delete copy[id];
        return copy;
      });
      if (viewing && kept) {
        workspaceKey.set(homeKey);
        select(kept);
      } else if (viewing) {
        const fallback = tabs()[0];
        if (fallback) select(fallback.id);
        else workspaceKey.set(homeKey);
      }
    });
  }

  function ungroup(id: string) { ungroupLocal(id, true); }

  function removeGroupLocal(id: string, mode: "close" | "detach") {
    const target = group(id);
    const memberIds = tabs().filter(t => t.groupId === id).map(t => t.id);
    batch(() => {
      forgetFiles(id);
      if (mode === "close") {
        closeTabs(memberIds);
        removeGroupFromDaemon(transport, target);
      } else {
        detachTabs(memberIds);
      }
      groups.update((all) => all.filter((g) => g.id !== id));
      if (workspaceKey() === id) {
        const fallback = tabs()[0];
        if (fallback) select(fallback.id);
        else workspaceKey.set(homeWorkspaceKey(groupHostId(target)));
      }
      layouts.update(all => {
        if (!(id in all)) return all;
        const copy = { ...all };
        delete copy[id];
        return copy;
      });
    });
  }

  function closeGroup(id: string) { removeGroupLocal(id, "close"); }
  function detachGroup(id: string) { removeGroupLocal(id, "detach"); }

  /** Moves `id` into a section without changing its session id.
   * `beforeId` is the tab it should precede; null appends to that section.
   * A group destination expands the group. */
  function placeTabInternal(
    id: string,
    destination: { groupId: string | null; pinned: boolean; beforeId: string | null },
    syncDaemon: boolean,
  ) {
    const current = tab(id);
    if (!current) return;
    if (destination.beforeId === id && destination.groupId === current.groupId && destination.pinned === current.pinned) return;
    const destinationGroup = destination.groupId ? group(destination.groupId) : undefined;
    if (destination.groupId && !destinationGroup) return;
    const sourceGroup = current.groupId ? group(current.groupId) : undefined;
    if (!canJoinGroup(resolveTabHostId(id, sourceGroup), destinationGroup)) return;
    const pinned = destination.pinned;
    const groupId = destination.groupId;
    const from = tabs().findIndex((t) => t.id === id);
    const next = tabs().filter((t) => t.id !== id);
    let index = next.length;
    if (destination.beforeId && destination.beforeId !== id) {
      const at = next.findIndex((t) => t.id === destination.beforeId);
      if (at < 0) return;
      index = at;
    } else {
      let last = -1;
      next.forEach((t, i) => {
        if (t.groupId === groupId && t.pinned === pinned) last = i;
      });
      if (last >= 0) index = last + 1;
    }
    if (current.groupId === groupId && current.pinned === pinned && from === index) return;
    next.splice(index, 0, { ...current, groupId, pinned });
    const tabHost = resolveTabHostId(id, sourceGroup);
    const previousKey = layoutKey(current.groupId, tabHost);
    const nextKey = layoutKey(groupId, tabHost);
    const follow = activeId() === id;
    batch(() => {
      tabs.set(next);
      if (groupId && syncDaemon) patchGroup(groupId, { collapsed: false });
      if (previousKey !== nextKey) {
        forgetSession(id);
        if (follow) select(id);
      }
    });
    if (syncDaemon && current.groupId !== groupId) {
      syncSessionGroupToDaemon(transport, id, groupId ? group(groupId) : undefined);
    }
  }

  function placeTab(id: string, destination: { groupId: string | null; pinned: boolean; beforeId: string | null }) {
    placeTabInternal(id, destination, true);
  }

  /** Projects a daemon-side session group change locally without echoing back to `termleveld`. */
  function applySessionGroup(id: string, destinationGroupId: string | null) {
    const current = tab(id);
    if (!current || current.groupId === destinationGroupId) return;
    placeTabInternal(id, { groupId: destinationGroupId, pinned: current.pinned, beforeId: null }, false);
  }

  function inSplit(id: string) {
    const current = tab(id);
    if (!current) return false;
    const ids = layoutSessions(current.groupId, current.groupId ? undefined : sessionHostId(id));
    return ids.length >= 2 && ids.includes(id);
  }
  function moveTab(id: string, destination: string | null) {
    const current = tab(id);
    if (current && inSplit(id)) {
      placeSplit(current.groupId, destination, resolveTabHostId(id, current.groupId ? group(current.groupId) : undefined));
      return;
    }
    if (current) placeTab(id, { groupId: destination, pinned: current.pinned, beforeId: null });
  }

  /** Drops `sourceId` on a tab that is not already in a group.
   * Both land in a new group, `sourceId` before the target when `before` is set.
   * Session ids and pins stay the same. */
  function combineTabs(sourceId: string, targetId: string, before: boolean) {
    const source = tab(sourceId);
    const target = tab(targetId);
    if (!source || !target || sourceId === targetId || target.groupId) return null;
    const sourceHost = resolveTabHostId(sourceId, source.groupId ? group(source.groupId) : undefined);
    const targetHost = resolveTabHostId(targetId, undefined);
    if (!canCombineHosts(sourceHost, targetHost)) return null;
    const remoteHost = remoteHostId(targetHost);
    const seq = nextSequence();
    const groupId = `group-${seq}`;
    const remoteGroupId = remoteHost ? `group-${Date.now().toString(36)}-${seq}` : undefined;
    const ordered = (before ? [source, target] : [target, source]).map((item) => ({ ...item, groupId }));
    const next = tabs().filter((item) => item.id !== sourceId && item.id !== targetId);
    const targetIndex = tabs().findIndex((item) => item.id === targetId);
    const sourceWasBefore = tabs().findIndex((item) => item.id === sourceId) < targetIndex;
    next.splice(Math.max(0, targetIndex - (sourceWasBefore ? 1 : 0)), 0, ...ordered);
    const cwd = target.cwd || "~";
    const color = nextGroupColor();
    const follow = activeId() === sourceId || activeId() === targetId;
    const shown = follow ? activeId()! : targetId;
    const created: TabGroup = {
      id: groupId,
      title: groupName(cwd, remoteHost),
      cwd,
      color,
      collapsed: false,
      ...(remoteHost ? { hostId: remoteHost, remoteGroupId } : {}),
    };
    batch(() => {
      groups.update((all) => [...all, created]);
      tabs.set(next);
      expanded.set(true);
      forgetSession(sourceId);
      forgetSession(targetId);
      const pane = nextPane(shown);
      setLayout(groupId, { root: pane, focusedPaneId: pane.id, zoomed: false });
      if (follow) select(shown);
    });
    syncGroupToDaemon(transport, created);
    syncSessionGroupToDaemon(transport, sourceId, created);
    syncSessionGroupToDaemon(transport, targetId, created);
    return groupId;
  }

  function togglePin(id: string) {
    const current = tab(id);
    if (!current) return;
    placeTab(id, { groupId: current.groupId, pinned: !current.pinned, beforeId: null });
  }

  function step(direction: number) {
    const all = tabs();
    if (!all.length) return;
    const index = all.findIndex((t) => t.id === activeId());
    select(all[(index + direction + all.length) % all.length].id);
  }

  function reorder(id: string, direction: number) {
    const current = tab(id);
    if (!current) return;
    const all = [...tabs()];
    const peers = all.filter((t) => t.groupId === current.groupId && t.pinned === current.pinned);
    const target = peers[peers.findIndex((t) => t.id === id) + direction];
    if (!target) return;
    const a = all.findIndex((t) => t.id === id);
    const b = all.findIndex((t) => t.id === target.id);
    [all[a], all[b]] = [all[b], all[a]];
    tabs.set(all);
  }

  function applyDaemonGroups(
    hostId: string,
    daemonGroups: DaemonGroupMeta[],
    removedDaemonGroupIds?: ReadonlySet<string>,
  ) {
    const isLocal = !hostId || hostId === "local";
    const byId = new Map(daemonGroups.map((g) => [g.id, g]));
    const removedLocalIds: string[] = [];
    let changed = false;
    const next = groups().map((g) => {
      const matchesHost = isLocal ? (!g.hostId || g.hostId === "local") : g.hostId === hostId;
      if (!matchesHost) return g;
      const dgid = daemonGroupId(g);
      const meta = byId.get(dgid);
      if (!meta) {
        if (removedDaemonGroupIds?.has(dgid)) removedLocalIds.push(g.id);
        return g;
      }
      const nextColor = normalizeGroupColor(meta.color);
      if (g.title === meta.title && g.cwd === meta.cwd && g.color === nextColor) return g;
      changed = true;
      return { ...g, title: meta.title, cwd: meta.cwd, color: nextColor };
    });
    if (changed) groups.set(next);
    for (const localId of removedLocalIds) {
      ungroupLocal(localId, false);
    }
  }

  return { addGroup, attachRemoteGroup, applyDaemonGroups, applySessionGroup, ungroup, closeGroup, detachGroup, placeTab, inSplit, moveTab, combineTabs, togglePin, step, reorder };
}
