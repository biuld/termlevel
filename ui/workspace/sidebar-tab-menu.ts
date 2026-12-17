import type { Point } from "nsh";
import { Menu } from "nsh/desktop";
import { canJoinGroup, isRemoteSession, resolveTabHostId, sessionHostId } from "../hosts";
import type { Workspace } from "./state";

export function openSidebarTabMenu(store: Workspace, id: string, rename: () => void, at?: Point) {
  const current = store.tab(id);
  const currentGroup = current?.groupId ? store.group(current.groupId) : undefined;
  const remote = isRemoteSession(id, currentGroup);
  const movingSplit = store.inSplit(id);
  const movedHosts = movingSplit
    ? store.layoutSessions(current?.groupId ?? null, current?.groupId ? undefined : sessionHostId(id)).map((sid) => {
      const member = store.tab(sid);
      return resolveTabHostId(sid, member?.groupId ? store.group(member.groupId) : undefined);
    })
    : [resolveTabHostId(id, currentGroup)];
  const compatibleGroups = store.groups().filter((g) => movedHosts.every((host) => canJoinGroup(host, g)));
  return Menu.popup([
    { label: "Rename terminal…", symbol: "pencil", onSelect: rename },
    { label: current?.pinned ? "Unpin terminal" : "Pin terminal", symbol: current?.pinned ? "pin.slash" : "pin", onSelect: () => store.togglePin(id) },
    { label: movingSplit ? "Move split to group" : "Move to group", symbol: "folder", submenu: [
      { label: "~", checked: !current?.groupId, disabled: movingSplit && !current?.groupId, onSelect: () => store.moveTab(id, null) },
      ...compatibleGroups.map((g) => ({
        label: store.groupTitle(g.id), checked: current?.groupId === g.id, disabled: movingSplit && current?.groupId === g.id,
        onSelect: () => store.moveTab(id, g.id),
      })),
    ] },
    { type: "separator" },
    { label: "Move up", symbol: "arrow.up", onSelect: () => store.reorder(id, -1) },
    { label: "Move down", symbol: "arrow.down", onSelect: () => store.reorder(id, 1) },
    { type: "separator" },
    ...(remote ? [{ label: "Detach terminal", symbol: "rectangle.portrait.and.arrow.right", onSelect: () => store.detachTab(id) }] : []),
    { label: "Close terminal", symbol: "xmark.circle", destructive: true, onSelect: () => store.requestCloseTab(id) },
  ], at);
}
