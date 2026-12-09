import { signal } from "nsh";
import { homeWorkspaceKey, hostHomeDir, isHomeWorkspaceKey, resolveTabHostId } from "../../hosts";
import { pathBasename } from "../../shared/format";
import { nodeIds, panes, type LayoutNode, type TilingState } from "../tiling";
import { daemonGroupId, normalizeGroupColor, sessionHostId } from "./daemon-sync";
import type { SessionTransport, Tab, TabGroup, WorkspaceOptions } from "./types";

/** The home folder reads better as "Home" than as the user's short name. */
export function groupName(cwd: string, hostId?: string) {
  const home = hostHomeDir(hostId);
  return cwd === "~" || (home !== undefined && cwd === home) ? "Home" : pathBasename(cwd, "Untitled group");
}

const DEMO_ACTIVE = "prototype";
const DEMO_TABS: Tab[] = [
  { id: "home", title: "Terminal", groupId: null, pinned: true, cwd: "~" },
  { id: "prototype", title: "UI prototype", groupId: "termlevel", pinned: false, cwd: "~/Projects/termlevel" },
  { id: "preview", title: "Build & preview", groupId: "termlevel", pinned: false, cwd: "~/Projects/termlevel" },
  { id: "colors", title: "Color test", groupId: "playground", pinned: false, cwd: "~/Playground" },
];
const DEMO_GROUPS: TabGroup[] = [
  { id: "termlevel", title: "termlevel", cwd: "~/Projects/termlevel", color: "purple", collapsed: false },
  { id: "playground", title: "Playground", cwd: "~/Playground", color: "blue", collapsed: false },
];

/** Trailing number of a generated id, so restored ids never collide with new ones. */
function idSuffix(id: string) {
  const match = /^(?:group|tab|pane|split)-(\d+)$/.exec(id);
  return match ? Number(match[1]) : 0;
}

/** Reopens a saved tab in its directory; one that disappeared falls back to home. */
function openRestored(transport: SessionTransport, cwd: string, hostId?: string, groupId?: string): ReturnType<SessionTransport["open"]> {
  const requested = cwd || "~";
  const opened = transport.open(requested, hostId, groupId);
  if (opened.state !== "error" || requested === "~") return opened;
  // The failed entry owns no process; close it so the fallback is the only tab.
  transport.close(opened.id);
  return transport.open("~", hostId, groupId);
}

export function initialWorkspace(transport?: SessionTransport, options: WorkspaceOptions = {}) {
  const snapshot = options.snapshot ?? null;
  // The preview workspace is a deterministic demo; the real app starts empty.
  const demo = !transport && !snapshot;
  const rawLive = transport?.list();
  const live = Array.isArray(rawLive) ? rawLive : [];
  const groups = signal<TabGroup[]>(demo ? DEMO_GROUPS.map((item) => ({ ...item })) : (snapshot?.groups ?? []).map((item) => ({ ...item })));
  const groupById = new Map(groups().map((item) => [item.id, item]));
  const groupIds = new Set(groupById.keys());

  // Saved tabs are reopened under new session ids; the old id only keys the layout.
  const remap = new Map<string, string>();
  const initialTabs: Tab[] = [];
  if (snapshot) {
    for (const saved of snapshot.tabs) {
      const existing = live.find((session) => session.id === saved.id);
      const groupId = saved.groupId && groupIds.has(saved.groupId) ? saved.groupId : null;
      const targetGroup = groupId ? groupById.get(groupId) : undefined;
      const rawHostId = targetGroup?.hostId
        ?? (sessionHostId(saved.id) !== "local" ? sessionHostId(saved.id) : undefined);
      const isRemote = !!rawHostId && rawHostId !== "local";
      const dGroupId = targetGroup ? daemonGroupId(targetGroup) : undefined;
      if (!existing && isRemote && transport?.isHostConnected) {
        const connected = transport.isHostConnected(rawHostId);
        remap.set(saved.id, saved.id);
        initialTabs.push({
          id: saved.id,
          title: saved.title,
          cwd: saved.cwd,
          groupId,
          pinned: saved.pinned,
          customTitle: saved.customTitle,
          state: connected ? "missing" : "disconnected",
        });
        continue;
      }
      const session = existing ?? (transport ? openRestored(transport, saved.cwd, rawHostId, dGroupId) : undefined);
      const id = session?.id ?? saved.id;
      remap.set(saved.id, id);
      initialTabs.push({
        id,
        title: saved.customTitle ? saved.title : session?.title || saved.title,
        cwd: session?.cwd ?? saved.cwd,
        groupId,
        pinned: saved.pinned,
        customTitle: saved.customTitle,
        state: session?.state,
        exitCode: session?.exitCode,
        error: session?.error,
        progress: session?.progress,
        activity: session?.activity,
        status: session?.status, statusRevision: session?.statusRevision, shellPhase: session?.shellPhase,
        lastCommand: session?.lastCommand ?? undefined, lastExitCode: session?.lastExitCode ?? undefined,
        liveCwd: session?.currentCwd ?? undefined,
        iconName: session?.iconName,
        context: session?.context ?? undefined,
        comment: session?.comment,
        userVars: session?.userVars,
        mouseShape: session?.mouseShape,
        atPrompt: session?.atPrompt,
      });
    }
  } else if (demo) {
    initialTabs.push(...DEMO_TABS.map((item) => ({ ...item })));
  }
  // A live local session the document does not know about (UI hot reload or CLI) keeps its tab.
  // Remote sessions are attached on demand rather than auto-adopted on startup.
  const rawGroups = transport?.listGroups?.("local");
  const localDaemonGroups = new Map(
    (Array.isArray(rawGroups) ? rawGroups : []).map((item) => [item.id, item]),
  );
  const known = new Set(initialTabs.map((tab) => tab.id));
  for (const session of live) {
    if (known.has(session.id) || sessionHostId(session.id) !== "local") continue;
    known.add(session.id);
    let adoptedGroupId: string | null = null;
    if (session.groupId) {
      if (groupIds.has(session.groupId)) {
        adoptedGroupId = session.groupId;
      } else {
        const meta = localDaemonGroups.get(session.groupId);
        if (meta) {
          const restored: TabGroup = {
            id: meta.id,
            title: meta.title,
            cwd: meta.cwd,
            color: normalizeGroupColor(meta.color),
            collapsed: false,
          };
          groups.update((all) => [...all, restored]);
          groupById.set(restored.id, restored);
          groupIds.add(restored.id);
          adoptedGroupId = restored.id;
        }
      }
    }
    initialTabs.push({ ...session, liveCwd: session.currentCwd ?? undefined, lastCommand: session.lastCommand ?? undefined, lastExitCode: session.lastExitCode ?? undefined, title: session.title || `Terminal ${initialTabs.length + 1}`, groupId: adoptedGroupId, pinned: false });
  }
  // IDs, not tab objects or their positions, own the terminal surfaces.
  const tabs = signal<Tab[]>(initialTabs);

  let layoutSequence = 1;
  let sequence = 0;
  if (snapshot) {
    for (const id of [...snapshot.groups.map((item) => item.id), ...snapshot.tabs.map((item) => item.id)]) {
      sequence = Math.max(sequence, idSuffix(id));
    }
    for (const state of Object.values(snapshot.layouts)) {
      for (const id of nodeIds(state.root)) layoutSequence = Math.max(layoutSequence, idSuffix(id));
    }
  }
  // Each tab group is one tiling workspace. Each host's ungrouped/pinned tabs
  // have an isolated home workspace (`""` for local, `"home::<hostId>"` for remote).
  // The canvas shows only the active workspace, so a layout never mixes groups or hosts.
  const NO_LAYOUT: TilingState = { root: null, focusedPaneId: null, zoomed: false };
  const layoutKey = (groupId: string | null | undefined, hostId?: string | null) =>
    groupId ? groupId : homeWorkspaceKey(hostId);
  const tabLayoutKey = (tab: Pick<Tab, "id" | "groupId"> | undefined) =>
    tab ? layoutKey(tab.groupId, tab.groupId ? undefined : sessionHostId(tab.id)) : "";
  const savedLayouts: Record<string, TilingState> = {};
  if (snapshot) {
    const tabById = new Map(tabs().map((tab) => [tab.id, tab]));
    const remapNode = (node: LayoutNode | null, key: string): LayoutNode | null => {
      if (!node) return null;
      if (node.kind === "pane") {
        const sessionId = remap.get(node.sessionId);
        return sessionId && tabLayoutKey(tabById.get(sessionId)) === key ? { ...node, sessionId } : null;
      }
      const first = remapNode(node.first, key), second = remapNode(node.second, key);
      if (!first) return second;
      if (!second) return first;
      return { ...node, first, second };
    };
    for (const [key, state] of Object.entries(snapshot.layouts)) {
      const root = remapNode(state.root, key);
      if (!root) continue;
      const open = panes(root);
      savedLayouts[key] = {
        root,
        focusedPaneId: open.find((pane) => pane.id === state.focusedPaneId)?.id ?? open[0]?.id ?? null,
        zoomed: state.zoomed && open.length > 1,
      };
    }
  }
  const layouts = signal<Record<string, TilingState>>(savedLayouts);
  const activeFromSnapshot = snapshot?.activeTabId ? remap.get(snapshot.activeTabId) : undefined;
  const snapshotFallback = snapshot
    ? tabs().find((tab) => tabLayoutKey(tab) === snapshot.workspaceKey)?.id
      ?? tabs().find((tab) => resolveTabHostId(tab.id, tab.groupId ? groupById.get(tab.groupId) : undefined) === "local")?.id
      ?? tabs()[0]?.id
      ?? null
    : null;
  const initialActiveId = snapshot
    ? (snapshot.activeTabId === null
      ? null
      : (activeFromSnapshot && tabs().some((tab) => tab.id === activeFromSnapshot) ? activeFromSnapshot : snapshotFallback))
    : demo
      ? (tabs().some((tab) => tab.id === DEMO_ACTIVE) ? DEMO_ACTIVE : tabs()[0]?.id ?? null)
      : tabs()[0]?.id ?? null;
  const workspaceKey = signal(
    snapshot && (isHomeWorkspaceKey(snapshot.workspaceKey) || groupIds.has(snapshot.workspaceKey))
      ? snapshot.workspaceKey
      : tabLayoutKey(tabs().find((tab) => tab.id === initialActiveId)),
  );
  return { snapshot, groups, tabs, layoutSequence, sequence, NO_LAYOUT, layoutKey, tabLayoutKey, layouts, initialActiveId, workspaceKey };
}
