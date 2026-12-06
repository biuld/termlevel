import type { MenuItem, TrayOptions } from "nsh/desktop";
import type { Workspace } from "../workspace/state";

export const MAX_TRAY_SESSIONS = 12;
export const TRAY_TITLE_DEBOUNCE_MS = 500;
export const TRAY_BUSY_RETRY_MS = 100;

export type TrayStatusTag = "" | "exited" | "error" | "blocked";

export interface TraySessionEntry {
  id: string;
  label: string;
  checked: boolean;
  statusTag: TrayStatusTag;
}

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
  onSelectSession: (id: string) => void;
  onOpenSettings: () => void;
  onToggleKeepSessionsOnQuit: () => void;
  quitApp: () => void;
  quitAndCloseAllSessions: () => void;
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
    tooltip: count === 0
      ? "Termlevel — No active sessions"
      : `Termlevel — ${count} active ${count === 1 ? "session" : "sessions"}`,
    titleText: options.showSessionCountInMenuBar && count > 0 ? String(count) : "",
    keepSessionsOnQuit: options.keepSessionsOnQuit,
    overflowCount: Math.max(0, count - MAX_TRAY_SESSIONS),
    sessions,
  };
}

export function buildTrayOptions(
  snapshot: TraySnapshot,
  icon: TrayOptions["icon"],
  actions: TrayActions,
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
    menu: [
      { label: "Focus Termlevel", onSelect: actions.focusWindow },
      {
        label: "New Terminal",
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
      { label: "Quit Termlevel", onSelect: actions.quitApp },
      { label: "Quit and Close All Sessions", destructive: true, onSelect: actions.quitAndCloseAllSessions },
    ],
  };
}

function fullSnapshotKey(snapshot: TraySnapshot): string {
  if (!snapshot.visible) return "hidden";
  return JSON.stringify([
    snapshot.tooltip,
    snapshot.titleText,
    snapshot.keepSessionsOnQuit,
    snapshot.overflowCount,
    snapshot.sessions.map((s) => [s.id, s.label, s.checked]),
  ]);
}

function structuralSnapshotKey(snapshot: TraySnapshot): string {
  if (!snapshot.visible) return "hidden";
  return JSON.stringify([
    snapshot.tooltip,
    snapshot.titleText,
    snapshot.keepSessionsOnQuit,
    snapshot.overflowCount,
    snapshot.sessions.map((s) => [s.id, s.checked, s.statusTag]),
  ]);
}

/**
 * Coordinates macOS `Tray.set` updates so high-frequency terminal telemetry or
 * animated title spinners never wipe active tray menu callbacks while a menu
 * dropdown is open or its chosen action is still in flight.
 */
export function createTraySyncController(options: {
  icon: TrayOptions["icon"];
  actions: TrayActions;
  setTray: (tray: TrayOptions | null) => void;
  isMenuBusy: () => boolean;
  titleDebounceMs?: number;
  busyRetryMs?: number;
}) {
  const titleDebounceMs = options.titleDebounceMs ?? TRAY_TITLE_DEBOUNCE_MS;
  const busyRetryMs = options.busyRetryMs ?? TRAY_BUSY_RETRY_MS;

  let appliedFullKey: string | null = null;
  let appliedStructuralKey: string | null = null;
  let pending: TraySnapshot | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  function clearTimer() {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  }

  function scheduleFlush(delayMs: number) {
    clearTimer();
    timer = setTimeout(() => {
      timer = undefined;
      flush();
    }, delayMs);
  }

  function applyNow(snapshot: TraySnapshot, nextFull: string, nextStructural: string) {
    appliedFullKey = nextFull;
    appliedStructuralKey = nextStructural;
    pending = null;
    clearTimer();
    options.setTray(buildTrayOptions(snapshot, options.icon, options.actions));
  }

  function flush() {
    if (disposed || !pending) return;
    const next = pending;
    const nextFull = fullSnapshotKey(next);
    if (nextFull === appliedFullKey) {
      pending = null;
      return;
    }
    if (options.isMenuBusy()) {
      scheduleFlush(busyRetryMs);
      return;
    }
    applyNow(next, nextFull, structuralSnapshotKey(next));
  }

  function sync(snapshot: TraySnapshot) {
    if (disposed) return;
    const nextFull = fullSnapshotKey(snapshot);
    if (nextFull === appliedFullKey) {
      pending = null;
      clearTimer();
      return;
    }
    const nextStructural = structuralSnapshotKey(snapshot);
    const labelOnlyChange = appliedFullKey !== null && nextStructural === appliedStructuralKey;
    if (options.isMenuBusy()) {
      pending = snapshot;
      scheduleFlush(busyRetryMs);
      return;
    }
    if (labelOnlyChange && titleDebounceMs > 0) {
      pending = snapshot;
      scheduleFlush(titleDebounceMs);
      return;
    }
    applyNow(snapshot, nextFull, nextStructural);
  }

  function dispose(clearTray: boolean) {
    disposed = true;
    pending = null;
    clearTimer();
    if (clearTray) options.setTray(null);
  }

  return { sync, flush, dispose };
}
