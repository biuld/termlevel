import { cleanup, effect, platform, signal, type Signal } from "nsh";
import { Application, Tray, type currentWindow } from "nsh/desktop";
import { Runtime, Sessions } from "termlevel/native";
import trayIcon from "../../resources/brand/termlevel-tray.svg";
import type { Workspace } from "../workspace/state";
import { createTraySyncController, readTraySnapshot } from "./tray-sync";

export interface SystemPreferences {
  showInMenuBar: Signal<boolean>;
  showSessionCountInMenuBar: Signal<boolean>;
  keepSessionsOnQuit: Signal<boolean>;
}

export interface SystemIntegration extends SystemPreferences {
  launchAtLogin: Signal<boolean>;
  launchAtLoginStatus: Signal<string>;
  setLaunchAtLogin: (enabled: boolean) => void;
  focusWindow: () => void;
  quitApp: () => void;
  quitAndCloseAllSessions: () => Promise<void>;
  shutdownSessions: () => Promise<void>;
}

export function createSystemIntegration(options: {
  store: Workspace;
  win: ReturnType<typeof currentWindow>;
  preview: boolean;
  settingsOpen: Signal<boolean>;
  preferences: SystemPreferences;
  prepareShutdown: () => Promise<void>;
  onNewTerminal: () => void;
  onOpenSettings: () => void;
}): SystemIntegration {
  const { store, win, preview, settingsOpen, preferences, prepareShutdown, onNewTerminal, onOpenSettings } = options;
  const { showInMenuBar, showSessionCountInMenuBar, keepSessionsOnQuit } = preferences;

  const isMac = platform.os === "macos";
  const runtimeMenuApi = Runtime as unknown as {
    watchMenuTracking?: () => Promise<void>;
    trayMenuBusy?: () => boolean;
  };
  if (isMac && !preview) {
    void runtimeMenuApi.watchMenuTracking?.();
  }
  const launchAtLogin = signal(false);
  const launchAtLoginStatus = signal("");

  async function refreshLaunchAtLogin() {
    if (preview) return;
    try {
      launchAtLogin.set(await Application.launchAtLogin());
    } catch {
      launchAtLogin.set(false);
    }
  }

  function setLaunchAtLogin(enabled: boolean) {
    launchAtLoginStatus.set("");
    if (preview) {
      launchAtLogin.set(enabled);
      return;
    }
    void Application.setLaunchAtLogin(enabled).then(() => {
      launchAtLogin.set(enabled);
    }).catch((error: unknown) => {
      launchAtLogin.set(!enabled);
      const message = String(error);
      launchAtLoginStatus.set(message.includes("UNAVAILABLE") || message.includes("unavailable")
        ? "Unavailable in this build. Use a packaged Termlevel.app to manage macOS Login Items."
        : "macOS could not update Login Items. Check System Settings → General → Login Items.");
    });
  }

  effect(() => {
    if (settingsOpen()) void refreshLaunchAtLogin();
  });

  function focusWindow() {
    if (isMac && !preview) {
      void Runtime.activateApp().finally(() => {
        win.focus();
      });
      return;
    }
    win.focus();
  }

  let shutdownSessionsPromise: Promise<void> | null = null;
  function shutdownSessions(): Promise<void> {
    if (preview) return Promise.resolve();
    if (shutdownSessionsPromise) return shutdownSessionsPromise;
    shutdownSessionsPromise = (async () => {
      Sessions.shutdown();
      for (let attempt = 0; attempt < 30 && !Sessions.settled(); attempt++) {
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
      }
    })();
    return shutdownSessionsPromise;
  }

  function finishQuit() {
    void prepareShutdown().finally(() => {
      Application.quit();
    });
  }

  async function finishQuitAndCloseAllSessions() {
    try {
      await prepareShutdown();
      await shutdownSessions();
    } finally {
      Application.quit();
    }
  }

  function quitApp() {
    if (!preview && !keepSessionsOnQuit()) {
      void quitAndCloseAllSessions();
      return;
    }
    if (!store.requestAppQuit(finishQuit)) {
      focusWindow();
      return;
    }
    finishQuit();
  }

  async function quitAndCloseAllSessions() {
    if (!store.requestAppQuit(() => { void finishQuitAndCloseAllSessions(); })) {
      focusWindow();
      return;
    }
    await finishQuitAndCloseAllSessions();
  }

  const trayController = createTraySyncController({
    icon: trayIcon,
    actions: {
      focusWindow,
      onNewTerminal,
      onSelectSession: (id) => {
        store.select(id);
        focusWindow();
      },
      onOpenSettings,
      onToggleKeepSessionsOnQuit: () => keepSessionsOnQuit.update((value) => !value),
      quitApp,
      quitAndCloseAllSessions: () => { void quitAndCloseAllSessions(); },
    },
    setTray: (tray) => Tray.set(tray),
    isMenuBusy: () => {
      if (!isMac || preview) return false;
      return runtimeMenuApi.trayMenuBusy?.() === true;
    },
  });

  // Reactive macOS menu bar icon and dropdown menu (active while foreground UI runs).
  effect(() => {
    const visible = isMac && !preview && showInMenuBar();
    trayController.sync(readTraySnapshot({
      visible,
      showSessionCountInMenuBar: showSessionCountInMenuBar(),
      keepSessionsOnQuit: keepSessionsOnQuit(),
      store,
    }));
  });

  cleanup(() => {
    trayController.dispose(isMac && !preview);
  });

  return {
    ...preferences,
    launchAtLogin,
    launchAtLoginStatus,
    setLaunchAtLogin,
    focusWindow,
    quitApp,
    quitAndCloseAllSessions,
    shutdownSessions,
  };
}
