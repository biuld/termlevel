import { pathBasename } from "../../shared/format";
import type { SystemNoticeSessionContext } from "../../notifications/system-notifications";
import type { Workspace } from "../../workspace/state";

/** Short directory and group context for a terminal session in notification UIs. */
export function sessionNoticeDetail(store: Workspace, id: string): string {
  const tab = store.tabStructural(id);
  if (!tab) return "";
  const name = pathBasename(tab.liveCwd ?? tab.cwd);
  const group = tab.groupId ? store.groupTitle(tab.groupId) : "";
  if (group && name && group !== name) return `${name} · ${group}`;
  return group || name;
}

/** Live tab title and directory/group context for macOS system notification banners. */
export function sessionSystemNoticeContext(store: Workspace, id: string): SystemNoticeSessionContext | undefined {
  const tab = store.tabStructural(id);
  if (!tab) return undefined;
  const detail = sessionNoticeDetail(store, id);
  return {
    title: tab.title || undefined,
    customTitle: !!tab.customTitle,
    detail: detail || undefined,
  };
}
