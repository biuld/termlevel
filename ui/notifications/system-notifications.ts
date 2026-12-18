import {
  Notifications as SystemNotifications,
  type NotificationPermission,
  type ShowNotificationOptions,
} from "nsh";
import type { Notice } from "termlevel/native";
import { gitNoticeContext } from "../shared/notify";

export interface SystemNoticeSessionContext {
  title?: string;
  customTitle?: boolean;
  detail?: string;
}

/** Formats title and body for macOS UserNotifications with live tab/group context. */
export function formatSystemNotice(
  notice: Notice,
  hostLabel?: string,
  session?: SystemNoticeSessionContext,
): { title: string; body: string } {
  let title = notice.title || "Termlevel";
  if (notice.program && session?.title && (session.customTitle || !notice.sourceTitle)) {
    const sep = title.indexOf(" · ");
    if (sep > 0) title = `${title.slice(0, sep)} · ${session.title}`;
  }
  const gitContext = notice.git ? gitNoticeContext(notice.git) : "";
  const sessionTag = !notice.program && session?.title && session.title !== title ? session.title : "";
  const detail = session?.detail && session.detail !== session?.title && !title.endsWith(session.detail)
    ? session.detail
    : "";
  const context = [hostLabel, sessionTag, detail, gitContext].filter(Boolean).join(" · ");
  const body = notice.body ? (context ? `${context} · ${notice.body}` : notice.body) : context;
  return { title, body };
}

/**
 * macOS UserNotifications through NSH. A development host has no bundle
 * identifier, so `permission()` there is `unavailable`; banners need a
 * packaged `.app`. Preview and headless hosts never touch the real center.
 */
export function createSystemNotifier(isPreview: boolean) {
  if (isPreview) {
    return {
      permission: async (): Promise<NotificationPermission> => "unavailable",
      request: async (): Promise<NotificationPermission> => "unavailable",
      show: (_id: string, _notice: Notice, _hostLabel?: string, _session?: SystemNoticeSessionContext) => {},
      close: (_id: string) => {},
      closeAll: () => {},
      onPress: (_listener: (id: string) => void) => () => {},
    };
  }
  const ignore = () => {};
  return {
    async permission(): Promise<NotificationPermission> {
      try { return await SystemNotifications.permission(); }
      catch { return "unavailable"; }
    },
    async request(): Promise<NotificationPermission> {
      try { return await SystemNotifications.requestPermission(); }
      catch { return "unavailable"; }
    },
    show(id: string, notice: Notice, hostLabel?: string, session?: SystemNoticeSessionContext) {
      const { title, body } = formatSystemNotice(notice, hostLabel, session);
      const options: ShowNotificationOptions = {
        id,
        title,
        body,
        // The terminal already rang: a silent banner avoids a second sound.
        silent: notice.source === "terminal" && notice.title === "Terminal bell",
      };
      try { void SystemNotifications.show(options).catch(ignore); }
      catch { /* Unavailable hosts and refused capabilities stay silent. */ }
    },
    close(id: string) {
      try { void SystemNotifications.close(id).catch(ignore); }
      catch { /* Nothing to close. */ }
    },
    closeAll() {
      try { void SystemNotifications.closeAll().catch(ignore); }
      catch { /* Nothing to close. */ }
    },
    onPress(listener: (id: string) => void) {
      try { return SystemNotifications.on("press", press => listener(press.id)); }
      catch { return () => {}; }
    },
  };
}
