import { expect, open, test } from "nsh/test";

const HOST_ID_A = "a".repeat(64);
const HOST_ID_B = "b".repeat(64);
const CLIENT_ID = "c".repeat(64);

function encodeTicket(payload: Record<string, unknown>): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const text = JSON.stringify(payload);
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) bytes.push(text.charCodeAt(i) & 0xff);
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    const has1 = i < bytes.length;
    const b1 = has1 ? bytes[i++] : 0;
    const has2 = i < bytes.length;
    const b2 = has2 ? bytes[i++] : 0;
    out += alphabet[b0 >> 2];
    out += alphabet[((b0 & 3) << 4) | (b1 >> 4)];
    if (has1) out += alphabet[((b1 & 15) << 2) | (b2 >> 6)];
    if (has2) out += alphabet[b2 & 63];
  }
  return `termlevel:v1:${out}`;
}

const options = {
  platform: "macos" as const,
  width: 1400,
  height: 900,
  colorScheme: "dark" as const,
  modules: { "termlevel/native": { "Runtime.previewMode": true } },
};

test("Settings -> Hosts manages remote hosts, persists them, and binds remote groups", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", options);
  let savedWorkspace: string;
  let savedSettings: string;
  try {
    await app.waitFor("id:sidebar-host-local");
    expect(app.shows("id:sidebar-hosts-summary")).toBe(false);

    await app.press("id:settings");
    await app.press("id:settings-hosts");
    await app.waitFor("id:hosts-settings");
    expect(app.shows("id:host-row-local")).toBe(true);
    const hostsBounds = app.layout("id:hosts-settings")!;
    const addHostBounds = app.layout("id:add-host")!;
    expect(addHostBounds.width).toBeGreaterThan(40);
    expect(addHostBounds.x + addHostBounds.width).toBeLessThanOrEqual(hostsBounds.x + hostsBounds.width + 1);

    // Reject invalid Host ID before saving.
    await app.press("id:add-host");
    await app.waitFor("id:host-form");
    await app.type("id:host-label-input", "Mac Studio");
    await app.type("id:host-target-input", "not-a-valid-host-id");
    await app.press("id:host-save");
    await app.waitFor("id:host-form-error");
    await app.press("id:host-cancel");

    // Reject invalid custom relay URL, then save valid remote host.
    await app.press("id:add-host");
    await app.waitFor("id:host-form");
    await app.type("id:host-label-input", "Mac Studio");
    await app.type("id:host-target-input", HOST_ID_A);
    await app.press("id:host-advanced-toggle");
    await app.waitFor("id:host-advanced-fields");
    await app.type("id:host-relay-input", "ftp://bad-relay.example");
    await app.press("id:host-save");
    await app.waitFor("id:host-form-error");
    await app.press("id:host-cancel");

    await app.press("id:add-host");
    await app.waitFor("id:host-form");
    await app.type("id:host-label-input", "Mac Studio");
    await app.type("id:host-target-input", HOST_ID_A);
    await app.press("id:host-icon-laptop");
    await app.press("id:host-auto-connect");
    await app.press("id:host-advanced-toggle");
    await app.waitFor("id:host-advanced-fields");
    await app.type("id:host-relay-input", "https://relay.example.com");
    await app.press("id:host-save");
    await app.waitFor("id:host-row-mac-studio");
    expect(app.shows(`text:${HOST_ID_A.slice(0, 12)}… · custom relay`)).toBe(true);
    await app.waitUntil(() => {
      const raw = app.storage().settings;
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed.hosts)
        && parsed.hosts.length === 1
        && parsed.hosts[0].id === "mac-studio"
        && parsed.hosts[0].kind === "remote"
        && parsed.hosts[0].target === HOST_ID_A
        && parsed.hosts[0].relayUrl === "https://relay.example.com"
        && parsed.hosts[0].icon === "laptop"
        && parsed.hosts[0].autoConnect === false;
    });
    // Toggle auto-connect back on directly from the host row card.
    await app.press("id:host-auto-connect-mac-studio");
    await app.waitUntil(() => {
      const raw = app.storage().settings;
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return parsed.hosts?.[0]?.autoConnect === true;
    });
    await app.press("label:Close settings");

    // Create a remote group targeting Mac Studio via unified GroupPathDialog.
    await app.press("id:new-group");
    await app.waitFor("id:new-group-path");
    await app.waitFor("id:group-path-input");
    expect(app.shows("id:group-path-browse")).toBe(false);
    await app.press("id:group-host-mac-studio");
    await app.waitFor("id:group-path-input");
    expect(app.shows("id:group-remote-browse")).toBe(false);
    await app.type("id:group-path-input", "~/work");
    await app.press("id:group-path-create");

    await app.waitFor("id:terminal-mac-studio::session-1");
    expect(app.shows("id:group-group-1")).toBe(true);
    expect(app.shows("id:group-host-badge-group-1")).toBe(false);
    expect(app.shows("id:sidebar-host-mac-studio")).toBe(true);
    expect(app.shows("id:sidebar-host-icon-local")).toBe(true);
    expect(app.shows("id:sidebar-host-icon-mac-studio")).toBe(true);
    expect(app.shows("id:sidebar-hosts-summary")).toBe(true);
    expect(app.shows("label:Finder unavailable for remote hosts")).toBe(true);

    // Switching hosts in the bottom HOSTS switcher isolates groups per host.
    await app.press("id:sidebar-host-select-local");
    expect(app.shows("id:group-group-1")).toBe(false);
    await app.press("id:sidebar-host-select-mac-studio");
    expect(app.shows("id:group-group-1")).toBe(true);

    // Collapsed sidebar switches the footer to clickable compact host icons.
    await app.press("id:toggle-sidebar");
    await app.waitFor("id:sidebar-hosts-collapsed");
    await app.waitFor("id:sidebar-host-collapsed-local");
    await app.waitFor("id:sidebar-host-collapsed-mac-studio");
    await app.press("id:toggle-sidebar");
    await app.waitFor("id:sidebar-host-mac-studio");

    await app.waitUntil(() => {
      const raw = app.storage().workspace;
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return parsed.groups?.some((g: { id: string; hostId?: string; cwd?: string }) =>
        g.id === "group-1" && g.hostId === "mac-studio" && g.cwd === "~/work",
      );
    });
    savedWorkspace = app.storage().workspace;
    savedSettings = app.storage().settings;
  } finally { app.dispose(); }

  // Restore persisted settings + workspace and verify remote hostId survives restart.
  const restored = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: { workspace: savedWorkspace, settings: savedSettings },
  });
  try {
    await restored.waitFor("id:terminal-mac-studio::session-1");
    expect(restored.shows("id:group-group-1")).toBe(true);
    expect(restored.shows("id:group-host-badge-group-1")).toBe(false);
    await restored.press("id:settings");
    await restored.press("id:settings-hosts");
    await restored.waitFor("id:host-row-mac-studio");
    await restored.press("id:host-remove-mac-studio");
    await restored.waitUntil(() => !restored.shows("id:host-row-mac-studio"));
    await restored.press("label:Close settings");
    expect(restored.shows("id:sidebar-host-mac-studio")).toBe(false);
  } finally { restored.dispose(); }
});

test("Sidebar HOSTS footer reflects live status and toggles manual connect / disconnect", async () => {
  type HostState = {
    id: string;
    label: string;
    kind: string;
    target: string;
    state: string;
    daemonVersion: string | null;
    daemonPid: number | null;
    sessionCount: number;
    capabilities: string[];
    error: string | null;
  };
  const liveHosts = new Map<string, HostState>([
    ["local", {
      id: "local",
      label: "This Mac",
      kind: "local",
      target: "local",
      state: "connected",
      daemonVersion: "0.1.0",
      daemonPid: 101,
      sessionCount: 2,
      capabilities: ["sessions"],
      error: null,
    }],
    ["mac-studio", {
      id: "mac-studio",
      label: "Mac Studio",
      kind: "remote",
      target: HOST_ID_A,
      state: "disconnected",
      daemonVersion: null,
      daemonPid: null,
      sessionCount: 0,
      capabilities: [],
      error: null,
    }],
    ["build-box", {
      id: "build-box",
      label: "Build Box",
      kind: "remote",
      target: HOST_ID_B,
      state: "error",
      daemonVersion: null,
      daemonPid: null,
      sessionCount: 0,
      capabilities: [],
      error: "Host unreachable",
    }],
  ]);
  const calls: string[] = [];

  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: {
      workspace: JSON.stringify({ version: 1 }),
      settings: JSON.stringify({
        version: 1,
        hosts: [
          { id: "mac-studio", label: "Mac Studio", kind: "remote", target: HOST_ID_A, relayUrl: null },
          { id: "build-box", label: "Build Box", kind: "remote", target: HOST_ID_B, relayUrl: null },
        ],
      }),
    },
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Hosts.list": () => Array.from(liveHosts.values()),
        "Hosts.upsert": () => {},
        "Hosts.remove": () => {},
        "Hosts.connect": async (id: string) => {
          calls.push(`connect:${id}`);
          const entry = liveHosts.get(id)!;
          entry.state = "connected";
          entry.daemonVersion = "0.1.2";
          entry.daemonPid = 4242;
          entry.sessionCount = id === "mac-studio" ? 3 : 1;
          entry.error = null;
          return { ...entry };
        },
        "Hosts.disconnect": (id: string) => {
          calls.push(`disconnect:${id}`);
          const entry = liveHosts.get(id)!;
          entry.state = "disconnected";
          entry.daemonVersion = null;
          entry.daemonPid = null;
          entry.sessionCount = 0;
          entry.error = null;
        },
      },
    },
  });

  try {
    await app.waitFor("id:sidebar-host-mac-studio");
    await app.waitFor("id:sidebar-host-build-box");
    expect(app.shows("text:1/3")).toBe(true);
    expect(app.shows("id:sidebar-host-action-local")).toBe(false);

    await app.press("id:sidebar-host-action-mac-studio");
    await app.waitUntil(() => app.shows("text:2/3"));
    expect(calls).toEqual(["connect:mac-studio"]);
    expect(app.shows("id:sidebar-host-count-mac-studio")).toBe(true);

    const cx = (id: string) => { const b = app.layout(id)!; return b.x + b.width / 2; };
    const dy = (child: string, row: string) => {
      const c = app.layout(child)!, r = app.layout(row)!;
      return (c.y + c.height / 2) - (r.y + r.height / 2);
    };
    const remoteCenterX = cx("id:sidebar-host-count-mac-studio");
    expect(Math.abs(cx("id:sidebar-host-count-local") - remoteCenterX)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(cx("id:sidebar-host-action-mac-studio") - remoteCenterX)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(cx("id:sidebar-hosts-manage") - remoteCenterX)).toBeLessThanOrEqual(0.5);
    const remoteOffsetY = dy("id:sidebar-host-count-mac-studio", "id:sidebar-host-mac-studio");
    expect(Math.abs(dy("id:sidebar-host-count-local", "id:sidebar-host-local") - remoteOffsetY)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(dy("id:sidebar-host-action-mac-studio", "id:sidebar-host-mac-studio") - remoteOffsetY)).toBeLessThanOrEqual(0.5);

    await app.press("id:sidebar-host-action-mac-studio");
    await app.waitUntil(() => app.shows("text:1/3"));
    expect(calls).toEqual(["connect:mac-studio", "disconnect:mac-studio"]);

    await app.press("id:sidebar-host-action-build-box");
    await app.waitUntil(() => app.shows("text:2/3"));
    expect(calls).toEqual(["connect:mac-studio", "disconnect:mac-studio", "connect:build-box"]);
  } finally { app.dispose(); }
});

test("Search Everywhere distinguishes remote host labels in terminals, output, and file headers", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: {
      workspace: JSON.stringify({
        version: 1,
        groups: [
          { id: "group-remote", title: "api", cwd: "~/remote/api", color: "blue", collapsed: false, hostId: "mac-studio" },
          { id: "group-local", title: "api", cwd: "~/local/api", color: "green", collapsed: false },
        ],
        tabs: [
          { id: "mac-studio::s1", title: "cargo", groupId: "group-remote", pinned: false, cwd: "~/remote/api", customTitle: true },
          { id: "s2", title: "zsh", groupId: "group-local", pinned: false, cwd: "~/local/api", customTitle: true },
        ],
        activeId: "mac-studio::s1",
        workspaceKey: "group-remote",
      }),
      settings: JSON.stringify({
        version: 1,
        hosts: [
          { id: "mac-studio", label: "Mac Studio", kind: "remote", target: HOST_ID_A, relayUrl: null },
        ],
      }),
    },
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Hosts.list": () => [
          { id: "local", label: "This Mac", kind: "local", target: "local", state: "connected", daemonVersion: "0.1.0", daemonPid: 1, sessionCount: 1, capabilities: [], error: null },
          { id: "mac-studio", label: "Mac Studio", kind: "remote", target: HOST_ID_A, state: "connected", daemonVersion: "0.1.0", daemonPid: 2, sessionCount: 1, capabilities: [], error: null },
        ],
        "Hosts.upsert": () => {},
        "Hosts.remove": () => {},
        "Search.queryPaths": async () => ({
          matches: [{ path: "src/server.rs", score: 700, ranges: [{ start: 4, end: 10 }], isDir: false }],
          scanned: 1, truncated: false, timedOut: false,
        }),
        "Search.startPathQuery": () => 1,
        "Search.awaitPathQuery": async () => ({
          matches: [{ path: "src/server.rs", score: 700, ranges: [{ start: 4, end: 10 }], isDir: false }],
          scanned: 1, truncated: false, timedOut: false,
        }),
        "Search.cancelPathQuery": () => {},
        "Search.query": async () => ({
          matches: [{ path: "src/server.rs", line: 12, column: 1, text: "fn server() {}", ranges: [{ start: 3, end: 9 }] }],
          files: 1, truncated: false, timedOut: false,
        }),
        "Search.startStream": () => 1,
        "Search.nextStreamChunk": async () => ({
          matches: [{ path: "src/server.rs", line: 12, column: 1, text: "fn server() {}", ranges: [{ start: 3, end: 9 }] }],
          done: true, files: 1, truncated: false, timedOut: false,
        }),
        "Search.cancelStream": () => {},
        "OutputSearch.query": async (ids: string[]) => ({
          matches: ids
            .filter((id) => id.startsWith("mac-studio::"))
            .map((sessionId) => ({ id: "out-remote-1", sessionId, text: "server listening on :8080", ranges: [{ start: 0, end: 6 }] })),
          partial: false,
        }),
        "OutputSearch.cancel": () => {},
        "OutputSearch.cancelHost": () => {},
      },
    },
  });

  try {
    await app.waitFor("id:group-group-remote");
    expect(app.shows("id:group-group-local")).toBe(false);
    await app.press("id:sidebar-host-select-local");
    await app.waitFor("id:group-group-local");
    expect(app.shows("id:group-group-remote")).toBe(false);
    await app.press("id:sidebar-host-select-mac-studio");
    await app.waitFor("id:group-group-remote");
    await app.press("id:search-files");
    await app.waitFor("id:search-panel");

    await app.waitFor("id:search-host-tabs");
    await app.waitFor("id:search-host-mac-studio");
    await app.waitFor("id:search-host-local");

    await app.waitFor("text:api · Mac Studio");

    await app.type("id:search-files-query", "server");
    await app.waitFor("text:Files & folders · api · Mac Studio");
    await app.waitFor("text:Text · api · Mac Studio");
    await app.waitFor("id:search-output-out-remote-1");
    expect(app.texts()).toContain("· api · Mac Studio");

    await app.press("id:search-host-local");
    await app.waitFor("text:Files & folders · api");
    await app.press("id:search-close");
    await app.waitUntil(() => !app.shows("id:search-panel"));
    await app.press("id:search-files");
    await app.waitFor("id:search-panel");
    await app.press("id:search-host-local");
    await app.waitFor("id:search-panel >> text:zsh");
    expect(app.shows("id:search-panel >> text:cargo")).toBe(false);

    await app.press("id:search-host-mac-studio");
    await app.type("id:search-files-query", "Mac Studio");
    await app.waitFor("id:search-panel >> text:cargo");
    expect(app.shows("id:search-panel >> text:zsh")).toBe(false);
    expect(app.texts().some((t) => t.includes("1 terminal") && t.includes("api · Mac Studio"))).toBe(true);
  } finally { app.dispose(); }
});

test("Remote host UX parses pairing tickets, passes directAddrs/pairToken without persisting tokens, and surfaces peer_unauthorized recovery", async () => {
  const upserts: Array<Record<string, unknown>> = [];
  const liveHosts = new Map<string, Record<string, unknown>>([
    ["local", {
      id: "local", label: "This Mac", kind: "local", target: "local",
      state: "connected", daemonVersion: "0.1.0", daemonPid: 1, sessionCount: 0,
      capabilities: ["workspace"], error: null, errorCode: null, errorDetail: null, connectStage: null,
    }],
  ]);

  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Hosts.list": () => Array.from(liveHosts.values()),
        "Hosts.watchOpen": 0,
        "Hosts.clientId": () => CLIENT_ID,
        "Hosts.upsert": (spec: Record<string, unknown>) => {
          upserts.push(spec);
          liveHosts.set(String(spec.id), {
            id: spec.id, label: spec.label, kind: "remote", target: spec.target,
            state: "disconnected", daemonVersion: null, daemonPid: null, sessionCount: 0,
            capabilities: [], error: null, errorCode: null, errorDetail: null, connectStage: null,
          });
        },
        "Hosts.remove": (id: string) => { liveHosts.delete(id); },
        "Hosts.probe": async (spec: Record<string, unknown>) => ({
          id: spec.id, label: spec.label, kind: "remote", target: spec.target,
          state: "error", daemonVersion: null, daemonPid: null, sessionCount: 0,
          capabilities: [],
          error: `Client ${CLIENT_ID} is not authorized on this host.`,
          errorCode: "peer_unauthorized",
          errorDetail: `Run termleveld service allow ${CLIENT_ID}`,
          connectStage: null,
        }),
        "Hosts.connect": async (id: string) => {
          const entry = liveHosts.get(id)!;
          entry.state = "connected";
          entry.daemonVersion = "0.2.0";
          entry.daemonPid = 99;
          entry.error = null;
          entry.errorCode = null;
          return { ...entry };
        },
      },
    },
  });

  try {
    await app.press("id:sidebar-hosts-manage");
    await app.waitFor("id:hosts-settings");
    await app.press("id:add-host");
    await app.waitFor("id:host-form");
    await app.waitFor("id:copy-client-id");

    // Probing a bare unauthorized Host ID shows the allow-command recovery button.
    await app.type("id:host-target-input", HOST_ID_B);
    await app.press("id:host-test");
    await app.waitFor("text:Copy allow command");
    await app.press("id:host-cancel");

    // Pasting a pairing ticket auto-fills label, passes directAddrs/pairToken, and never persists pairToken.
    const token = "0123456789abcdef0123456789abcdef";
    const ticket = encodeTicket({
      id: HOST_ID_A,
      addrs: ["192.168.64.2:45381"],
      token,
      label: "Linux Dev",
    });
    await app.press("id:add-host");
    await app.waitFor("id:host-form");
    await app.type("id:host-target-input", ticket);
    await app.waitFor("id:host-ticket-badge");
    expect(app.shows("text:Pairing ticket detected (direct + relay). Ready to connect.")).toBe(true);
    await app.press("id:host-save-connect");
    await app.waitFor("id:host-row-linux-dev");

    const pairedUpsert = upserts.find((u) => u.id === "linux-dev" && u.pairToken === token);
    expect(pairedUpsert).toBeDefined();
    expect(pairedUpsert?.directAddrs).toEqual(["192.168.64.2:45381"]);

    await app.waitUntil(() => {
      const raw = app.storage().settings;
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return parsed.hosts?.[0]?.id === "linux-dev"
        && parsed.hosts?.[0]?.target === HOST_ID_A
        && !raw.includes(token);
    });
  } finally { app.dispose(); }
});
