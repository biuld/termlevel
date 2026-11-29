import type { Point } from "nsh";
import { Menu } from "nsh/desktop";
import type { Workspace } from "./state";

export function openSidebarTabMenu(store: Workspace, id: string, rename: () => void, at?: Point) {
  return Menu.popup([
    { label: "Rename terminal…", onSelect: rename },
    { label: store.tab(id)?.pinned ? "Unpin terminal" : "Pin terminal", onSelect: () => store.togglePin(id) },
    { label: store.inSplit(id) ? "Move split to group" : "Move to group", submenu: [
      { label: "No group", checked: !store.tab(id)?.groupId, disabled: store.inSplit(id) && !store.tab(id)?.groupId, onSelect: () => store.moveTab(id, null) },
      ...store.groups().map((g) => ({
        label: store.groupTitle(g.id), checked: store.tab(id)?.groupId === g.id, disabled: store.inSplit(id) && store.tab(id)?.groupId === g.id,
        onSelect: () => store.moveTab(id, g.id),
      })),
    ] },
    { type: "separator" },
    { label: "Move up", onSelect: () => store.reorder(id, -1) },
    { label: "Move down", onSelect: () => store.reorder(id, 1) },
    { type: "separator" },
    { label: "Detach terminal", onSelect: () => store.detachTab(id) },
    { label: "Close terminal", onSelect: () => store.closeTab(id) },
  ], at);
}
