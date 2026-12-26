import { cleanup, effect, platform, signal, untracked, type Signal } from "nsh";
import { Application, Menu, Tray, type currentWindow } from "nsh/desktop";
import { Runtime, Sessions } from "termlevel/native";
import trayIcon from "../../resources/brand/termlevel-tray.svg";
import type { Workspace } from "../workspace/state";
import { buildDockMenuItems, createTraySyncController, readTrayChrome, readTraySnapshot } from "./tray-sync";

export interface SystemPreferences {
  showInMenuBar: Signal<boolean>;
  showSessionCountInMenuBar: Signal<boolean>;
  keepSessionsOnQuit: Signal<boolean>;
  hideFromScreenCapture: Signal<boolean>;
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
  confirmShutdownSessions?: (onConfirmQuit: () => void, onKeepRunningQuit: () => void) => void;
  onNewTerminal: () => void;
  onNewGroup?: () => void;
  onOpenSearch?: () => void;
  onOpenSettings: () => void;
}): SystemIntegration {
  const { store, win, preview, settingsOpen, preferences, prepareShutdown, onNewTerminal, onNewGroup, onOpenSearch, onOpenSettings } = options;
  const { showInMenuBar, showSessionCountInMenuBar, keepSessionsOnQuit } = preferences;

  const isMac = platform.os === "macos";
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
    const proceed = () => {
      if (options.confirmShutdownSessions) {
        options.confirmShutdownSessions(() => { void finishQuitAndCloseAllSessions(); }, finishQuit);
        return;
      }
      void finishQuitAndCloseAllSessions();
    };
    if (!store.requestAppQuit(proceed)) {
      focusWindow();
      return;
    }
    proceed();
  }

  const trayActions = {
    focusWindow,
    onNewTerminal,
    onNewGroup,
    onOpenSearch,
    onSelectSession: (id: string) => {
      store.select(id);
      focusWindow();
    },
    onOpenSettings,
    onToggleKeepSessionsOnQuit: () => keepSessionsOnQuit.update((value) => !value),
    quitApp,
    quitAndCloseAllSessions: () => { void quitAndCloseAllSessions(); },
  };

  const trayController = createTraySyncController({
    icon: trayIcon,
    actions: trayActions,
    readSnapshot: () => untracked(() => readTraySnapshot({
      visible: isMac && !preview && showInMenuBar(),
      showSessionCountInMenuBar: showSessionCountInMenuBar(),
      keepSessionsOnQuit: keepSessionsOnQuit(),
      store,
    })),
    setTray: (tray) => Tray.set(tray),
  });

  // Reactive macOS menu bar icon and session-count badge; dropdown menu items
  // refresh synchronously on demand via `TrayOptions.onMenuOpen`.
  effect(() => {
    const visible = isMac && !preview && showInMenuBar();
    trayController.syncChrome(readTrayChrome({
      visible,
      showSessionCountInMenuBar: showSessionCountInMenuBar(),
      store,
    }));
  });

  // Reactive macOS Dock icon right-click menu (available even when menu bar icon is hidden).
  let lastDockKey = "";
  effect(() => {
    if (!isMac || preview) return;
    const snap = readTraySnapshot({
      visible: true,
      showSessionCountInMenuBar: false,
      keepSessionsOnQuit: false,
      store,
    });
    const key = snap.visible
      ? JSON.stringify([snap.overflowCount, snap.sessions.map((s) => [s.id, s.label, s.checked])])
      : "empty";
    if (key === lastDockKey) return;
    lastDockKey = key;
    Menu.setDockMenu(buildDockMenuItems(snap, trayActions));
  });

  cleanup(() => {
    trayController.dispose(isMac && !preview);
    if (isMac && !preview) Menu.setDockMenu(null);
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
