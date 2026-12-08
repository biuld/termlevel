import { expect, open, test } from "nsh/test";
import type { DaemonSyncBatch } from "termlevel/native";
import { createWorkspace } from "../../ui/workspace/state";

const baseOptions = {
  platform: "macos" as const,
  width: 1400,
  height: 900,
  colorScheme: "dark" as const,
};

function emptyBatch(overrides: Partial<DaemonSyncBatch> = {}): DaemonSyncBatch {
  return {
    hostsChanged: [],
    groupsChanged: [],
    sessionsRemoved: [],
    sessionsUpserted: [],
    notificationsChanged: false,
    ...overrides,
  };
}

test("quitting with session shutdown preserves local tabs, groups, and active local tab in storage", async () => {
  let watchOpenCount = 0;
  let watchClosed = false;
  let shutdownSawWatchClosed = false;
  let localGroups: Array<{ id: string; title: string; cwd: string; color: string }> = [
    { id: "group-local", title: "termlevel", cwd: "~/Projects/termlevel", color: "blue" },
  ];
  let shutdownCount = 0;
  let settledChecks = 0;

  const app = await open("./fixtures/DaemonGroupsFixture.tsx", {
    ...baseOptions,
    storage: {
      workspace: JSON.stringify({
        version: 1,
        groups: [
          { id: "group-remote", title: "Projects", cwd: "~/Projects", color: "orange", collapsed: false, hostId: "mac-studio", remoteGroupId: "rg-projects" },
          { id: "group-local", title: "termlevel", cwd: "~/Projects/termlevel", color: "blue", collapsed: false },
        ],
        tabs: [
          { id: "mac-studio::rs-1", title: "remote-shell", cwd: "~/Projects", groupId: "group-remote", pinned: false, customTitle: false },
          { id: "local-1", title: "local-home", cwd: "~", groupId: null, pinned: false, customTitle: false },
          { id: "local-2", title: "local-dev", cwd: "~/Projects/termlevel", groupId: "group-local", pinned: false, customTitle: false },
        ],
        layouts: {
          "group-remote": { root: { kind: "pane", id: "pane-1", sessionId: "mac-studio::rs-1" }, focusedPaneId: "pane-1", zoomed: false },
          "": { root: { kind: "pane", id: "pane-2", sessionId: "local-1" }, focusedPaneId: "pane-2", zoomed: false },
          "group-local": { root: { kind: "pane", id: "pane-3", sessionId: "local-2" }, focusedPaneId: "pane-3", zoomed: false },
        },
        activeTabId: "local-2",
        workspaceKey: "group-local",
        expanded: true,
      }),
      settings: JSON.stringify({
        version: 1,
        keepSessionsOnQuit: false,
        hosts: [
          { id: "mac-studio", label: "Mac Studio", kind: "remote", target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", relayUrl: null },
        ],
      }),
    },
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Hosts.list": () => [
          { id: "local", label: "This Mac", kind: "local", target: "local", state: "connected", daemonVersion: "0.1.0", daemonPid: 101, sessionCount: 2, capabilities: ["sessions"], error: null },
          { id: "mac-studio", label: "Mac Studio", kind: "remote", target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", state: "disconnected", daemonVersion: null, daemonPid: null, sessionCount: 0, capabilities: [], error: null },
        ],
        "Hosts.status": (id: string) => id === "mac-studio"
          ? { id: "mac-studio", label: "Mac Studio", kind: "remote", target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", state: "disconnected", daemonVersion: null, daemonPid: null, sessionCount: 0, capabilities: [], error: null }
          : { id: "local", label: "This Mac", kind: "local", target: "local", state: "connected", daemonVersion: "0.1.0", daemonPid: 101, sessionCount: 2, capabilities: ["sessions"], error: null },
        "Hosts.upsert": () => {},
        "Hosts.remove": () => {},
        "Hosts.connectSilent": async () => { throw new Error("offline"); },
        "Hosts.watchOpen": () => { watchOpenCount += 1; return 1; },
        "Hosts.watchNext": async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 20));
          return emptyBatch();
        },
        "Hosts.watchClose": () => {
          watchClosed = true;
        },
        "Sessions.list": [
          { id: "local-1", cwd: "~", title: "local-home", state: "running", groupId: null },
          { id: "local-2", cwd: "~/Projects/termlevel", title: "local-dev", state: "running", groupId: "group-local" },
        ],
        "Sessions.listGroups": () => localGroups,
        "Sessions.groupsRevision": (hid: string | null) => hid === "local" ? 1 : 0,
        "Sessions.cachedGroups": (hid: string | null) => hid === "local" ? localGroups : [],
        "Sessions.acknowledge": () => {},
        "Sessions.setClipboardRead": () => {},
        "Sessions.setScrollback": () => {},
        "Sessions.upsertGroup": () => {},
        "Sessions.removeGroup": () => {},
        "Sessions.setGroup": () => {},
        "Sessions.close": () => {},
        "Sessions.detach": () => {},
        "Sessions.shutdown": () => {
          shutdownCount += 1;
          shutdownSawWatchClosed = watchClosed;
          localGroups = [];
        },
        "Sessions.settled": () => {
          settledChecks += 1;
          return settledChecks >= 3;
        },
        "Notifications.revision": 1,
        "Notifications.list": [],
        "Notifications.readAll": () => {},
        "Notifications.clear": () => {},
        "Notifications.dismiss": () => {},
      },
    },
  });

  try {
    await app.waitFor("id:tab-local-2");
    await app.press("id:tab-local-1");
    await app.press("id:tab-local-2");
    await app.quitRequest();
    await app.waitUntil(() => app.quit());

    expect(watchOpenCount).toBe(1);
    expect(watchClosed).toBe(true);
    expect(shutdownSawWatchClosed).toBe(true);
    expect(shutdownCount).toBe(1);
    const saved = JSON.parse(app.storage().workspace);
    expect(saved.activeTabId).toBe("local-2");
    expect(saved.workspaceKey).toBe("group-local");
    expect(saved.groups.map((g: { id: string }) => g.id)).toEqual(["group-remote", "group-local"]);
    expect(saved.tabs.map((t: { id: string }) => t.id)).toEqual(["mac-studio::rs-1", "local-1", "local-2"]);
  } finally {
    app.dispose();
  }
});

test("switching from a remote host tab to a local tab and quitting immediately persists the local tab", async () => {
  let watchClosed2 = false;
  let shutdownCount2 = 0;
  const app = await open("./fixtures/DaemonGroupsFixture.tsx", {
    ...baseOptions,
    storage: {
      workspace: JSON.stringify({
        version: 1,
        groups: [
          { id: "group-remote", title: "Projects", cwd: "~/Projects", color: "orange", collapsed: false, hostId: "mac-studio", remoteGroupId: "rg-projects" },
          { id: "group-local", title: "termlevel", cwd: "~/Projects/termlevel", color: "blue", collapsed: false },
        ],
        tabs: [
          { id: "mac-studio::rs-1", title: "remote-shell", cwd: "~/Projects", groupId: "group-remote", pinned: false, customTitle: false },
          { id: "local-1", title: "local-dev", cwd: "~/Projects/termlevel", groupId: "group-local", pinned: false, customTitle: false },
        ],
        layouts: {
          "group-remote": { root: { kind: "pane", id: "pane-1", sessionId: "mac-studio::rs-1" }, focusedPaneId: "pane-1", zoomed: false },
          "group-local": { root: { kind: "pane", id: "pane-2", sessionId: "local-1" }, focusedPaneId: "pane-2", zoomed: false },
        },
        activeTabId: "mac-studio::rs-1",
        workspaceKey: "group-remote",
        expanded: true,
      }),
      settings: JSON.stringify({
        version: 1,
        keepSessionsOnQuit: true,
        hosts: [
          { id: "mac-studio", label: "Mac Studio", kind: "remote", target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", relayUrl: null },
        ],
      }),
    },
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Hosts.list": () => [
          { id: "local", label: "This Mac", kind: "local", target: "local", state: "connected", daemonVersion: "0.1.0", daemonPid: 101, sessionCount: 1, capabilities: ["sessions"], error: null },
          { id: "mac-studio", label: "Mac Studio", kind: "remote", target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", state: "disconnected", daemonVersion: null, daemonPid: null, sessionCount: 0, capabilities: [], error: null },
        ],
        "Hosts.status": (id: string) => id === "mac-studio"
          ? { id: "mac-studio", label: "Mac Studio", kind: "remote", target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", state: "disconnected", daemonVersion: null, daemonPid: null, sessionCount: 0, capabilities: [], error: null }
          : { id: "local", label: "This Mac", kind: "local", target: "local", state: "connected", daemonVersion: "0.1.0", daemonPid: 101, sessionCount: 1, capabilities: ["sessions"], error: null },
        "Hosts.upsert": () => {},
        "Hosts.remove": () => {},
        "Hosts.connectSilent": async () => { throw new Error("offline"); },
        "Hosts.watchOpen": () => 1,
        "Hosts.watchNext": async () => emptyBatch(),
        "Hosts.watchClose": () => { watchClosed2 = true; },
        "Sessions.list": [
          { id: "local-1", cwd: "~/Projects/termlevel", title: "local-dev", state: "running", groupId: "group-local" },
        ],
        "Sessions.listGroups": [],
        "Sessions.acknowledge": () => {},
        "Sessions.setClipboardRead": () => {},
        "Sessions.setScrollback": () => {},
        "Sessions.upsertGroup": () => {},
        "Sessions.removeGroup": () => {},
        "Sessions.setGroup": () => {},
        "Sessions.close": () => {},
        "Sessions.detach": () => {},
        "Sessions.shutdown": () => { shutdownCount2 += 1; },
        "Sessions.settled": () => true,
        "Notifications.revision": 1,
        "Notifications.list": [],
        "Notifications.readAll": () => {},
        "Notifications.clear": () => {},
        "Notifications.dismiss": () => {},
      },
    },
  });

  try {
    await app.waitFor("id:tab-mac-studio::rs-1");
    await app.press("id:sidebar-host-select-local");
    await app.waitFor("id:tab-local-1");
    // Quit immediately before the 250ms persistence debounce timer elapses.
    await app.quitRequest();
    await app.waitUntil(() => app.quit());

    const saved = JSON.parse(app.storage().workspace);
    expect(watchClosed2).toBe(true);
    expect(shutdownCount2).toBe(0);
    expect(saved.activeTabId).toBe("local-1");
    expect(saved.workspaceKey).toBe("group-local");
  } finally {
    app.dispose();
  }
});

test("restoring empty local home and closing background remote tabs never steals focus to a remote host", () => {
  const store = createWorkspace({
    cwd: "~",
    list: () => [],
    open: (cwd) => ({ id: "unexpected", cwd, title: "zsh", state: "running" }),
    close: () => {},
    detach: () => {},
    isHostConnected: () => false,
  }, {
    snapshot: {
      version: 1,
      groups: [
        { id: "group-remote", title: "Projects", cwd: "~/Projects", color: "orange", collapsed: false, hostId: "mac-studio", remoteGroupId: "rg-projects" },
      ],
      tabs: [
        { id: "mac-studio::rs-loose", title: "remote-home", cwd: "~", groupId: null, pinned: false, customTitle: false },
        { id: "mac-studio::rs-1", title: "remote-proj", cwd: "~/Projects", groupId: "group-remote", pinned: false, customTitle: false },
      ],
      layouts: {
        "group-remote": { root: { kind: "pane", id: "pane-1", sessionId: "mac-studio::rs-1" }, focusedPaneId: "pane-1", zoomed: false },
      },
      activeTabId: null,
      workspaceKey: "",
      dashboards: [],
      expanded: true,
      sidebarWidth: 220,
      gitRepositories: {},
      files: {},
    },
  });

  expect(store.workspaceKey()).toBe("");
  expect(store.activeId()).toBe(null);

  // Closing a background remote tab must not steal focus to another remote tab.
  store.closeCleanExit("mac-studio::rs-1");
  expect(store.workspaceKey()).toBe("");
  expect(store.activeId()).toBe(null);
});
