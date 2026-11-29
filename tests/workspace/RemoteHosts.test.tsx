import { expect, open, test } from "nsh/test";

const options = {
  platform: "macos" as const,
  width: 1400,
  height: 900,
  colorScheme: "dark" as const,
  modules: { "termlevel/native": { "Runtime.previewMode": true } },
};

test("Settings -> Hosts manages SSH hosts, persists them, and binds remote groups", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", options);
  let savedWorkspace: string;
  let savedSettings: string;
  try {
    // Persistent HOSTS footer shows This Mac even before any remote host is configured.
    await app.waitFor("id:sidebar-host-local");
    expect(app.shows("id:sidebar-hosts-summary")).toBe(false);

    await app.press("id:settings");
    await app.press("id:settings-hosts");
    await app.waitFor("id:hosts-settings");
    expect(app.shows("id:host-row-local")).toBe(true);

    // Reject invalid SSH destination before saving.
    await app.press("id:add-ssh-host");
    await app.waitFor("id:host-form");
    await app.type("id:host-label-input", "Mac Studio");
    await app.type("id:host-target-input", "-oBadFlag");
    await app.press("id:host-save");
    await app.waitFor("id:host-form-error");
    await app.press("id:host-cancel");

    // Reject invalid SSH port, then save valid SSH host.
    await app.press("id:add-ssh-host");
    await app.waitFor("id:host-form");
    await app.type("id:host-label-input", "Mac Studio");
    await app.type("id:host-target-input", "alice@192.168.1.20");
    await app.press("id:host-advanced-toggle");
    await app.waitFor("id:host-advanced-fields");
    await app.type("id:host-port-input", "99999");
    await app.press("id:host-save");
    await app.waitFor("id:host-form-error");
    await app.press("id:host-cancel");

    await app.press("id:add-ssh-host");
    await app.waitFor("id:host-form");
    await app.type("id:host-label-input", "Mac Studio");
    await app.type("id:host-target-input", "alice@192.168.1.20");
    await app.press("id:host-icon-laptop");
    await app.press("id:host-advanced-toggle");
    await app.waitFor("id:host-advanced-fields");
    await app.type("id:host-port-input", "2222");
    await app.type("id:host-bin-input", "/opt/homebrew/bin/termleveld");
    await app.press("id:host-save");
    await app.waitFor("id:host-row-mac-studio");
    expect(app.shows("text:ssh alice@192.168.1.20:2222")).toBe(true);
    await app.waitUntil(() => {
      const raw = app.storage().settings;
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed.hosts)
        && parsed.hosts.length === 1
        && parsed.hosts[0].id === "mac-studio"
        && parsed.hosts[0].icon === "laptop";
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
    expect(app.shows("id:host-section-mac-studio >> id:group-group-1")).toBe(true);
    expect(app.shows("id:group-host-badge-group-1")).toBe(false);
    expect(app.shows("id:sidebar-host-mac-studio")).toBe(true);
    expect(app.shows("id:sidebar-host-icon-local")).toBe(true);
    expect(app.shows("id:sidebar-host-icon-mac-studio")).toBe(true);
    expect(app.shows("id:sidebar-hosts-summary")).toBe(true);
    expect(app.shows("label:Finder unavailable for remote hosts")).toBe(true);

    // Collapsing a host section hides its groups and toggling restores them.
    await app.press("id:sidebar-host-toggle-mac-studio");
    expect(app.shows("id:group-group-1")).toBe(false);
    await app.press("id:sidebar-host-toggle-mac-studio");
    expect(app.shows("id:group-group-1")).toBe(true);

    // Collapsed sidebar renders compact per-host section icons.
    await app.press("id:toggle-sidebar");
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
    expect(restored.shows("id:host-section-mac-studio >> id:group-group-1")).toBe(true);
    expect(restored.shows("id:group-host-badge-group-1")).toBe(false);
    await restored.press("id:settings");
    await restored.press("id:settings-hosts");
    await restored.waitFor("id:host-row-mac-studio");
    await restored.press("id:host-remove-mac-studio");
    await restored.waitUntil(() => !restored.shows("id:host-row-mac-studio"));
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
      kind: "ssh",
      target: "alice@192.168.1.20",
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
      kind: "ssh",
      target: "ci@10.0.0.8",
      state: "error",
      daemonVersion: null,
      daemonPid: null,
      sessionCount: 0,
      capabilities: [],
      error: "Connection refused",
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
          { id: "mac-studio", label: "Mac Studio", kind: "ssh", target: "alice@192.168.1.20", port: null, remoteBin: null, socket: null },
          { id: "build-box", label: "Build Box", kind: "ssh", target: "ci@10.0.0.8", port: null, remoteBin: null, socket: null },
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

    // Connect a disconnected remote host directly from the sidebar footer.
    await app.press("id:sidebar-host-action-mac-studio");
    await app.waitUntil(() => app.shows("text:2/3"));
    expect(calls).toEqual(["connect:mac-studio"]);
    expect(app.shows("id:sidebar-host-count-mac-studio")).toBe(true);

    // Local count, remote count, and hover disconnect action share the same right-slot center.
    const localRow = app.layout("id:sidebar-host-local")!;
    const remoteRow = app.layout("id:sidebar-host-mac-studio")!;
    const localCount = app.layout("id:sidebar-host-count-local")!;
    const remoteCount = app.layout("id:sidebar-host-count-mac-studio")!;
    const remoteAction = app.layout("id:sidebar-host-action-mac-studio")!;
    const manageButton = app.layout("id:sidebar-hosts-manage")!;
    const localCenterX = localCount.x + localCount.width / 2;
    const remoteCenterX = remoteCount.x + remoteCount.width / 2;
    const actionCenterX = remoteAction.x + remoteAction.width / 2;
    const manageCenterX = manageButton.x + manageButton.width / 2;
    expect(Math.abs(localCenterX - remoteCenterX)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(actionCenterX - remoteCenterX)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(manageCenterX - remoteCenterX)).toBeLessThanOrEqual(0.5);
    const localOffsetY = (localCount.y + localCount.height / 2) - (localRow.y + localRow.height / 2);
    const remoteOffsetY = (remoteCount.y + remoteCount.height / 2) - (remoteRow.y + remoteRow.height / 2);
    const actionOffsetY = (remoteAction.y + remoteAction.height / 2) - (remoteRow.y + remoteRow.height / 2);
    expect(Math.abs(localOffsetY - remoteOffsetY)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(actionOffsetY - remoteOffsetY)).toBeLessThanOrEqual(0.5);

    // Disconnect the connected remote host from the sidebar footer.
    await app.press("id:sidebar-host-action-mac-studio");
    await app.waitUntil(() => app.shows("text:1/3"));
    expect(calls).toEqual(["connect:mac-studio", "disconnect:mac-studio"]);

    // Reconnect a remote host currently in error state.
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
          { id: "mac-studio", label: "Mac Studio", kind: "ssh", target: "alice@192.168.1.20", port: null, remoteBin: null, socket: null },
        ],
      }),
    },
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Hosts.list": () => [
          { id: "local", label: "This Mac", kind: "local", target: "local", state: "connected", daemonVersion: "0.1.0", daemonPid: 1, sessionCount: 1, capabilities: [], error: null },
          { id: "mac-studio", label: "Mac Studio", kind: "ssh", target: "alice@192.168.1.20", state: "connected", daemonVersion: "0.1.0", daemonPid: 2, sessionCount: 1, capabilities: [], error: null },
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
    await app.waitFor("id:host-section-mac-studio >> id:group-group-remote");
    expect(app.shows("id:host-section-local >> id:group-group-local")).toBe(true);
    expect(app.shows("id:group-host-badge-group-remote")).toBe(false);
    expect(app.shows("id:group-host-badge-group-local")).toBe(false);
    await app.press("id:search-files");
    await app.waitFor("id:search-panel");

    // Host tabs appear and default to the active group's remote host (Mac Studio).
    await app.waitFor("id:search-host-tabs");
    await app.waitFor("id:search-host-mac-studio");
    await app.waitFor("id:search-host-local");

    // Empty query shows remote terminal with "<group> · <host>".
    await app.waitFor("text:api · Mac Studio");

    // Querying file/output shows remote host label on headers, status, and output row.
    await app.type("id:search-files-query", "server");
    await app.waitFor("text:Files & folders · api · Mac Studio");
    await app.waitFor("text:Text · api · Mac Studio");
    await app.waitFor("id:search-output-out-remote-1");
    expect(app.texts()).toContain("· api · Mac Studio");

    // Switching Host Tab to This Mac switches headers to the local group and isolates local terminals.
    await app.press("id:search-host-local");
    await app.waitFor("text:Files & folders · api");
    await app.press("id:search-close");
    await app.waitUntil(() => !app.shows("id:search-panel"));
    await app.press("id:search-files");
    await app.waitFor("id:search-panel");
    await app.press("id:search-host-local");
    await app.waitFor("id:search-panel >> text:zsh");
    expect(app.shows("id:search-panel >> text:cargo")).toBe(false);

    // Switching back to Mac Studio restores remote terminal scope.
    await app.press("id:search-host-mac-studio");
    await app.type("id:search-files-query", "Mac Studio");
    await app.waitFor("id:search-panel >> text:cargo");
    expect(app.shows("id:search-panel >> text:zsh")).toBe(false);
    expect(app.texts().some((t) => t.includes("1 terminal") && t.includes("api · Mac Studio"))).toBe(true);
  } finally { app.dispose(); }
});

test("SSH host UX supports ~/.ssh/config import, pasted ssh commands, interactive SshAuthDialog, and structured errors", async () => {
  type Prompt = {
    id: string;
    hostId: string;
    hostLabel: string;
    target: string;
    kind: string;
    prompt: string;
    fingerprint: string | null;
    keyType: string | null;
    keyPath: string | null;
    attempt: number;
  };
  const promptQueue: Prompt[] = [];
  const replies: Array<{ id: string; accepted: boolean; response: string | null }> = [];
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
        "Hosts.upsert": (spec: { id: string; label: string; target: string }) => {
          liveHosts.set(spec.id, {
            id: spec.id, label: spec.label, kind: "ssh", target: spec.target,
            state: "disconnected", daemonVersion: null, daemonPid: null, sessionCount: 0,
            capabilities: [], error: null, errorCode: null, errorDetail: null, connectStage: null,
          });
        },
        "Hosts.remove": (id: string) => { liveHosts.delete(id); },
        "Hosts.discoverSshConfig": () => [
          { alias: "mbp-lan", hostname: "macbookpro.lan", user: "alice", port: null },
        ],
        "Hosts.pendingAuthPrompt": () => promptQueue[0] ?? null,
        "Hosts.respondAuthPrompt": (id: string, accepted: boolean, response: string | null) => {
          replies.push({ id, accepted, response });
          if (promptQueue[0]?.id === id) promptQueue.shift();
          return true;
        },
        "Hosts.probe": async (spec: { id: string; label: string; target: string }) => ({
          id: spec.id, label: spec.label, kind: "ssh", target: spec.target,
          state: "error", daemonVersion: null, daemonPid: null, sessionCount: 0,
          capabilities: [],
          error: `SSH connected to ${spec.target}, but termleveld was not found.`,
          errorCode: "daemon_not_found",
          errorDetail: "Searched PATH, /Applications/Termlevel.app, ~/Applications/Termlevel.app.",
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
    // Open Settings -> Hosts via the sidebar HOSTS quick-manage button.
    await app.press("id:sidebar-hosts-manage");
    await app.waitFor("id:hosts-settings");
    await app.press("id:add-ssh-host");
    await app.waitFor("id:ssh-config-suggestions");

    // Pick a ~/.ssh/config alias and verify probe renders structured daemon_not_found error.
    await app.press("id:ssh-config-pick-mbp-lan");
    await app.press("id:host-test");
    await app.waitFor("text:Set binary path");
    await app.press("text:Set binary path");
    await app.waitFor("id:host-advanced-fields");
    await app.press("id:host-cancel");

    // Paste a full `ssh -p 2222 user@host` command and save + connect.
    await app.press("id:add-ssh-host");
    await app.waitFor("id:host-form");
    await app.type("id:host-target-input", "ssh -p 2222 alice@macbookpro.lan");
    await app.press("id:host-save-connect");
    await app.waitFor("id:host-row-macbookpro-lan");
    expect(app.shows("text:ssh alice@macbookpro.lan:2222")).toBe(true);

    // Trigger host_key followed by password prompt via SshAuthDialog.
    promptQueue.push(
      {
        id: "p-hostkey", hostId: "macbookpro-lan", hostLabel: "macbookpro.lan",
        target: "alice@macbookpro.lan:2222", kind: "host_key",
        prompt: "Are you sure you want to continue connecting (yes/no/[fingerprint])?",
        fingerprint: "SHA256:testfingerprint123", keyType: "ED25519", keyPath: null, attempt: 1,
      },
      {
        id: "p-pass", hostId: "macbookpro-lan", hostLabel: "macbookpro.lan",
        target: "alice@macbookpro.lan:2222", kind: "password",
        prompt: "(alice@macbookpro.lan) Password:",
        fingerprint: null, keyType: null, keyPath: null, attempt: 2,
      },
    );

    await app.waitFor("id:ssh-auth-dialog");
    await app.waitFor("id:ssh-auth-fingerprint");
    expect(app.shows("text:SHA256:testfingerprint123")).toBe(true);
    await app.press("id:ssh-auth-confirm");

    await app.waitFor("id:ssh-auth-input");
    expect(app.shows("id:ssh-auth-retry-note")).toBe(true);
    await app.type("id:ssh-auth-input", "hunter2");
    await app.press("id:ssh-auth-submit");
    await app.waitUntil(() => !app.shows("id:ssh-auth-dialog"));

    expect(replies).toEqual([
      { id: "p-hostkey", accepted: true, response: "yes" },
      { id: "p-pass", accepted: true, response: "hunter2" },
    ]);
  } finally { app.dispose(); }
});
