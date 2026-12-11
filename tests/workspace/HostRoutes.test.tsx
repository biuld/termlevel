import { expect, open, test } from "nsh/test";

const HOST_ID_A = "a".repeat(64);
const HOST_ID_B = "b".repeat(64);

const options = {
  platform: "macos" as const,
  width: 1400,
  height: 900,
  colorScheme: "dark" as const,
};

test("Sidebar and Settings -> Hosts display Direct vs Relay routing badges and telemetry", async () => {
  const hostStatuses: Array<Record<string, unknown>> = [
    {
      id: "local",
      label: "This Mac",
      kind: "local",
      target: "local",
      state: "connected",
      daemonVersion: "0.2.0",
      daemonPid: 1001,
      sessionCount: 1,
      capabilities: ["pty", "files", "git", "search"],
      error: null,
      connectStage: null,
    },
    {
      id: "mac-studio",
      label: "Mac Studio",
      kind: "remote",
      target: HOST_ID_A,
      state: "connected",
      daemonVersion: "0.2.0",
      daemonPid: 4242,
      sessionCount: 2,
      capabilities: ["pty", "files", "git", "search"],
      error: null,
      connectStage: null,
      transportMode: "direct",
      transportAddr: "192.168.1.42:51820",
      rttMs: 3,
    },
    {
      id: "build-box",
      label: "Build Box",
      kind: "remote",
      target: HOST_ID_B,
      state: "connected",
      daemonVersion: "0.2.0",
      daemonPid: 8888,
      sessionCount: 1,
      capabilities: ["pty", "files", "git", "search"],
      error: null,
      connectStage: null,
      transportMode: "relay",
      transportAddr: "https://apse1-1.relay.n0.network/",
      rttMs: 48,
    },
  ];

  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: {
      settings: JSON.stringify({
        version: 1,
        hosts: [
          { id: "mac-studio", label: "Mac Studio", kind: "remote", target: HOST_ID_A },
          { id: "build-box", label: "Build Box", kind: "remote", target: HOST_ID_B },
        ],
      }),
    },
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Sessions.shutdown": () => {},
        "Sessions.settled": true,
        "Hosts.list": () => hostStatuses.map((s) => ({ ...s })),
        "Hosts.disconnect": (id: string) => {
          const entry = hostStatuses.find((s) => s.id === id);
          if (!entry) return;
          entry.state = "disconnected";
          entry.daemonPid = null;
          entry.sessionCount = 0;
          entry.transportMode = null;
          entry.transportAddr = null;
          entry.rttMs = null;
        },
      },
    },
  });

  try {
    // Sidebar shows Direct and Relay badges on connected remote hosts.
    await app.waitFor("id:sidebar-host-route-mac-studio");
    await app.waitFor("id:sidebar-host-route-build-box");
    expect(app.shows("id:sidebar-host-route-local")).toBe(false);

    // Trailing count/action column stays aligned even with route badges visible.
    const cx = (id: string) => { const b = app.layout(id)!; return b.x + b.width / 2; };
    const localX = cx("id:sidebar-host-count-local");
    expect(Math.abs(cx("id:sidebar-host-count-mac-studio") - localX)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(cx("id:sidebar-host-count-build-box") - localX)).toBeLessThanOrEqual(0.5);

    // Collapsed sidebar renders compact route dots for connected remote hosts.
    await app.press("id:toggle-sidebar");
    await app.waitFor("id:sidebar-host-collapsed-route-mac-studio");
    await app.waitFor("id:sidebar-host-collapsed-route-build-box");
    await app.press("id:toggle-sidebar");
    await app.waitFor("id:sidebar-host-route-mac-studio");

    // Settings -> Hosts displays route badges, endpoint telemetry, and summary breakdown.
    await app.press("id:sidebar-hosts-manage");
    await app.waitFor("id:hosts-settings");
    await app.waitFor("id:hosts-route-summary");
    expect(app.shows("text:2/2 online")).toBe(true);
    expect(app.shows("text:1 direct")).toBe(true);
    expect(app.shows("text:1 relay")).toBe(true);

    expect(app.shows("id:host-route-mac-studio")).toBe(true);
    expect(app.shows("id:host-route-detail-mac-studio")).toBe(true);
    expect(app.shows("text:Direct · 3 ms")).toBe(true);
    expect(app.shows("text:Direct P2P")).toBe(true);
    expect(app.shows("text:192.168.1.42:51820")).toBe(true);

    expect(app.shows("id:host-route-build-box")).toBe(true);
    expect(app.shows("id:host-route-detail-build-box")).toBe(true);
    expect(app.shows("text:Relay · 48 ms")).toBe(true);
    expect(app.shows("text:Via Relay")).toBe(true);
    expect(app.shows("text:apse1-1.relay.n0.network")).toBe(true);

    // Disconnecting a host removes its route badge and telemetry panel.
    await app.press("id:host-disconnect-build-box");
    await app.waitUntil(() => !app.shows("id:host-route-build-box"));
    expect(app.shows("id:host-route-detail-build-box")).toBe(false);
    expect(app.shows("id:sidebar-host-route-build-box")).toBe(false);
  } finally {
    app.dispose();
  }
});

test("Disconnecting a remote host from Settings -> Hosts stays disconnected and does not auto-reconnect", async () => {
  const connectCalls: string[] = [];
  const disconnectCalls: string[] = [];
  const hostStatuses: Array<Record<string, unknown>> = [
    {
      id: "local",
      label: "This Mac",
      kind: "local",
      target: "local",
      state: "connected",
      daemonVersion: "0.2.0",
      daemonPid: 1001,
      sessionCount: 1,
      capabilities: ["pty", "files", "git", "search"],
      error: null,
      connectStage: null,
      connectionLost: false,
    },
    {
      id: "mac-studio",
      label: "Mac Studio",
      kind: "remote",
      target: HOST_ID_A,
      state: "connected",
      daemonVersion: "0.2.0",
      daemonPid: 4242,
      sessionCount: 1,
      capabilities: ["pty", "files", "git", "search"],
      error: null,
      connectStage: null,
      connectionLost: false,
      transportMode: "direct",
      transportAddr: "192.168.1.42:51820",
      rttMs: 3,
    },
  ];

  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: {
      settings: JSON.stringify({
        version: 1,
        hosts: [
          { id: "mac-studio", label: "Mac Studio", kind: "remote", target: HOST_ID_A, autoConnect: true },
        ],
      }),
    },
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Sessions.shutdown": () => {},
        "Sessions.settled": true,
        "Hosts.list": () => hostStatuses.map((s) => ({ ...s })),
        "Hosts.connect": async (id: string) => {
          connectCalls.push(id);
          const entry = hostStatuses.find((s) => s.id === id);
          if (entry) {
            entry.state = "connected";
            entry.connectionLost = false;
            entry.transportMode = "direct";
          }
          return entry ? { ...entry } : null;
        },
        "Hosts.disconnect": (id: string) => {
          disconnectCalls.push(id);
          const entry = hostStatuses.find((s) => s.id === id);
          if (!entry) return;
          entry.state = "disconnected";
          entry.connectionLost = false;
          entry.daemonPid = null;
          entry.sessionCount = 0;
          entry.transportMode = null;
          entry.transportAddr = null;
          entry.rttMs = null;
        },
      },
    },
  });

  try {
    await app.waitFor("id:sidebar-host-route-mac-studio");
    await app.press("id:sidebar-hosts-manage");
    await app.waitFor("id:hosts-settings");
    await app.waitFor("id:host-disconnect-mac-studio");

    await app.press("id:host-disconnect-mac-studio");
    await app.waitFor("id:host-connect-mac-studio");
    expect(disconnectCalls).toEqual(["mac-studio"]);

    // Wait past the initial 1 s automatic reconnect backoff to verify no auto-reconnect triggers.
    await new Promise<void>((resolve) => setTimeout(resolve, 1300));
    expect(connectCalls).toEqual([]);
    expect(app.shows("id:host-connect-mac-studio")).toBe(true);
    expect(app.shows("id:host-disconnect-mac-studio")).toBe(false);
    expect(app.texts().join(" ")).not.toContain("Connection to Mac Studio lost");
  } finally {
    app.dispose();
  }
});
