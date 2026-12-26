import type { MenuItem, TrayOptions } from "nsh/desktop";
import type { Workspace } from "../workspace/state";

export const MAX_TRAY_SESSIONS = 12;

export type TrayStatusTag = "" | "exited" | "error" | "blocked";

export interface TraySessionEntry {
  id: string;
  label: string;
  checked: boolean;
  statusTag: TrayStatusTag;
}

export type TrayChrome =
  | { visible: false }
  | {
    visible: true;
    tooltip: string;
    titleText: string;
  };

export type TraySnapshot =
  | { visible: false }
  | {
    visible: true;
    tooltip: string;
    titleText: string;
    keepSessionsOnQuit: boolean;
    overflowCount: number;
    sessions: TraySessionEntry[];
  };

export interface TrayActions {
  focusWindow: () => void;
  onNewTerminal: () => void;
  onNewGroup?: () => void;
  onOpenSearch?: () => void;
  onSelectSession: (id: string) => void;
  onOpenSettings: () => void;
  onToggleKeepSessionsOnQuit: () => void;
  quitApp: () => void;
  quitAndCloseAllSessions: () => void;
}

function trayTooltip(count: number): string {
  return count === 0
    ? "Termlevel — No active sessions"
    : `Termlevel — ${count} active ${count === 1 ? "session" : "sessions"}`;
}

function trayTitleText(showSessionCountInMenuBar: boolean, count: number): string {
  return showSessionCountInMenuBar && count > 0 ? String(count) : "";
}

/**
 * Reads only the visible menu-bar chrome (visibility, tooltip, session count badge).
 * Keeps reactive tray updates independent of per-tab title/status churn while
 * `TrayOptions.onMenuOpen` refreshes dropdown items on demand.
 */
export function readTrayChrome(options: {
  visible: boolean;
  showSessionCountInMenuBar: boolean;
  store: Workspace;
}): TrayChrome {
  if (!options.visible) return { visible: false };
  const count = options.store.tabs().length;
  return {
    visible: true,
    tooltip: trayTooltip(count),
    titleText: trayTitleText(options.showSessionCountInMenuBar, count),
  };
}

export function readTraySnapshot(options: {
  visible: boolean;
  showSessionCountInMenuBar: boolean;
  keepSessionsOnQuit: boolean;
  store: Workspace;
}): TraySnapshot {
  if (!options.visible) return { visible: false };
  const { store } = options;
  const tabs = store.tabs();
  const count = tabs.length;
  const activeId = store.activeId();
  const sessions: TraySessionEntry[] = tabs.slice(0, MAX_TRAY_SESSIONS).map((tab) => {
    const group = tab.groupId ? store.groupTitle(tab.groupId) : "";
    const rt = store.tabRuntime(tab.id);
    const statusTag: TrayStatusTag = rt.state === "exited"
      ? "exited"
      : rt.state === "error"
        ? "error"
        : rt.status?.state === "blocked"
          ? "blocked"
          : "";
    const suffix = statusTag === "exited"
      ? " · exited"
      : statusTag === "error"
        ? " · error"
        : statusTag === "blocked"
          ? " · needs attention"
          : "";
    const label = group ? `${tab.title} — ${group}${suffix}` : `${tab.title}${suffix}`;
    return {
      id: tab.id,
      label,
      checked: activeId === tab.id,
      statusTag,
    };
  });

  return {
    visible: true,
    tooltip: trayTooltip(count),
    titleText: trayTitleText(options.showSessionCountInMenuBar, count),
    keepSessionsOnQuit: options.keepSessionsOnQuit,
    overflowCount: Math.max(0, count - MAX_TRAY_SESSIONS),
    sessions,
  };
}

export function buildTrayOptions(
  snapshot: TraySnapshot,
  icon: TrayOptions["icon"],
  actions: TrayActions,
  onMenuOpen?: () => void,
): TrayOptions | null {
  if (!snapshot.visible) return null;
  const sessionItems: (MenuItem | false)[] = snapshot.sessions.length === 0
    ? [{ label: "No active sessions", disabled: true }]
    : [
      ...snapshot.sessions.map((session): MenuItem => ({
        label: session.label,
        checked: session.checked,
        onSelect: () => actions.onSelectSession(session.id),
      })),
      snapshot.overflowCount > 0 && {
        label: `+${snapshot.overflowCount} more sessions…`,
        onSelect: actions.focusWindow,
      },
    ];

  return {
    icon,
    tooltip: snapshot.tooltip,
    title: snapshot.titleText ? [{ text: snapshot.titleText }] : [],
    ...(onMenuOpen ? { onMenuOpen } : {}),
    menu: [
      { label: "Focus Termlevel", symbol: "macwindow", onSelect: actions.focusWindow },
      {
        label: "New Terminal",
        symbol: "terminal",
        onSelect: () => {
          actions.onNewTerminal();
          actions.focusWindow();
        },
      },
      { type: "separator" },
      ...sessionItems,
      { type: "separator" },
      {
        label: "Settings…",
        symbol: "gearshape",
        onSelect: () => {
          actions.focusWindow();
          actions.onOpenSettings();
        },
      },
      { type: "separator" },
      {
        label: "Keep Sessions Running After Quitting",
        checked: snapshot.keepSessionsOnQuit,
        onSelect: actions.onToggleKeepSessionsOnQuit,
      },
      { type: "separator" },
      { label: "Quit Termlevel", symbol: "power", onSelect: actions.quitApp },
      { label: "Quit and Close All Sessions", symbol: "xmark.circle", destructive: true, onSelect: actions.quitAndCloseAllSessions },
    ],
  };
}

/** Builds the macOS Dock icon right-click menu items from the active session snapshot. */
export function buildDockMenuItems(
  snapshot: TraySnapshot,
  actions: TrayActions,
): (MenuItem | false)[] {
  const sessionItems: (MenuItem | false)[] = !snapshot.visible || snapshot.sessions.length === 0
    ? [{ label: "No active sessions", disabled: true }]
    : [
      ...snapshot.sessions.map((session): MenuItem => ({
        label: session.label,
        checked: session.checked,
        onSelect: () => actions.onSelectSession(session.id),
      })),
      snapshot.overflowCount > 0 && {
        label: `+${snapshot.overflowCount} more sessions…`,
        onSelect: actions.focusWindow,
      },
    ];

  return [
    {
      label: "New Terminal",
      symbol: "terminal",
      onSelect: () => {
        actions.onNewTerminal();
        actions.focusWindow();
      },
    },
    !!actions.onNewGroup && {
      label: "New Group…",
      symbol: "folder.badge.plus",
      onSelect: () => {
        actions.focusWindow();
        actions.onNewGroup?.();
      },
    },
    !!actions.onOpenSearch && {
      label: "Search Everywhere…",
      symbol: "magnifyingglass",
      onSelect: () => {
        actions.focusWindow();
        actions.onOpenSearch?.();
      },
    },
    { type: "separator" },
    ...sessionItems,
    { type: "separator" },
    {
      label: "Settings…",
      symbol: "gearshape",
      onSelect: () => {
        actions.focusWindow();
        actions.onOpenSettings();
      },
    },
  ];
}

function chromeKey(chrome: TrayChrome): string {
  if (!chrome.visible) return "hidden";
  return JSON.stringify([chrome.tooltip, chrome.titleText]);
}

/**
 * Coordinates macOS `Tray.set` updates using NSH 0.11's `onMenuOpen` hook:
 * reactive updates run only when visible menu-bar chrome (visibility, tooltip,
 * session count badge) changes, while dropdown menu items refresh synchronously
 * right before macOS opens the menu.
 */
export function createTraySyncController(options: {
  icon: TrayOptions["icon"];
  actions: TrayActions;
  readSnapshot: () => TraySnapshot;
  setTray: (tray: TrayOptions | null) => void;
}) {
  let appliedChromeKey: string | null = null;
  let disposed = false;

  const refreshMenu = () => {
    if (disposed) return;
    const snapshot = options.readSnapshot();
    appliedChromeKey = chromeKey(snapshot);
    options.setTray(buildTrayOptions(snapshot, options.icon, options.actions, refreshMenu));
  };

  function syncChrome(chrome: TrayChrome) {
    if (disposed) return;
    const nextKey = chromeKey(chrome);
    if (nextKey === appliedChromeKey) return;
    if (!chrome.visible) {
      appliedChromeKey = nextKey;
      options.setTray(null);
      return;
    }
    refreshMenu();
  }

  function dispose(clearTray: boolean) {
    disposed = true;
    if (clearTray) options.setTray(null);
  }

  return { syncChrome, refreshMenu, dispose };
}
