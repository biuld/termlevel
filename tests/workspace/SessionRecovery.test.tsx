import { expect, open, test } from "nsh/test";
import type { DaemonSyncBatch, SessionRunningWorkInfo } from "termlevel/native";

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

test("shell start failure renders retry card and retries in place under the same session ID", async () => {
  let openCalls = 0;
  const retryCalls: Array<{ sessionId: string; cwd?: string | null; shell?: string | null }> = [];
  let retryShouldSucceed = false;

  const app = await open("./fixtures/DaemonGroupsFixture.tsx", {
    ...baseOptions,
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Hosts.list": () => [
          {
            id: "local", label: "This Mac", kind: "local", target: "local", state: "connected",
            daemonVersion: "0.2.0", daemonPid: 101, sessionCount: 1, capabilities: ["sessions"], error: null,
          },
        ],
        "Hosts.status": () => ({
          id: "local", label: "This Mac", kind: "local", target: "local", state: "connected",
          daemonVersion: "0.2.0", daemonPid: 101, sessionCount: 1, capabilities: ["sessions"], error: null,
        }),
        "Hosts.upsert": () => {},
        "Hosts.remove": () => {},
        "Sessions.list": [
          {
            id: "session-failed-1",
            cwd: "/missing/project",
            title: "broken-shell",
            state: "error",
            error: "Cannot open directory /missing/project: No such file or directory",
            groupId: null,
          },
        ],
        "Sessions.listGroups": [],
        "Sessions.open": () => {
          openCalls += 1;
          return { id: "unexpected-replacement", cwd: "~", title: "replacement", state: "running", groupId: null };
        },
        "Sessions.retry": async (opts: { sessionId: string; cwd?: string | null; shell?: string | null }) => {
          retryCalls.push(opts);
          if (!retryShouldSucceed) {
            return {
              id: opts.sessionId,
              cwd: opts.cwd ?? "/missing/project",
              title: "broken-shell",
              state: "error",
              error: "Shell not found: /bad/shell",
              groupId: null,
            };
          }
          return {
            id: opts.sessionId,
            cwd: opts.cwd ?? "~",
            currentCwd: opts.cwd ?? "~",
            title: "recovered-zsh",
            state: "running",
            error: null,
            groupId: null,
          };
        },
        "Sessions.checkRunningWork": async () => [],
        "Sessions.close": () => {},
        "Sessions.detach": () => {},
        "Sessions.acknowledge": () => {},
        "Sessions.setClipboardRead": () => {},
        "Sessions.setScrollback": () => {},
        "Sessions.shutdown": () => {},
        "Sessions.settled": () => true,
        "Sessions.upsertGroup": () => {},
        "Sessions.removeGroup": () => {},
        "Sessions.setGroup": () => {},
      },
    },
  });

  try {
    await app.waitFor("id:session-error-card");
    expect(app.shows("text:Terminal could not start")).toBe(true);
    expect(app.shows("id:session-retry-use-home")).toBe(true);
    expect(openCalls).toBe(0);

    // Clicking "Use ~" updates the directory draft; retrying with a failing shell keeps the same ID.
    await app.press("id:session-retry-use-home");
    await app.type("id:session-retry-shell", "/bad/shell");
    await app.press("id:session-retry-submit");
    await app.waitFor("text:Shell not found: /bad/shell");
    expect(retryCalls).toHaveLength(1);
    expect(retryCalls[0].sessionId).toBe("session-failed-1");
    expect(retryCalls[0].cwd).toBe("~");
    expect(retryCalls[0].shell).toBe("/bad/shell");
    expect(openCalls).toBe(0);

    // Clearing the bad shell and retrying succeeds in place with the exact same session ID.
    retryShouldSucceed = true;
    await app.clear("id:session-retry-shell");
    await app.press("id:session-retry-submit");
    await app.waitUntil(() => !app.shows("id:session-error-card"));
    expect(app.shows("id:tab-session-failed-1")).toBe(true);
    expect(app.shows("text:recovered-zsh")).toBe(true);
    expect(app.shows("id:tab-unexpected-replacement")).toBe(false);
    expect(openCalls).toBe(0);
  } finally {
    app.dispose();
  }
});

test("close prompts guard running foreground and background work on tab close, group close, and shutdown while idle tabs close immediately", async () => {
  const closed: string[] = [];
  const detached: string[] = [];
  let shutdownCount = 0;

  const runningWorkById = new Map<string, SessionRunningWorkInfo>([
    [
      "local-busy",
      {
        sessionId: "local-busy",
        hasForeground: true,
        hasBackground: false,
        foregroundCommands: ["cargo"],
        backgroundCommands: [],
        statusLabel: null,
      },
    ],
    [
      "mac-studio::remote-bg",
      {
        sessionId: "mac-studio::remote-bg",
        hasForeground: false,
        hasBackground: true,
        foregroundCommands: [],
        backgroundCommands: ["sleep"],
        statusLabel: null,
      },
    ],
  ]);

  const app = await open("./fixtures/DaemonGroupsFixture.tsx", {
    ...baseOptions,
    storage: {
      workspace: JSON.stringify({
        version: 1,
        groups: [
          { id: "group-remote", title: "RemoteBox", cwd: "~/work", color: "orange", collapsed: false, hostId: "mac-studio", remoteGroupId: "rg-1" },
        ],
        tabs: [
          { id: "local-idle", title: "idle-shell", cwd: "~", groupId: null, pinned: false, customTitle: false },
          { id: "local-busy", title: "build-shell", cwd: "~", groupId: null, pinned: false, customTitle: false },
          { id: "mac-studio::remote-bg", title: "remote-worker", cwd: "~/work", groupId: "group-remote", pinned: false, customTitle: false },
        ],
        activeTabId: "local-idle",
        workspaceKey: "",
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
          { id: "local", label: "This Mac", kind: "local", target: "local", state: "connected", daemonVersion: "0.2.0", daemonPid: 101, sessionCount: 2, capabilities: ["sessions"], error: null },
          { id: "mac-studio", label: "Mac Studio", kind: "remote", target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", state: "connected", daemonVersion: "0.2.0", daemonPid: 202, sessionCount: 1, capabilities: ["sessions"], error: null },
        ],
        "Hosts.status": (id: string) => id === "mac-studio"
          ? { id: "mac-studio", label: "Mac Studio", kind: "remote", target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", state: "connected", daemonVersion: "0.2.0", daemonPid: 202, sessionCount: 1, capabilities: ["sessions"], error: null }
          : { id: "local", label: "This Mac", kind: "local", target: "local", state: "connected", daemonVersion: "0.2.0", daemonPid: 101, sessionCount: 2, capabilities: ["sessions"], error: null },
        "Hosts.upsert": () => {},
        "Hosts.remove": () => {},
        "Sessions.list": [
          { id: "local-idle", cwd: "~", title: "idle-shell", state: "running", groupId: null },
          { id: "local-busy", cwd: "~", title: "build-shell", state: "running", groupId: null },
          { id: "mac-studio::remote-bg", cwd: "~/work", title: "remote-worker", state: "running", groupId: "rg-1" },
        ],
        "Sessions.listGroups": () => [],
        "Sessions.listHostWorkspace": async (hostId: string) => ({
          hostId,
          connected: true,
          groups: hostId === "mac-studio" ? [{ id: "rg-1", title: "RemoteBox", cwd: "~/work", color: "orange" }] : [],
          sessions: hostId === "mac-studio"
            ? [{ id: "mac-studio::remote-bg", cwd: "~/work", title: "remote-worker", state: "running", groupId: "rg-1" }]
            : [],
        }),
        "Sessions.checkRunningWork": async (ids: string[]) =>
          ids.map((id) => runningWorkById.get(id)).filter((v): v is SessionRunningWorkInfo => !!v),
        "Sessions.close": (id: string) => {
          closed.push(id);
          runningWorkById.delete(id);
        },
        "Sessions.detach": (id: string) => {
          detached.push(id);
        },
        "Sessions.acknowledge": () => {},
        "Sessions.setClipboardRead": () => {},
        "Sessions.setScrollback": () => {},
        "Sessions.shutdown": () => { shutdownCount += 1; },
        "Sessions.settled": () => true,
        "Sessions.upsertGroup": () => {},
        "Sessions.removeGroup": () => {},
        "Sessions.setGroup": () => {},
      },
    },
  });

  try {
    await app.waitFor("id:tab-local-idle");
    // 1. Idle tab closes immediately without showing a confirmation dialog.
    await app.press("id:close-local-idle");
    await app.waitUntil(() => !app.shows("id:tab-local-idle"));
    expect(closed).toEqual(["local-idle"]);
    expect(app.shows("id:close-confirm-dialog")).toBe(false);

    // 2. Local tab with running foreground work prompts and respects Cancel.
    await app.press("id:close-local-busy");
    await app.waitFor("id:close-confirm-dialog");
    expect(app.texts().join(" ")).toContain("cargo");
    expect(closed).toEqual(["local-idle"]);
    await app.press("id:cancel-close-running");
    await app.waitUntil(() => !app.shows("id:close-confirm-dialog"));
    expect(app.shows("id:tab-local-busy")).toBe(true);

    // 3. Remote tab with background work offers Detach inside the confirmation dialog.
    await app.press("id:sidebar-host-select-mac-studio");
    await app.waitFor("id:tab-mac-studio::remote-bg");
    await app.press("id:close-mac-studio::remote-bg");
    await app.waitFor("id:close-confirm-dialog");
    expect(app.texts().join(" ")).toContain("sleep");
    expect(app.shows("id:detach-close-running")).toBe(true);
    await app.press("id:detach-close-running");
    await app.waitUntil(() => !app.shows("id:close-confirm-dialog"));
    expect(detached).toEqual(["mac-studio::remote-bg"]);
    expect(closed).toEqual(["local-idle"]);

    // 4. Explicit shutdown (quit with keepSessionsOnQuit=false) prompts when local work is running.
    await app.quitRequest();
    await app.waitFor("id:close-confirm-dialog");
    expect(app.texts().join(" ")).toContain("cargo");
    expect(app.shows("id:keep-running-quit")).toBe(true);
    expect(shutdownCount).toBe(0);
    expect(app.quit()).toBe(false);

    // Confirming "Quit and close all" proceeds with shutdown and exits cleanly.
    await app.press("id:confirm-close-running");
    await app.waitUntil(() => app.quit());
    expect(shutdownCount).toBe(1);
  } finally {
    app.dispose();
  }
});

test("local daemon crash shows reconnecting banner, auto-reconnects, and reconciles surviving vs lost sessions", async () => {
  let localConnected = true;
  let localConnectionLost = false;
  let connectCalls = 0;
  let openCalls = 0;
  let watchTurn = 0;
  let localSessions = [
    { id: "local-alive", cwd: "~", title: "survivor", state: "running", groupId: null },
    { id: "local-lost", cwd: "~/work", title: "crashed", state: "running", groupId: null },
  ];

  const localStatus = () => ({
    id: "local",
    label: "This Mac",
    kind: "local",
    target: "local",
    state: localConnected ? "connected" : "disconnected",
    daemonVersion: localConnected ? "0.2.0" : null,
    daemonPid: localConnected ? 500 + connectCalls : null,
    sessionCount: localConnected ? localSessions.length : 0,
    capabilities: localConnected ? ["sessions"] : [],
    error: null,
    connectionLost: localConnectionLost,
  });

  const app = await open("./fixtures/DaemonGroupsFixture.tsx", {
    ...baseOptions,
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Hosts.list": () => [localStatus()],
        "Hosts.status": () => localStatus(),
        "Hosts.upsert": () => {},
        "Hosts.remove": () => {},
        "Hosts.watchOpen": 1,
        "Hosts.watchNext": async () => {
          watchTurn += 1;
          if (watchTurn === 1) {
            await new Promise<void>((resolve) => setTimeout(resolve, 250));
            localConnected = false;
            localConnectionLost = true;
            localSessions = [
              { id: "local-alive", cwd: "~", title: "survivor-reattached", state: "running", groupId: null },
            ];
            return emptyBatch({ hostsChanged: ["local"] });
          }
          await new Promise<void>((resolve) => setTimeout(resolve, 50));
          return emptyBatch();
        },
        "Hosts.watchClose": () => {},
        "Hosts.connect": async (id: string) => {
          if (id === "local") {
            connectCalls += 1;
            localConnected = true;
            localConnectionLost = false;
          }
          return localStatus();
        },
        "Sessions.list": localSessions,
        "Sessions.listGroups": [],
        "Sessions.listHostWorkspace": async (hostId: string) => ({
          hostId,
          connected: localConnected,
          groups: [],
          sessions: localConnected ? localSessions : [],
        }),
        "Sessions.open": () => {
          openCalls += 1;
          return { id: "local-fresh-1", cwd: "~/work", title: "fresh", state: "running", groupId: null };
        },
        "Sessions.checkRunningWork": async () => [],
        "Sessions.close": () => {},
        "Sessions.detach": () => {},
        "Sessions.acknowledge": () => {},
        "Sessions.setClipboardRead": () => {},
        "Sessions.setScrollback": () => {},
        "Sessions.shutdown": () => {},
        "Sessions.settled": () => true,
        "Sessions.upsertGroup": () => {},
        "Sessions.removeGroup": () => {},
        "Sessions.setGroup": () => {},
      },
    },
  });

  try {
    await app.waitFor("id:tab-local-alive");
    expect(app.shows("id:tab-local-lost")).toBe(true);

    // Reconnect banner shows once the push watch emits the local daemon drop.
    await app.waitFor("id:remote-terminal-banner");
    expect(app.texts().join(" ")).toContain("Local daemon disconnected");

    // Auto-reconnect kicks in (1s backoff) and reconciles surviving vs lost sessions without silent open.
    await app.waitUntil(() => connectCalls >= 1 && !app.shows("id:remote-terminal-banner"), { timeout: 5000 });
    await app.waitFor("text:survivor-reattached");
    expect(openCalls).toBe(0);

    // Lost session shows explicit recovery UI instead of silently creating a replacement shell.
    await app.press("id:tab-local-lost");
    await app.waitFor("id:remote-terminal-missing");
    expect(app.shows("text:Session ended after daemon restart")).toBe(true);
    expect(openCalls).toBe(0);
  } finally {
    app.dispose();
  }
});
