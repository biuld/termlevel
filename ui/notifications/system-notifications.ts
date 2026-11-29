import {
  Notifications as SystemNotifications,
  type NotificationPermission,
  type ShowNotificationOptions,
} from "nsh";
import type { Notice } from "termlevel/native";
import { gitNoticeContext } from "../shared/notify";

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
      show: (_id: string, _notice: Notice, _hostLabel?: string) => {},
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
    show(id: string, notice: Notice, hostLabel?: string) {
      const gitContext = notice.git ? gitNoticeContext(notice.git) : "";
      const context = [hostLabel, gitContext].filter(Boolean).join(" · ");
      const body = notice.body ? (context ? `${context} · ${notice.body}` : notice.body) : context;
      const options: ShowNotificationOptions = {
        id,
        title: notice.title || "Termlevel",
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
