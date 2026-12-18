import { cleanup, computed, signal, type NotificationPermission } from "nsh";
import { Notifications, type Notice } from "termlevel/native";
import { LOCAL_HOST_ID, splitHostKey } from "../hosts";
import { gitNoticeContext, type GitNoticeMeta, type NoticeMeta, type NotifyLevel } from "../shared/notify";
import { createSystemNotifier, type SystemNoticeSessionContext } from "./system-notifications";

export type ToastNotice = {
  title: string;
  body: string;
  level: NotifyLevel;
  git?: GitNoticeMeta;
};

/** Returns the owning host ID for a notice (`"local"` for unqualified IDs). */
export function noticeHostId(notice: Pick<Notice, "id" | "sessionId">): string {
  const fromId = splitHostKey(notice.id).hostId;
  if (fromId !== LOCAL_HOST_ID) return fromId;
  return notice.sessionId ? splitHostKey(notice.sessionId).hostId : LOCAL_HOST_ID;
}

export interface NotificationCenterOptions {
  pushDriven?: boolean;
  /** Filters which notices belong to this workspace (e.g. hiding unmounted remote sessions). */
  acceptNotice?: (notice: Notice) => boolean;
  /** Resolves a display label for remote host IDs in system banners. */
  hostLabel?: (hostId: string) => string | undefined;
  /** Resolves live tab/group context for macOS system notification banners. */
  sessionContext?: (sessionId: string) => SystemNoticeSessionContext | undefined;
}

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
  options: NotificationCenterOptions | boolean = {},
) {
  const opts: NotificationCenterOptions = typeof options === "boolean" ? { pushDriven: options } : options;
  const pushDriven = !!opts.pushDriven;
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
  function showToast(notice: ToastNotice) {
    if (isPreview || isOpen()) return;
    dismissToast();
    toast.set(notice);
    toastTimer = setTimeout(dismissToast, 5000);
  }
  cleanup(dismissToast);
  let revision = -1;
  /** Counts already announced, so startup/reconnect history and read changes stay silent. */
  const announced = new Map<string, number>();
  /** Hosts whose initial post-connect history snapshot has been seeded silently. */
  const seededHosts = new Set<string>();
  const canAnnounce = () => systemEnabled() && permissionKnown && permission === "granted";

  function filterList(raw: Notice[]): Notice[] {
    if (!Array.isArray(raw)) return [];
    return opts.acceptNotice ? raw.filter(opts.acceptNotice) : raw;
  }

  function refresh(force = false) {
    if (isPreview) return;
    let next = Notifications.revision();
    if (!force && revision === next) return;
    if (isOpen()) Notifications.readAll();
    next = Notifications.revision();
    const rawList = Notifications.list();
    const raw = Array.isArray(rawList) ? rawList : [];
    const visible = filterList(raw);
    entries.set(visible);
    revision = next;

    const fresh: Notice[] = [];
    const newlySeededHosts = new Set<string>();
    const rawIds = new Set(raw.map((entry) => entry.id));

    if (!seededHosts.has("local")) {
      seededHosts.add("local");
      for (const entry of raw) {
        announced.set(entry.id, entry.count);
        seededHosts.add(noticeHostId(entry));
      }
      return;
    }

    const visibleIds = new Set(visible.map((entry) => entry.id));
    for (const entry of raw) {
      const hid = noticeHostId(entry);
      if (!seededHosts.has(hid)) {
        // First snapshot seen after a remote host connects: seed silently without banner storms.
        newlySeededHosts.add(hid);
        announced.set(entry.id, entry.count);
        continue;
      }
      if (visibleIds.has(entry.id) && (announced.get(entry.id) ?? 0) < entry.count) {
        fresh.push(entry);
      }
      announced.set(entry.id, entry.count);
    }
    for (const hid of newlySeededHosts) seededHosts.add(hid);
    for (const id of [...announced.keys()]) {
      if (!rawIds.has(id)) announced.delete(id);
    }

    if (!canAnnounce()) return;
    // Newest first in the history; banners go out oldest first.
    for (const entry of [...fresh].reverse()) {
      const hid = noticeHostId(entry);
      const hostLabel = hid !== "local" ? opts.hostLabel?.(hid) ?? hid : undefined;
      const session = entry.sessionId ? opts.sessionContext?.(entry.sessionId) : undefined;
      system.show(systemId(entry.id), entry, hostLabel, session);
    }
  }

  /** Seeds a newly connected remote host's existing history silently so old notices do not pop banners. */
  function seedHost(hostId: string) {
    if (isPreview || !hostId || hostId === "local") return;
    const rawList = Notifications.list();
    const raw = Array.isArray(rawList) ? rawList : [];
    entries.set(filterList(raw));
    revision = Notifications.revision();
    for (const entry of raw) {
      if (noticeHostId(entry) === hostId) {
        announced.set(entry.id, entry.count);
      }
    }
    seededHosts.add(hostId);
  }

  function unseedHost(hostId: string) {
    if (!hostId || hostId === "local") return;
    seededHosts.delete(hostId);
    for (const id of [...announced.keys()]) {
      if (id.startsWith(`${hostId}::`)) announced.delete(id);
    }
    if (!isPreview) refresh(true);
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
    showToast,
    unread,
    refresh: () => refresh(true),
    seedHost,
    unseedHost,
    read: () => { if (!isPreview) Notifications.readAll(); refresh(true); },
    clear: () => {
      if (!isPreview) { Notifications.clear(); system.closeAll(); }
      announced.clear();
      entries.set([]);
    },
    dismiss: (id: string) => {
      if (!isPreview) { Notifications.dismiss(id); system.close(systemId(id)); }
      announced.delete(id);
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
