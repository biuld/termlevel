import { expect, open, test } from "nsh/test";

const baseOptions = {
  platform: "macos" as const,
  width: 1400,
  height: 900,
  colorScheme: "dark" as const,
};

type MockSession = {
  id: string;
  cwd: string;
  currentCwd: string | null;
  title: string;
  state: string;
  groupId: string | null;
};

test("Disconnect keeps open remote tabs offline and reconnect auto-reattaches alive tabs while flagging ended ones", async () => {
  let hostConnected = true;
  const calls: string[] = [];
  const remoteGroups = [
    { id: "rg-projects", title: "Projects", cwd: "~/Projects", color: "orange" },
  ];
  const remoteSessions = new Map<string, MockSession>([
    ["mac-studio::rs-1", { id: "mac-studio::rs-1", cwd: "~/Projects", currentCwd: "~/Projects/app", title: "claude", state: "running", groupId: "rg-projects" }],
    ["mac-studio::rs-2", { id: "mac-studio::rs-2", cwd: "~/Projects", currentCwd: "~/Projects", title: "build", state: "running", groupId: "rg-projects" }],
  ]);

  const hostStatus = () => ({
    id: "mac-studio",
    label: "Mac Studio",
    kind: "remote",
    target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    state: hostConnected ? "connected" : "disconnected",
    daemonVersion: hostConnected ? "0.1.0" : null,
    daemonPid: hostConnected ? 4242 : null,
    sessionCount: hostConnected ? remoteSessions.size : 0,
    capabilities: hostConnected ? ["sessions", "workspace"] : [],
    error: null,
  });

  const app = await open("./fixtures/DaemonGroupsFixture.tsx", {
    ...baseOptions,
    storage: {
      workspace: JSON.stringify({
        version: 1,
        groups: [
          { id: "group-1", title: "Projects", cwd: "~/Projects", color: "orange", collapsed: false, hostId: "mac-studio", remoteGroupId: "rg-projects" },
        ],
        tabs: [
          { id: "mac-studio::rs-1", title: "claude", cwd: "~/Projects", groupId: "group-1", pinned: false, customTitle: false },
          { id: "mac-studio::rs-2", title: "build", cwd: "~/Projects", groupId: "group-1", pinned: false, customTitle: false },
        ],
        activeTabId: "mac-studio::rs-1",
        workspaceKey: "group-1",
      }),
      settings: JSON.stringify({
        version: 1,
        hosts: [
          { id: "mac-studio", label: "Mac Studio", kind: "remote", target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", relayUrl: null },
        ],
      }),
    },
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Hosts.list": () => [
          { id: "local", label: "This Mac", kind: "local", target: "local", state: "connected", daemonVersion: "0.1.0", daemonPid: 101, sessionCount: 0, capabilities: ["sessions"], error: null },
          hostStatus(),
        ],
        "Hosts.status": {
          id: "mac-studio", label: "Mac Studio", kind: "remote", target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          state: "connected", daemonVersion: "0.1.0", daemonPid: 4242, sessionCount: 2,
          capabilities: ["sessions", "workspace"], error: null,
        },
        "Hosts.upsert": () => {},
        "Hosts.remove": () => {},
        "Hosts.disconnect": (id: string) => {
          calls.push(`disconnect:${id}`);
          if (id === "mac-studio") hostConnected = false;
        },
        "Hosts.connect": async (id: string) => {
          calls.push(`connect:${id}`);
          if (id === "mac-studio") hostConnected = true;
          return hostStatus();
        },
        "Sessions.list": Array.from(remoteSessions.values()),
        "Sessions.listGroups": remoteGroups,
        "Sessions.listHostWorkspace": async (hostId: string) => ({
          hostId,
          connected: hostId === "mac-studio" ? hostConnected : true,
          groups: hostId === "mac-studio" && hostConnected ? remoteGroups : [],
          sessions: hostId === "mac-studio" && hostConnected ? Array.from(remoteSessions.values()) : [],
        }),
        "Sessions.open": {
          id: "mac-studio::rs-new-1",
          cwd: "~/Projects",
          currentCwd: "~/Projects",
          title: "fresh shell",
          state: "running",
          groupId: "rg-projects",
        },
        "Sessions.close": (id: string) => { calls.push(`close:${id}`); },
        "Sessions.detach": (id: string) => { calls.push(`detach:${id}`); },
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
    await app.waitFor("id:tab-mac-studio::rs-1");
    expect(app.shows("id:tab-mac-studio::rs-2")).toBe(true);
    expect(app.shows("id:tab-mac-studio::rs-new-1")).toBe(false);

    // Disconnect Mac Studio from the sidebar host header -> tabs go offline (not red error) with non-destructive banner.
    await app.press("id:sidebar-host-action-mac-studio");
    await app.waitFor("id:remote-terminal-banner");
    expect(app.shows("id:tab-mac-studio::rs-1")).toBe(true);
    expect(app.shows("label:status-icon:disconnected")).toBe(true);
    expect(app.shows("label:status-icon:xCircle")).toBe(false);
    expect(calls.filter((c) => c.startsWith("close:"))).toEqual([]);

    // While disconnected, rs-1 updates its title on remote host and rs-2 ends.
    remoteSessions.get("mac-studio::rs-1")!.title = "cargo test";
    remoteSessions.delete("mac-studio::rs-2");

    // Reconnect directly from the terminal banner -> rs-1 auto-reattaches seamlessly, rs-2 is flagged missing (no silent open).
    await app.press("id:remote-terminal-reconnect");
    await app.waitUntil(() => !app.shows("id:remote-terminal-banner"));
    await app.waitFor("text:cargo test");
    expect(app.shows("id:tab-mac-studio::rs-new-1")).toBe(false);

    // Switching to the ended session shows explicit recovery UI without silently creating a process.
    await app.press("id:tab-mac-studio::rs-2");
    await app.waitFor("id:remote-terminal-missing");
    expect(app.shows("text:Session ended on Mac Studio")).toBe(true);
    expect(app.shows("id:tab-mac-studio::rs-new-1")).toBe(false);

    // Clicking Start new terminal explicitly spawns one replacement session in place.
    await app.press("id:remote-terminal-start-new");
    await app.waitFor("id:tab-mac-studio::rs-new-1");
    expect(app.shows("id:tab-mac-studio::rs-2")).toBe(false);
    expect(app.shows("text:fresh shell")).toBe(true);
  } finally {
    app.dispose();
  }
});

test("Startup preserves remote session IDs, auto-connects silently when possible, and connects on tab select when silent connect declines", async () => {
  // Part A: silent startup connect succeeds and reattaches saved remote session without calling Sessions.open.
  {
    let hostConnected = false;
    const calls: string[] = [];
    const remoteSessions: MockSession[] = [
      { id: "mac-studio::rs-live", cwd: "~/Projects", currentCwd: "~/Projects/core", title: "live shell", state: "running", groupId: "rg-projects" },
    ];
    const hostStatus = () => ({
      id: "mac-studio",
      label: "Mac Studio",
      kind: "ssh",
      target: "alice@192.168.1.20",
      state: hostConnected ? "connected" : "disconnected",
      daemonVersion: hostConnected ? "0.1.0" : null,
      daemonPid: hostConnected ? 4242 : null,
      sessionCount: hostConnected ? remoteSessions.length : 0,
      capabilities: hostConnected ? ["sessions", "workspace"] : [],
      error: null,
    });

    const app = await open("./fixtures/DaemonGroupsFixture.tsx", {
      ...baseOptions,
      storage: {
        workspace: JSON.stringify({
          version: 1,
          groups: [
            { id: "group-1", title: "Projects", cwd: "~/Projects", color: "orange", collapsed: false, hostId: "mac-studio", remoteGroupId: "rg-projects" },
          ],
          tabs: [
            { id: "mac-studio::rs-live", title: "old title", cwd: "~/Projects", groupId: "group-1", pinned: false, customTitle: false },
          ],
          activeTabId: "mac-studio::rs-live",
          workspaceKey: "group-1",
        }),
        settings: JSON.stringify({
          version: 1,
          hosts: [
            { id: "mac-studio", label: "Mac Studio", kind: "remote", target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", relayUrl: null },
          ],
        }),
      },
      modules: {
        "termlevel/native": {
          "Runtime.previewMode": false,
          "Hosts.list": () => [
            { id: "local", label: "This Mac", kind: "local", target: "local", state: "connected", daemonVersion: "0.1.0", daemonPid: 101, sessionCount: 0, capabilities: ["sessions"], error: null },
            hostStatus(),
          ],
          "Hosts.status": (id: string) => id === "mac-studio" ? hostStatus() : {
            id: "local", label: "This Mac", kind: "local", target: "local", state: "connected",
            daemonVersion: "0.1.0", daemonPid: 101, sessionCount: 0, capabilities: ["sessions"], error: null,
          },
          "Hosts.upsert": () => {},
          "Hosts.remove": () => {},
          "Hosts.connectSilent": async (id: string) => {
            calls.push(`connectSilent:${id}`);
            if (id === "mac-studio") hostConnected = true;
            return hostStatus();
          },
          "Hosts.connect": async (id: string) => {
            calls.push(`connect:${id}`);
            if (id === "mac-studio") hostConnected = true;
            return hostStatus();
          },
          "Sessions.list": [],
          "Sessions.listGroups": [],
          "Sessions.listHostWorkspace": async (hostId: string) => ({
            hostId,
            connected: hostId === "mac-studio" ? hostConnected : true,
            groups: hostId === "mac-studio" && hostConnected ? [{ id: "rg-projects", title: "Projects", cwd: "~/Projects", color: "orange" }] : [],
            sessions: hostId === "mac-studio" && hostConnected ? remoteSessions : [],
          }),
          "Sessions.open": () => {
            calls.push("open");
            return { id: "unexpected", cwd: "~", title: "zsh", state: "running", groupId: null };
          },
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
      await app.waitFor("id:tab-mac-studio::rs-live");
      await app.waitFor("text:live shell");
      expect(calls).toContain("connectSilent:mac-studio");
      expect(calls).not.toContain("open");
      expect(calls).not.toContain("connect:mac-studio");
    } finally {
      app.dispose();
    }
  }

  // Part B: silent connect fails (e.g. password required) -> stays cleanly disconnected at startup,
  // then selecting the remote tab triggers interactive connect and auto-reattaches.
  {
    let hostConnected = false;
    const calls: string[] = [];
    const remoteSessions: MockSession[] = [
      { id: "mac-studio::rs-live", cwd: "~/Projects", currentCwd: "~/Projects/core", title: "reattached shell", state: "running", groupId: "rg-projects" },
    ];
    const hostStatus = () => ({
      id: "mac-studio",
      label: "Mac Studio",
      kind: "ssh",
      target: "alice@192.168.1.20",
      state: hostConnected ? "connected" : "disconnected",
      daemonVersion: hostConnected ? "0.1.0" : null,
      daemonPid: hostConnected ? 4242 : null,
      sessionCount: hostConnected ? remoteSessions.length : 0,
      capabilities: hostConnected ? ["sessions", "workspace"] : [],
      error: null,
    });

    const app = await open("./fixtures/DaemonGroupsFixture.tsx", {
      ...baseOptions,
      storage: {
        workspace: JSON.stringify({
          version: 1,
          groups: [
            { id: "group-1", title: "Projects", cwd: "~/Projects", color: "orange", collapsed: false, hostId: "mac-studio", remoteGroupId: "rg-projects" },
          ],
          tabs: [
            { id: "local-1", title: "local", cwd: "~", groupId: null, pinned: false, customTitle: false },
            { id: "mac-studio::rs-live", title: "saved remote", cwd: "~/Projects", groupId: "group-1", pinned: false, customTitle: false },
          ],
          activeTabId: "local-1",
          workspaceKey: "",
        }),
        settings: JSON.stringify({
          version: 1,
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
            hostStatus(),
          ],
          "Hosts.status": (id: string) => id === "mac-studio" ? hostStatus() : {
            id: "local", label: "This Mac", kind: "local", target: "local", state: "connected",
            daemonVersion: "0.1.0", daemonPid: 101, sessionCount: 1, capabilities: ["sessions"], error: null,
          },
          "Hosts.upsert": () => {},
          "Hosts.remove": () => {},
          "Hosts.connectSilent": async (id: string) => {
            calls.push(`connectSilent:${id}`);
            throw new Error("Permission denied (publickey).");
          },
          "Hosts.connect": async (id: string) => {
            calls.push(`connect:${id}`);
            if (id === "mac-studio") hostConnected = true;
            return hostStatus();
          },
          "Sessions.list": [
            { id: "local-1", cwd: "~", title: "local", state: "running", groupId: null },
          ],
          "Sessions.listGroups": [],
          "Sessions.listHostWorkspace": async (hostId: string) => ({
            hostId,
            connected: hostId === "mac-studio" ? hostConnected : true,
            groups: hostId === "mac-studio" && hostConnected ? [{ id: "rg-projects", title: "Projects", cwd: "~/Projects", color: "orange" }] : [],
            sessions: hostId === "mac-studio" && hostConnected ? remoteSessions : [],
          }),
          "Sessions.open": () => {
            calls.push("open");
            return { id: "unexpected", cwd: "~", title: "zsh", state: "running", groupId: null };
          },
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
      await app.waitFor("id:tab-local-1");
      await app.waitUntil(() => calls.includes("connectSilent:mac-studio"));
      // Startup never fires interactive connect or Sessions.open; remote tab stays hidden on This Mac.
      expect(calls).not.toContain("connect:mac-studio");
      expect(calls).not.toContain("open");
      expect(app.shows("id:tab-mac-studio::rs-live")).toBe(false);

      // Switching to Mac Studio selects its remote tab, triggers interactive connect, and auto-reattaches.
      await app.press("id:sidebar-host-select-mac-studio");
      await app.waitFor("id:tab-mac-studio::rs-live");
      await app.waitFor("text:reattached shell");
      expect(calls).toContain("connect:mac-studio");
      expect(calls).not.toContain("open");
    } finally {
      app.dispose();
    }
  }
});

test("Per-host autoConnect controls startup silent connect independently of open workspace tabs", async () => {
  const calls: string[] = [];
  const connected = new Set<string>();
  const makeStatus = (id: string, label: string, target: string) => ({
    id,
    label,
    kind: "remote",
    target,
    state: connected.has(id) ? "connected" : "disconnected",
    daemonVersion: connected.has(id) ? "0.1.0" : null,
    daemonPid: connected.has(id) ? 4242 : null,
    sessionCount: 0,
    capabilities: connected.has(id) ? ["sessions", "workspace"] : [],
    error: null,
  });

  const app = await open("./fixtures/DaemonGroupsFixture.tsx", {
    ...baseOptions,
    storage: {
      workspace: JSON.stringify({
        version: 1,
        groups: [
          { id: "group-1", title: "Projects", cwd: "~/Projects", color: "orange", collapsed: false, hostId: "no-auto", remoteGroupId: "rg-projects" },
        ],
        tabs: [
          { id: "no-auto::rs-1", title: "saved remote", cwd: "~/Projects", groupId: "group-1", pinned: false, customTitle: false },
        ],
        activeTabId: "no-auto::rs-1",
        workspaceKey: "group-1",
      }),
      settings: JSON.stringify({
        version: 1,
        hosts: [
          { id: "no-auto", label: "Manual Host", kind: "remote", target: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", relayUrl: null, autoConnect: false },
          { id: "always-auto", label: "Auto Host", kind: "remote", target: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc", relayUrl: null, autoConnect: true },
        ],
      }),
    },
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Hosts.list": () => [
          { id: "local", label: "This Mac", kind: "local", target: "local", state: "connected", daemonVersion: "0.1.0", daemonPid: 101, sessionCount: 0, capabilities: ["sessions"], error: null },
          makeStatus("no-auto", "Manual Host", "alice@manual.lan"),
          makeStatus("always-auto", "Auto Host", "alice@auto.lan"),
        ],
        "Hosts.status": (id: string) => id === "no-auto"
          ? makeStatus("no-auto", "Manual Host", "alice@manual.lan")
          : id === "always-auto"
            ? makeStatus("always-auto", "Auto Host", "alice@auto.lan")
            : { id: "local", label: "This Mac", kind: "local", target: "local", state: "connected", daemonVersion: "0.1.0", daemonPid: 101, sessionCount: 0, capabilities: ["sessions"], error: null },
        "Hosts.upsert": () => {},
        "Hosts.remove": () => {},
        "Hosts.connectSilent": async (id: string) => {
          calls.push(`connectSilent:${id}`);
          connected.add(id);
          return id === "no-auto"
            ? makeStatus("no-auto", "Manual Host", "alice@manual.lan")
            : makeStatus("always-auto", "Auto Host", "alice@auto.lan");
        },
        "Hosts.connect": async (id: string) => {
          calls.push(`connect:${id}`);
          connected.add(id);
          return id === "no-auto"
            ? makeStatus("no-auto", "Manual Host", "alice@manual.lan")
            : makeStatus("always-auto", "Auto Host", "alice@auto.lan");
        },
        "Sessions.list": [],
        "Sessions.listGroups": [],
        "Sessions.listHostWorkspace": async (hostId: string) => ({
          hostId,
          connected: hostId === "local" || connected.has(hostId),
          groups: [],
          sessions: [],
        }),
        "Sessions.open": () => {
          calls.push("open");
          return { id: "unexpected", cwd: "~", title: "zsh", state: "running", groupId: null };
        },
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
    await app.waitFor("id:tab-no-auto::rs-1");
    await app.waitUntil(() => calls.includes("connectSilent:always-auto"));
    // `always-auto` connected even with zero workspace tabs; `no-auto` stayed offline despite having an open tab.
    expect(calls).toEqual(["connectSilent:always-auto"]);
    await app.waitFor("text:Disconnected from Manual Host");
    expect(app.shows("text:2/3")).toBe(true);
  } finally {
    app.dispose();
  }
});
