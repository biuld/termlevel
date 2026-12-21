import {
  Notifications as SystemNotifications,
  type NotificationPermission,
  type ShowNotificationOptions,
} from "nsh";
import type { Notice } from "termlevel/native";
import { gitNoticeContext, programAppName, programNoticeCategory, programNoticeFallback } from "../shared/notify";

export interface SystemNoticeSessionContext {
  title?: string;
  customTitle?: boolean;
  detail?: string;
}

function sameText(a?: string | null, b?: string | null): boolean {
  return !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Formats title and body for macOS UserNotifications with live tab/group context. */
export function formatSystemNotice(
  notice: Notice,
  hostLabel?: string,
  session?: SystemNoticeSessionContext,
): { title: string; body: string } {
  if (notice.program) {
    const category = programNoticeCategory(notice.level, notice.program.kind);
    const sep = notice.title.indexOf(" · ");
    const fallbackSource = sep > 0 ? notice.title.slice(sep + 3) : "";
    const sourceName = (session?.title && (session.customTitle || !notice.sourceTitle))
      ? session.title
      : notice.sourceTitle || fallbackSource || "Terminal";
    const title = `${category} · ${sourceName}`;

    const appName = programAppName(notice.program.app);
    const message = notice.program.message?.trim() || "";
    const taskTitle = notice.program.title?.trim() || "";
    const hasCustomText = !!(message || taskTitle);
    const primary = message || taskTitle || programNoticeFallback(notice.level, notice.program.kind, notice.program.app);
    const secondaryTitle = message && taskTitle && !sameText(taskTitle, message) ? taskTitle : "";
    const showApp = hasCustomText && !!appName
      && !sameText(appName, sourceName)
      && !sameText(notice.program.app, sourceName)
      && !sameText(appName, primary)
      && !sameText(appName, secondaryTitle);
    const detail = session?.detail
      && !sameText(session.detail, sourceName)
      && !sameText(session.detail, session?.title)
      && !title.endsWith(session.detail)
      ? session.detail
      : "";
    const body = [primary, secondaryTitle, showApp ? appName : "", hostLabel, detail]
      .filter(Boolean)
      .join(" · ");
    return { title, body };
  }

  const title = notice.title || "Termlevel";
  const gitContext = notice.git ? gitNoticeContext(notice.git) : "";
  const sessionTag = session?.title && session.title !== title ? session.title : "";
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
