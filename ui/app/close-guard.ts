import { signal, untracked, type Signal } from "nsh";
import { Sessions, type SessionRunningWorkInfo } from "termlevel/native";
import { isRemoteSession, resolveTabHostId } from "../hosts";
import type { Workspace } from "../workspace/state";

export interface RunningWorkEntry {
  sessionId: string;
  title: string;
  hasForeground: boolean;
  hasBackground: boolean;
  foregroundCommands: string[];
  backgroundCommands: string[];
  statusLabel?: string;
}

export type PendingClosePrompt =
  | {
      kind: "tab";
      tabId: string;
      title: string;
      remote: boolean;
      work: RunningWorkEntry[];
    }
  | {
      kind: "shutdown";
      work: RunningWorkEntry[];
      hasRemoteTabs: boolean;
      onConfirmQuit: () => void;
      onKeepRunningQuit?: () => void;
    };

function uniqueNonEmpty(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

async function queryDaemonRunningWork(sessionIds: string[]): Promise<SessionRunningWorkInfo[]> {
  const fn = (Sessions as unknown as {
    checkRunningWork?: (ids: string[]) => Promise<SessionRunningWorkInfo[]> | SessionRunningWorkInfo[];
  }).checkRunningWork;
  if (typeof fn !== "function") return [];
  try {
    const result = await fn(sessionIds);
    return Array.isArray(result) ? result : [];
  } catch {
    return [];
  }
}

/**
 * Inspects active foreground or background processes across `sessionIds` by
 * combining `termleveld`'s POSIX PTY session check with client-observed OSC
 * running/working status. Returns an empty array in preview mode or when every
 * targeted session is idle, exited, errored, or disconnected.
 */
export async function inspectRunningWork(
  store: Workspace,
  sessionIds: string[],
  preview: boolean,
): Promise<RunningWorkEntry[]> {
  if (preview || sessionIds.length === 0) return [];
  const candidates = sessionIds.filter((id) => {
    const rt = untracked(() => store.tabRuntime(id));
    return rt.state == null || rt.state === "running";
  });
  if (candidates.length === 0) return [];

  const byId = new Map<string, SessionRunningWorkInfo>();
  for (const item of await queryDaemonRunningWork(candidates)) {
    byId.set(item.sessionId, item);
  }

  const results: RunningWorkEntry[] = [];
  for (const id of candidates) {
    const tab = untracked(() => store.tabStructural(id));
    if (!tab) continue;
    const rt = untracked(() => store.tabRuntime(id));
    const daemon = byId.get(id);
    const oscActive =
      rt.status?.state === "working"
      || rt.status?.state === "blocked"
      || rt.shellPhase === "running";
    const hasForeground = Boolean(daemon?.hasForeground) || oscActive;
    const hasBackground = Boolean(daemon?.hasBackground);
    if (!hasForeground && !hasBackground) continue;

    const fg = uniqueNonEmpty(daemon?.foregroundCommands ?? []);
    const bg = uniqueNonEmpty(daemon?.backgroundCommands ?? []);
    const statusLabel = daemon?.statusLabel
      ?? (oscActive
        ? rt.status?.detail || rt.status?.label || rt.lastCommand
        : undefined);
    results.push({
      sessionId: id,
      title: tab.title || id,
      hasForeground,
      hasBackground,
      foregroundCommands: fg,
      backgroundCommands: bg,
      statusLabel: statusLabel || undefined,
    });
  }
  return results;
}

function commandSummary(work: RunningWorkEntry[]): string {
  const names = uniqueNonEmpty(
    work.flatMap((item) => [...item.foregroundCommands, ...item.backgroundCommands]),
  );
  if (names.length === 0) return "";
  const shown = names.slice(0, 3).join(", ");
  return names.length > 3 ? `${shown}, +${names.length - 3} more` : shown;
}

export function formatSingleTabWorkDescription(entry: RunningWorkEntry, remote: boolean): string {
  const fg = entry.foregroundCommands.slice(0, 2).join(", ");
  const bg = entry.backgroundCommands.slice(0, 2).join(", ");
  let detail: string;
  if (entry.hasForeground && entry.hasBackground) {
    const parts = [
      fg ? `foreground (${fg})` : "foreground work",
      bg ? `background (${bg})` : "background work",
    ];
    detail = `${parts.join(" and ")} are still running in this terminal.`;
  } else if (entry.hasForeground) {
    detail = fg
      ? `"${fg}" is still running in this terminal.`
      : entry.statusLabel
        ? `"${entry.statusLabel}" is still running in this terminal.`
        : "A foreground process is still running in this terminal.";
  } else {
    detail = bg
      ? `Background work (${bg}) is still running in this terminal.`
      : "Background work is still running in this terminal.";
  }
  return remote
    ? `${detail} Detach keeps the process running on the remote host; Close terminates it.`
    : `${detail} Closing the terminal will terminate it.`;
}

export function formatMultiSessionWorkSummary(work: RunningWorkEntry[]): string {
  if (work.length === 0) return "";
  const cmds = commandSummary(work);
  const suffix = cmds ? ` (${cmds})` : "";
  if (work.length === 1) {
    return `1 terminal ("${work[0].title}") has running work${suffix}.`;
  }
  return `${work.length} terminals have running work${suffix}.`;
}

export interface CloseGuard {
  pending: Signal<PendingClosePrompt | null>;
  groupRunningSummary: Signal<string>;
  requestCloseTab: (id: string) => void;
  refreshGroupRunningSummary: (groupId: string | null) => void;
  requestShutdown: (onConfirmQuit: () => void, onKeepRunningQuit?: () => void) => void;
  confirm: () => void;
  detach: () => void;
  keepRunning: () => void;
  cancel: () => void;
}

export function createCloseGuard(options: {
  store: Workspace;
  preview: boolean;
  onFocusWindow?: () => void;
}): CloseGuard {
  const { store, preview } = options;
  const pending = signal<PendingClosePrompt | null>(null);
  const groupRunningSummary = signal("");
  const checkingTabs = new Set<string>();
  let checkingShutdown = false;
  let groupCheckSeq = 0;

  function requestCloseTab(id: string) {
    const tab = untracked(() => store.tabStructural(id));
    if (!tab || checkingTabs.has(id)) return;
    checkingTabs.add(id);
    void inspectRunningWork(store, [id], preview).then((work) => {
      checkingTabs.delete(id);
      const latest = untracked(() => store.tabStructural(id));
      if (!latest) return;
      if (work.length === 0) {
        store.closeTab(id);
        return;
      }
      const group = latest.groupId ? untracked(() => store.group(latest.groupId!)) : undefined;
      pending.set({
        kind: "tab",
        tabId: id,
        title: latest.title || "Terminal",
        remote: isRemoteSession(id, group),
        work,
      });
    }, () => {
      checkingTabs.delete(id);
      store.closeTab(id);
    });
  }

  function refreshGroupRunningSummary(groupId: string | null) {
    const seq = ++groupCheckSeq;
    groupRunningSummary.set("");
    if (!groupId) return;
    const ids = untracked(() => store.tabs())
      .filter((t) => t.groupId === groupId)
      .map((t) => t.id);
    void inspectRunningWork(store, ids, preview).then((work) => {
      if (seq !== groupCheckSeq) return;
      groupRunningSummary.set(formatMultiSessionWorkSummary(work));
    }, () => {
      if (seq === groupCheckSeq) groupRunningSummary.set("");
    });
  }

  function requestShutdown(onConfirmQuit: () => void, onKeepRunningQuit?: () => void) {
    if (checkingShutdown) return;
    checkingShutdown = true;
    const allTabs = untracked(() => store.tabs());
    const localIds: string[] = [];
    let hasRemoteTabs = false;
    for (const tab of allTabs) {
      const group = tab.groupId ? untracked(() => store.group(tab.groupId!)) : undefined;
      if (resolveTabHostId(tab.id, group) === "local") localIds.push(tab.id);
      else hasRemoteTabs = true;
    }
    void inspectRunningWork(store, localIds, preview).then((work) => {
      checkingShutdown = false;
      if (work.length === 0) {
        onConfirmQuit();
        return;
      }
      options.onFocusWindow?.();
      pending.set({
        kind: "shutdown",
        work,
        hasRemoteTabs,
        onConfirmQuit,
        onKeepRunningQuit,
      });
    }, () => {
      checkingShutdown = false;
      onConfirmQuit();
    });
  }

  function confirm() {
    const current = untracked(pending);
    if (!current) return;
    pending.set(null);
    if (current.kind === "tab") store.closeTab(current.tabId);
    else current.onConfirmQuit();
  }

  function detach() {
    const current = untracked(pending);
    if (!current || current.kind !== "tab") return;
    pending.set(null);
    store.detachTab(current.tabId);
  }

  function keepRunning() {
    const current = untracked(pending);
    if (!current || current.kind !== "shutdown" || !current.onKeepRunningQuit) return;
    pending.set(null);
    current.onKeepRunningQuit();
  }

  function cancel() {
    pending.set(null);
  }

  return { pending, groupRunningSummary, requestCloseTab, refreshGroupRunningSummary, requestShutdown, confirm, detach, keepRunning, cancel };
}
