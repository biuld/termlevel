import { expect, open, test } from "nsh/test";
import type { DaemonSyncBatch, Notice, SessionInfo } from "termlevel/native";
import { applyDaemonSyncBatch, createDaemonSyncState, createWorkspaceNoticeFilter } from "../../ui/app/daemon-sync";
import { createWorkspace, type DaemonGroupMeta } from "../../ui/workspace/state";

function makeSessionInfo(overrides: Partial<SessionInfo> & { id: string }): SessionInfo {
  return {
    cwd: "~/api",
    currentCwd: "~/api",
    title: "zsh",
    iconName: "",
    state: "running",
    exitCode: null,
    error: null,
    inputWarning: null,
    pid: 1234,
    progress: null,
    activity: null,
    context: null,
    comment: "",
    userVars: [],
    mouseShape: "text",
    atPrompt: true,
    shellPhase: "prompt",
    lastCommand: null,
    lastExitCode: null,
    statusRevision: 1,
    status: {
      state: "idle",
      label: "Idle",
      detail: null,
      app: null,
      agentApp: null,
      pendingCount: 0,
      progress: null,
    },
    groupId: null,
    ...overrides,
  };
}

function emptyBatch(overrides: Partial<DaemonSyncBatch> = {}): DaemonSyncBatch {
  return {
    hostsChanged: [],
    groupsChanged: [],
    sessionsRemoved: [],
    sessionsUpserted: [],
    notificationsChanged: false,
    authPromptChanged: false,
    ...overrides,
  };
}

test("DaemonSyncCoordinator projects session open/move/remove, group update/delete/ungroup, and host/notification updates without write-back loops", () => {
  const calls: string[] = [];
  const store = createWorkspace({
    cwd: "~",
    list: () => [
      { id: "mac-studio::rs-1", cwd: "~/api", title: "api", state: "running", groupId: "rg-api" },
      { id: "mac-studio::rs-2", cwd: "~/web", title: "web", state: "running", groupId: "rg-web" },
    ],
    open: (cwd, hostId, groupId) => {
      calls.push(`open:${hostId ?? "local"}:${cwd}:${groupId ?? ""}`);
      return { id: `${hostId ?? "local"}::opened`, cwd, title: "zsh", state: "running", groupId: groupId ?? null };
    },
    close: (id) => { calls.push(`close:${id}`); },
    detach: (id) => { calls.push(`detach:${id}`); },
    listGroups: () => [],
    upsertGroup: (hostId, g) => { calls.push(`upsertGroup:${hostId ?? "local"}:${g.id}`); },
    removeGroup: (hostId, gid) => { calls.push(`removeGroup:${hostId ?? "local"}:${gid}`); },
    setSessionGroup: (sid, gid) => { calls.push(`setGroup:${sid}:${gid ?? ""}`); },
  }, {
    snapshot: {
      version: 1,
      groups: [
        { id: "group-1", title: "API", cwd: "~/api", color: "blue", collapsed: false, hostId: "mac-studio", remoteGroupId: "rg-api" },
        { id: "group-2", title: "Web", cwd: "~/web", color: "green", collapsed: false, hostId: "mac-studio", remoteGroupId: "rg-web" },
      ],
      tabs: [
        { id: "mac-studio::rs-1", title: "api", cwd: "~/api", groupId: "group-1", pinned: false, customTitle: false },
        { id: "mac-studio::rs-2", title: "web", cwd: "~/web", groupId: "group-2", pinned: false, customTitle: false },
      ],
      activeTabId: "mac-studio::rs-1",
      workspaceKey: "group-1",
      dashboards: [],
      layouts: {},
      expanded: true,
      sidebarWidth: 220,
      gitRepositories: {},
      files: {},
    },
  });
  calls.length = 0;

  let remoteGroups: DaemonGroupMeta[] = [
    { id: "rg-api", title: "API", cwd: "~/api", color: "blue" },
    { id: "rg-web", title: "Web", cwd: "~/web", color: "green" },
  ];
  let hostRefreshes = 0;
  let noticeRefreshes = 0;
  let authRefreshes = 0;
  let hostConnected = true;

  const state = createDaemonSyncState();
  const deps = {
    store,
    hostMonitor: {
      refreshStatuses: () => { hostRefreshes += 1; },
      rowById: (id: string) => id === "mac-studio"
        ? { id, label: "Mac Studio", kind: "ssh" as const, icon: "terminal" as const, target: "ssh mac-studio", state: hostConnected ? "connected" as const : "disconnected" as const, sessionCount: 2, daemonVersion: "0.1.0", daemonPid: 42, error: null, connectStage: null }
        : undefined,
    },
    notifications: {
      refresh: () => { noticeRefreshes += 1; },
    },
    onAuthPromptChanged: () => { authRefreshes += 1; },
    readGroups: (hostId: string) => hostId === "mac-studio" ? { revision: 1, groups: remoteGroups } : null,
  };

  // Seed initial daemon group snapshot (simulates initial WatchGroups delivery).
  applyDaemonSyncBatch(emptyBatch({ groupsChanged: ["mac-studio"] }), deps, state);
  expect(state.seenDaemonGroups.get("mac-studio")?.has("rg-api")).toBe(true);
  expect(calls).toEqual([]);

  // 1. Option A: new session opened in an already-mounted group appears silently without stealing focus;
  //    new session in an unmounted group or ungrouped does NOT clutter the sidebar.
  applyDaemonSyncBatch(emptyBatch({
    sessionsUpserted: [
      makeSessionInfo({ id: "mac-studio::rs-3", title: "tests", groupId: "rg-api" }),
      makeSessionInfo({ id: "mac-studio::rs-other", title: "other", groupId: "rg-unmounted" }),
      makeSessionInfo({ id: "mac-studio::rs-loose", title: "loose", groupId: null }),
    ],
  }), deps, state);
  expect(store.tabs().map((t) => t.id)).toEqual(["mac-studio::rs-1", "mac-studio::rs-2", "mac-studio::rs-3"]);
  expect(store.tabStructural("mac-studio::rs-3")?.groupId).toBe("group-1");
  expect(store.activeId()).toBe("mac-studio::rs-1");
  expect(calls).toEqual([]);

  // 2. Session moved to another mounted group on remote -> moves locally without echoing setSessionGroup.
  applyDaemonSyncBatch(emptyBatch({
    sessionsUpserted: [makeSessionInfo({ id: "mac-studio::rs-3", title: "tests", groupId: "rg-web" })],
  }), deps, state);
  expect(store.tabStructural("mac-studio::rs-3")?.groupId).toBe("group-2");
  expect(calls).toEqual([]);

  // 3. Remote Delete Group: member session closed + group removed -> tab closes and group disappears without empty shell.
  remoteGroups = [{ id: "rg-web", title: "Web Renamed", cwd: "~/web", color: "orange" }];
  applyDaemonSyncBatch(emptyBatch({
    sessionsRemoved: ["mac-studio::rs-1"],
    groupsChanged: ["mac-studio"],
  }), deps, state);
  expect(store.tabStructural("mac-studio::rs-1")).toBeUndefined();
  expect(store.group("group-1")).toBeUndefined();
  expect(store.group("group-2")?.title).toBe("Web Renamed");
  expect(store.group("group-2")?.color).toBe("orange");
  expect(calls).toEqual([]);

  // 4. Remote Ungroup: group removed while members remain alive -> members move to Ungrouped and group disappears.
  remoteGroups = [];
  applyDaemonSyncBatch(emptyBatch({
    groupsChanged: ["mac-studio"],
  }), deps, state);
  expect(store.group("group-2")).toBeUndefined();
  expect(store.tabStructural("mac-studio::rs-2")?.groupId).toBeNull();
  expect(store.tabStructural("mac-studio::rs-3")?.groupId).toBeNull();
  expect(calls).toEqual([]);

  // 5. Pending local group creation is NOT deleted by a stale WatchGroups snapshot that doesn't know it yet.
  const localNewGroupId = store.addGroup("~/new-remote", "mac-studio");
  calls.length = 0;
  applyDaemonSyncBatch(emptyBatch({
    groupsChanged: ["mac-studio"],
  }), deps, state);
  expect(store.group(localNewGroupId)).toBeDefined();

  // 6. Host disconnect clears seenDaemonGroups (so offline daemon reboot never deletes saved groups)
  //    and notificationsChanged triggers immediate refresh.
  hostConnected = false;
  applyDaemonSyncBatch(emptyBatch({
    hostsChanged: ["mac-studio"],
    notificationsChanged: true,
    authPromptChanged: true,
  }), deps, state);
  expect(hostRefreshes).toBe(1);
  expect(noticeRefreshes).toBe(1);
  expect(authRefreshes).toBe(1);
  expect(state.seenDaemonGroups.has("mac-studio")).toBe(false);
});

test("createWorkspaceNoticeFilter shows mounted remote session notices, keeps them after close, and hides unmounted/detached remote sessions", () => {
  const store = createWorkspace({
    cwd: "~",
    list: () => [
      { id: "mac-studio::rs-1", cwd: "~/api", title: "api", state: "running", groupId: "rg-api" },
    ],
    open: (cwd) => ({ id: "unexpected", cwd, title: "zsh", state: "running" }),
    close: () => {},
    detach: () => {},
  }, {
    snapshot: {
      version: 1,
      groups: [
        { id: "group-1", title: "API", cwd: "~/api", color: "blue", collapsed: false, hostId: "mac-studio", remoteGroupId: "rg-api" },
      ],
      tabs: [
        { id: "mac-studio::rs-1", title: "api", cwd: "~/api", groupId: "group-1", pinned: false, customTitle: false },
      ],
      activeTabId: "mac-studio::rs-1",
      workspaceKey: "group-1",
      dashboards: [],
      layouts: {},
      expanded: true,
      sidebarWidth: 220,
      gitRepositories: {},
      files: {},
    },
  });

  const accept = createWorkspaceNoticeFilter(store);
  const makeNotice = (id: string, sessionId: string | null): Notice => ({
    id,
    source: "terminal",
    level: "info",
    sessionId,
    title: "Build done",
    body: "ok",
    createdAt: 1000,
    unread: true,
    count: 1,
    program: null,
    git: null,
    sourceTitle: "api",
  });

  // Local notice always accepted.
  expect(accept(makeNotice("n-local", "session-1"))).toBe(true);
  // Mounted remote session notice accepted.
  const mountedNotice = makeNotice("mac-studio::n-1", "mac-studio::rs-1");
  expect(accept(mountedNotice)).toBe(true);
  // Unmounted remote session notice filtered out.
  expect(accept(makeNotice("mac-studio::n-other", "mac-studio::rs-unmounted"))).toBe(false);

  // After mounted remote session closes, already-received notice stays visible in history,
  // while brand-new notices from that closed/detached session are not newly accepted.
  store.closeRemoved("mac-studio::rs-1");
  expect(accept(mountedNotice)).toBe(true);
  expect(accept(makeNotice("mac-studio::n-after-detach", "mac-studio::rs-1"))).toBe(false);
});

test("NotificationPanel renders remote host label and hides unmounted remote session notices", async () => {
  const notices: Notice[] = [
    {
      id: "mac-studio::n-open",
      source: "terminal",
      level: "info",
      sessionId: "mac-studio::rs-1",
      title: "Terminal notification",
      body: "Remote deploy finished",
      createdAt: 2000,
      unread: true,
      count: 1,
      program: null,
      git: null,
      sourceTitle: "deploy",
    },
    {
      id: "mac-studio::n-unmounted",
      source: "terminal",
      level: "info",
      sessionId: "mac-studio::rs-hidden",
      title: "Terminal notification",
      body: "Hidden background task",
      createdAt: 1500,
      unread: true,
      count: 1,
      program: null,
      git: null,
      sourceTitle: "other",
    },
  ];

  const app = await open("./fixtures/DaemonGroupsFixture.tsx", {
    platform: "macos" as const,
    width: 1400,
    height: 900,
    colorScheme: "dark" as const,
    storage: {
      workspace: JSON.stringify({
        version: 1,
        groups: [
          { id: "group-1", title: "Projects", cwd: "~/Projects", color: "orange", collapsed: false, hostId: "mac-studio", remoteGroupId: "rg-projects" },
        ],
        tabs: [
          { id: "mac-studio::rs-1", title: "deploy", cwd: "~/Projects", groupId: "group-1", pinned: false, customTitle: false },
        ],
        activeTabId: "mac-studio::rs-1",
        workspaceKey: "group-1",
      }),
      settings: JSON.stringify({
        version: 1,
        hosts: [
          { id: "mac-studio", label: "Mac Studio", kind: "ssh", target: "alice@192.168.1.20", port: null, remoteBin: null, socket: null },
        ],
      }),
    },
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Hosts.list": () => [
          { id: "local", label: "This Mac", kind: "local", target: "local", state: "connected", daemonVersion: "0.1.0", daemonPid: 101, sessionCount: 0, capabilities: ["sessions"], error: null },
          { id: "mac-studio", label: "Mac Studio", kind: "ssh", target: "alice@192.168.1.20", state: "connected", daemonVersion: "0.1.0", daemonPid: 4242, sessionCount: 2, capabilities: ["sessions", "workspace"], error: null },
        ],
        "Hosts.status": () => ({
          id: "mac-studio", label: "Mac Studio", kind: "ssh", target: "alice@192.168.1.20",
          state: "connected", daemonVersion: "0.1.0", daemonPid: 4242, sessionCount: 2,
          capabilities: ["sessions", "workspace"], error: null,
        }),
        "Hosts.upsert": () => {},
        "Hosts.remove": () => {},
        "Sessions.list": [
          { id: "mac-studio::rs-1", cwd: "~/Projects", title: "deploy", state: "running", groupId: "rg-projects" },
        ],
        "Sessions.listGroups": [{ id: "rg-projects", title: "Projects", cwd: "~/Projects", color: "orange" }],
        "Sessions.listHostWorkspace": async (hostId: string) => ({
          hostId,
          connected: true,
          groups: hostId === "mac-studio" ? [{ id: "rg-projects", title: "Projects", cwd: "~/Projects", color: "orange" }] : [],
          sessions: hostId === "mac-studio" ? [{ id: "mac-studio::rs-1", cwd: "~/Projects", title: "deploy", state: "running", groupId: "rg-projects" }] : [],
        }),
        "Sessions.acknowledge": () => {},
        "Sessions.setClipboardRead": () => {},
        "Sessions.setScrollback": () => {},
        "Sessions.shutdown": () => {},
        "Sessions.settled": () => true,
        "Sessions.upsertGroup": () => {},
        "Sessions.removeGroup": () => {},
        "Sessions.setGroup": () => {},
        "Sessions.close": () => {},
        "Sessions.detach": () => {},
        "Notifications.revision": 1,
        "Notifications.list": notices,
        "Notifications.readAll": () => {},
        "Notifications.clear": () => {},
        "Notifications.dismiss": () => {},
      },
    },
  });

  try {
    await app.waitFor("id:tab-mac-studio::rs-1");
    await app.press("id:notifications");
    await app.waitFor("id:notification-panel");
    expect(app.shows("text:Remote deploy finished")).toBe(true);
    expect(app.shows("text:Mac Studio · Terminal · Notification")).toBe(true);
    expect(app.shows("text:Hidden background task")).toBe(false);
  } finally {
    app.dispose();
  }
});
