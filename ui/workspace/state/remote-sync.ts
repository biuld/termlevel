import { batch, type Signal } from "nsh";
import { groupHostId, resolveTabHostId, sessionHostId } from "../../hosts";
import type { LayoutNode, TilingState } from "../tiling";
import { daemonGroupId, syncGroupToDaemon, tabFromSession } from "./daemon-sync";
import { extractRuntime, type RuntimeRegistry } from "./runtime";
import type { DaemonGroupMeta, SessionListItem, SessionTransport, Tab, TabGroup } from "./types";

type Context = {
  transport?: SessionTransport;
  groups: Signal<TabGroup[]>;
  tabs: Signal<Tab[]>;
  layouts: Signal<Record<string, TilingState>>;
  foreground: Signal<string | null>;
  recent: string[];
  runtime: RuntimeRegistry;
  activeId: () => string | null;
  nextSequence: () => number;
  tab: (id: string) => Tab | undefined;
  group: (id: string) => TabGroup | undefined;
  patchTab: (id: string, patch: Partial<Omit<Tab, "id">>) => void;
  applyDaemonGroups: (hostId: string, daemonGroups: DaemonGroupMeta[]) => void;
  closeCleanExit: (id: string) => void;
  select: (id: string, acknowledge?: boolean) => void;
};

function tabOwningHostId(tab: Tab, groupById: (id: string) => TabGroup | undefined): string {
  return resolveTabHostId(tab.id, tab.groupId ? groupById(tab.groupId) : undefined);
}

function replaceLayoutSession(node: LayoutNode | null, oldId: string, newId: string): LayoutNode | null {
  if (!node) return null;
  if (node.kind === "pane") {
    return node.sessionId === oldId ? { ...node, sessionId: newId } : node;
  }
  const first = replaceLayoutSession(node.first, oldId, newId);
  const second = replaceLayoutSession(node.second, oldId, newId);
  if (first === node.first && second === node.second) return node;
  return { ...node, first: first!, second: second! };
}

export function remoteSyncOperations(context: Context) {
  const {
    transport, groups, tabs, layouts, foreground, recent, runtime,
    activeId, nextSequence, tab, group, patchTab, applyDaemonGroups, closeCleanExit, select,
  } = context;

  /**
   * Reconciles already-open local or remote groups and tabs targeting `hostId`
   * against the daemon's live state after connect/reconnect without auto-adopting
   * unrelated groups or silently spawning replacement shells for ended sessions.
   */
  function reconcileHostSessions(
    hostId: string,
    liveGroups: DaemonGroupMeta[],
    liveSessions: SessionListItem[],
  ) {
    if (!hostId) return;
    const liveById = new Map(liveSessions.map((item) => [item.id, item]));
    const liveGroupIds = new Set(liveGroups.map((g) => g.id));
    applyDaemonGroups(hostId, liveGroups);
    for (const g of groups()) {
      if (
        groupHostId(g) === hostId
        && !liveGroupIds.has(daemonGroupId(g))
        && tabs().some((t) => t.groupId === g.id && liveById.has(t.id))
      ) {
        syncGroupToDaemon(transport, g);
      }
    }
    const cleanExits: string[] = [];

    batch(() => {
      for (const item of tabs()) {
        if (tabOwningHostId(item, group) !== hostId) continue;
        const live = liveById.get(item.id);
        if (!live) {
          patchTab(item.id, {
            state: "missing",
            exitCode: null,
            error: null,
            inputWarning: null,
            progress: undefined,
            activity: undefined,
            status: undefined,
            shellPhase: undefined,
            atPrompt: undefined,
          });
          continue;
        }
        if (live.state === "exited" && live.exitCode === 0 && !live.error) {
          cleanExits.push(item.id);
          continue;
        }
        patchTab(item.id, {
          state: live.state,
          exitCode: live.exitCode,
          error: live.error,
          inputWarning: undefined,
          progress: live.progress ?? undefined,
          activity: live.activity ?? undefined,
          status: live.status,
          statusRevision: live.statusRevision,
          shellPhase: live.shellPhase,
          lastCommand: live.lastCommand ?? undefined,
          lastExitCode: live.lastExitCode ?? undefined,
          liveCwd: live.currentCwd ?? undefined,
          iconName: live.iconName,
          context: live.context ?? undefined,
          comment: live.comment,
          userVars: live.userVars,
          mouseShape: live.mouseShape,
          atPrompt: live.atPrompt,
          ...(!item.customTitle && (live.title || live.iconName) ? { title: live.title || live.iconName } : {}),
        });
      }
    });

    for (const id of cleanExits) closeCleanExit(id);
  }

  /** Marks open tabs for a disconnected local or remote host offline without failing sessions. */
  function markHostDisconnected(hostId: string) {
    if (!hostId) return;
    batch(() => {
      for (const item of tabs()) {
        if (tabOwningHostId(item, group) !== hostId) continue;
        const currentState = runtime.peek(item.id).state;
        if (currentState === "missing" || currentState === "exited" || currentState === "error") continue;
        patchTab(item.id, {
          state: "disconnected",
          progress: undefined,
          activity: undefined,
          status: undefined,
        });
      }
    });
  }

  /**
   * Explicitly replaces an ended/missing tab with a freshly opened shell in the
   * same group, sidebar position, and tiling pane slot.
   */
  function replaceTabWithNewSession(id: string): string | null {
    const existing = tab(id);
    if (!existing) return null;
    const seq = nextSequence();
    const targetGroup = existing.groupId ? group(existing.groupId) : undefined;
    const hostId = targetGroup?.hostId
      ?? (sessionHostId(id) !== "local" ? sessionHostId(id) : undefined);
    const cwd = existing.liveCwd ?? existing.cwd ?? targetGroup?.cwd ?? "~";
    const opened = transport?.open(cwd, hostId, targetGroup ? daemonGroupId(targetGroup) : undefined);
    const fullTab = tabFromSession(opened, {
      id: `tab-${seq}`,
      title: existing.customTitle ? existing.title : `Terminal ${seq}`,
      groupId: existing.groupId,
      cwd,
    });
    const merged: Tab = {
      ...fullTab,
      pinned: existing.pinned,
      customTitle: existing.customTitle,
      ...(existing.customTitle ? { title: existing.title } : {}),
    };
    const { structural, runtime: rt } = extractRuntime(merged);
    const wasActive = activeId() === id;

    batch(() => {
      runtime.remove(id);
      runtime.seed(structural.id, rt);
      tabs.update((all) => all.map((item) => item.id === id ? structural : item));
      layouts.update((all) => {
        let changed = false;
        const next: Record<string, TilingState> = {};
        for (const [key, state] of Object.entries(all)) {
          const root = replaceLayoutSession(state.root, id, structural.id);
          if (root !== state.root) changed = true;
          next[key] = root === state.root ? state : { ...state, root };
        }
        return changed ? next : all;
      });
      if (foreground() === id) foreground.set(structural.id);
      const recentIdx = recent.indexOf(id);
      if (recentIdx >= 0) recent[recentIdx] = structural.id;
      if (wasActive) select(structural.id, false);
    });
    return structural.id;
  }

  /**
   * Retries starting a failed or exited session in place under the exact same
   * session ID without creating a replacement tab or changing tiling slots.
   */
  async function retryTab(id: string, overrides?: { cwd?: string; shell?: string }): Promise<boolean> {
    const existing = tab(id);
    if (!existing || !transport?.retry) return false;
    const targetGroup = existing.groupId ? group(existing.groupId) : undefined;
    const cwd = (overrides?.cwd?.trim() || existing.liveCwd || existing.cwd || targetGroup?.cwd || "~");
    const retried = await transport.retry({
      sessionId: id,
      cwd,
      shell: overrides?.shell,
      groupId: targetGroup ? daemonGroupId(targetGroup) : undefined,
    });
    if (!tab(id)) return false;
    const ok = retried.state !== "error" && !retried.error;
    patchTab(id, {
      cwd: retried.cwd || cwd,
      liveCwd: retried.currentCwd ?? undefined,
      state: retried.state,
      exitCode: retried.exitCode ?? null,
      error: retried.error ?? null,
      inputWarning: null,
      progress: retried.progress ?? undefined,
      activity: retried.activity ?? undefined,
      status: retried.status,
      statusRevision: retried.statusRevision,
      shellPhase: retried.shellPhase,
      lastCommand: retried.lastCommand ?? undefined,
      lastExitCode: retried.lastExitCode ?? undefined,
      iconName: retried.iconName,
      context: retried.context ?? undefined,
      comment: retried.comment,
      userVars: retried.userVars,
      mouseShape: retried.mouseShape,
      atPrompt: retried.atPrompt,
      ...(!existing.customTitle && (retried.title || retried.iconName) ? { title: retried.title || retried.iconName } : {}),
    });
    return ok;
  }

  return { reconcileHostSessions, markHostDisconnected, replaceTabWithNewSession, retryTab };
}
