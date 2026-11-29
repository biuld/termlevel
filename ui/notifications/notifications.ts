import { cleanup, computed, signal, type NotificationPermission } from "nsh";
import { Notifications, type Notice } from "termlevel/native";
import { gitNoticeContext, type GitNoticeMeta, type NoticeMeta, type NotifyLevel } from "../shared/notify";
import { createSystemNotifier } from "./system-notifications";

export type ToastNotice = {
  title: string;
  body: string;
  level: NotifyLevel;
  git?: GitNoticeMeta;
};

/**
 * One app-level subscription; preview never reads the real notification
 * history. When `systemEnabled` is true, every new history entry also shows a
 * macOS notification; the setting itself is owned and persisted by the app.
 */
export function createNotificationCenter(
  isPreview: boolean,
  isOpen: () => boolean,
  systemEnabled: () => boolean = () => false,
  onSystemPress?: (notice: Notice) => void,
  pushDriven = false,
) {
  const entries = signal<Notice[]>([]);
  const toast = signal<ToastNotice | null>(null);
  const system = createSystemNotifier(isPreview);
  /** Prefix banner IDs with this launch, so a press from an older run matches nothing. */
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}:`;
  const systemId = (id: string) => `${run}${id}`;
  let permission: NotificationPermission = "default";
  let permissionKnown = false;
  async function refreshPermission() {
    permission = await system.permission();
    permissionKnown = true;
    return permission;
  }
  cleanup(system.onPress((id) => {
    if (!id.startsWith(run)) return;
    const notice = entries().find((entry) => entry.id === id.slice(run.length));
    if (notice) onSystemPress?.(notice);
  }));
  if (!isPreview && systemEnabled()) void refreshPermission();
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  function dismissToast() {
    if (toastTimer !== undefined) clearTimeout(toastTimer);
    toastTimer = undefined;
    toast.set(null);
  }
  cleanup(dismissToast);
  let revision = -1;
  /** Counts already announced, so startup history and read changes stay silent. */
  let announced = new Map<string, number>();
  let seeded = false;
  const canAnnounce = () => systemEnabled() && permissionKnown && permission === "granted";
  function refresh(force = false) {
    if (isPreview) return;
    let next = Notifications.revision();
    if (!force && revision === next) return;
    if (isOpen()) Notifications.readAll();
    next = Notifications.revision();
    entries.set(Notifications.list());
    revision = next;
    if (!seeded) {
      seeded = true;
      announced = new Map(entries().map((entry) => [entry.id, entry.count]));
      return;
    }
    const fresh = entries().filter((entry) => (announced.get(entry.id) ?? 0) < entry.count);
    announced = new Map(entries().map((entry) => [entry.id, entry.count]));
    if (!canAnnounce()) return;
    // Newest first in the history; banners go out oldest first.
    for (const entry of [...fresh].reverse()) system.show(systemId(entry.id), entry);
  }
  if (!isPreview) {
    refresh();
    if (!pushDriven) {
      const timer = setInterval(refresh, 250);
      cleanup(() => clearInterval(timer));
    }
  }
  const unread = computed(() => entries().filter((entry) => entry.unread).length);
  return {
    entries,
    toast,
    dismissToast,
    unread,
    refresh: () => refresh(true),
    read: () => { if (!isPreview) Notifications.readAll(); refresh(true); },
    clear: () => {
      if (!isPreview) { Notifications.clear(); system.closeAll(); }
      entries.set([]);
    },
    dismiss: (id: string) => {
      if (!isPreview) { Notifications.dismiss(id); system.close(systemId(id)); }
      entries.update(all => all.filter(entry => entry.id !== id));
    },
    report: (title: string, body: string) => {
      if (!isPreview) { Notifications.report(title, body); refresh(true); }
    },
    /** Asks macOS for permission; the Settings toggle calls this when turned on. */
    requestSystemPermission: async (): Promise<NotificationPermission> => {
      if (isPreview) return "unavailable";
      permission = await system.request();
      permissionKnown = true;
      return permission;
    },
    closeSystemNotifications: () => system.closeAll(),
    publish: (level: NotifyLevel, title: string, body: string, meta?: NoticeMeta) => {
      if (isPreview) return;
      const git = meta?.git;
      if (git) {
        Notifications.reportGit(level, git.action, git.groupId, git.repo, git.branch ?? null, title, body);
      } else if (level === "error") {
        Notifications.report(title, body);
      } else {
        Notifications.reportInfo(title, body);
      }
      refresh(true);
      dismissToast();
      // The history record stays; the banner replaces the in-app toast.
      if (canAnnounce()) return;
      const context = git ? gitNoticeContext(git) : "";
      const toastBody = body ? (context ? `${context} · ${body}` : body) : context;
      toast.set({ title, body: toastBody, level, git });
      toastTimer = setTimeout(dismissToast, 5000);
    },
  };
}

export type NotificationCenter = ReturnType<typeof createNotificationCenter>;
