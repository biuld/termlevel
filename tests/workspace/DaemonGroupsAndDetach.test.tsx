import { expect, open, test } from "nsh/test";
import { createWorkspace } from "../../ui/workspace/state";

const baseOptions = {
  platform: "macos" as const,
  width: 1400,
  height: 900,
  colorScheme: "dark" as const,
};

test("New group lists authoritative remote daemon groups/sessions and supports Attach, Detach, and Close", async () => {
  const remoteGroups = new Map<string, { id: string; title: string; cwd: string; color: string }>([
    ["rg-api", { id: "rg-api", title: "Remote API", cwd: "~/work/api", color: "blue" }],
  ]);
  const remoteSessions = new Map<string, {
    id: string;
    cwd: string;
    currentCwd: string | null;
    title: string;
    state: string;
    groupId: string | null;
  }>([
    ["mac-studio::rs-1", { id: "mac-studio::rs-1", cwd: "~/work/api", currentCwd: "~/work/api/src", title: "cargo watch", state: "running", groupId: "rg-api" }],
    ["mac-studio::rs-2", { id: "mac-studio::rs-2", cwd: "~/work/api", currentCwd: "~/work/api", title: "psql", state: "running", groupId: "rg-api" }],
    ["mac-studio::rs-loose", { id: "mac-studio::rs-loose", cwd: "~/scratch", currentCwd: "~/scratch", title: "htop", state: "running", groupId: null }],
  ]);
  const calls: string[] = [];

  const app = await open("./fixtures/DaemonGroupsFixture.tsx", {
    ...baseOptions,
    storage: {
      workspace: JSON.stringify({ version: 1 }),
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
          { id: "mac-studio", label: "Mac Studio", kind: "remote", target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", state: "connected", daemonVersion: "0.1.0", daemonPid: 4242, sessionCount: remoteSessions.size, capabilities: ["sessions", "workspace"], error: null },
        ],
        "Hosts.upsert": () => {},
        "Hosts.remove": () => {},
        "Sessions.list": [],
        "Sessions.listGroups": [],
        "Sessions.acknowledge": () => {},
        "Sessions.setClipboardRead": () => {},
        "Sessions.setScrollback": () => {},
        "Sessions.shutdown": () => {},
        "Sessions.settled": () => true,
        "Sessions.open": (options: { cwd: string; hostId?: string | null; groupId?: string | null }) => {
          calls.push(`open:${options.hostId ?? "local"}:${options.cwd}:${options.groupId ?? ""}`);
          return { id: `${options.hostId ?? "local"}::opened-1`, cwd: options.cwd, title: "zsh", state: "running", groupId: options.groupId ?? null };
        },
        "Sessions.listHostWorkspace": async (hostId: string) => {
          if (hostId !== "mac-studio") {
            return { hostId, connected: true, groups: [], sessions: [] };
          }
          return {
            hostId,
            connected: true,
            groups: Array.from(remoteGroups.values()),
            sessions: Array.from(remoteSessions.values()),
          };
        },
        "Sessions.upsertGroup": (hostId: string | null, group: { id: string; title: string; cwd: string; color: string }) => {
          calls.push(`upsertGroup:${hostId ?? "local"}:${group.id}:${group.title}:${group.color}`);
          if (hostId === "mac-studio") {
            remoteGroups.set(group.id, group);
          }
        },
        "Sessions.removeGroup": (hostId: string | null, groupId: string) => {
          calls.push(`removeGroup:${hostId ?? "local"}:${groupId}`);
          if (hostId === "mac-studio") {
            remoteGroups.delete(groupId);
            for (const s of remoteSessions.values()) {
              if (s.groupId === groupId) s.groupId = null;
            }
          }
        },
        "Sessions.setGroup": (sessionId: string, groupId: string | null) => {
          calls.push(`setGroup:${sessionId}:${groupId ?? ""}`);
          const entry = remoteSessions.get(sessionId);
          if (entry) entry.groupId = groupId;
        },
        "Sessions.detach": (id: string) => {
          calls.push(`detach:${id}`);
        },
        "Sessions.close": (id: string) => {
          calls.push(`close:${id}`);
          remoteSessions.delete(id);
        },
      },
    },
  });

  try {
    // Open New group and select Mac Studio -> authoritative daemon groups & ungrouped sessions appear.
    await app.press("id:new-group");
    await app.waitFor("id:new-group-path");
    await app.press("id:group-host-mac-studio");
    await app.waitFor("id:remote-group-rg-api");
    expect(app.shows("text:Remote API")).toBe(true);
    expect(app.shows("text:2 sessions")).toBe(true);
    expect(app.shows("id:remote-session-mac-studio::rs-loose")).toBe(true);

    // Attach the remote group directly without spawning new shells.
    await app.press("id:attach-remote-group-rg-api");
    await app.waitFor("id:tab-mac-studio::rs-1");
    expect(app.shows("id:tab-mac-studio::rs-2")).toBe(true);
    expect(app.shows("text:Remote API")).toBe(true);
    expect(calls.filter((c) => c.startsWith("open:"))).toEqual([]);

    // Detach one tab from the sidebar -> calls Sessions.detach, NOT Sessions.close.
    await app.press("id:detach-mac-studio::rs-1");
    await app.waitUntil(() => !app.shows("id:tab-mac-studio::rs-1"));
    expect(calls).toContain("detach:mac-studio::rs-1");
    expect(calls).not.toContain("close:mac-studio::rs-1");
    expect(remoteSessions.has("mac-studio::rs-1")).toBe(true);

    // Detach the entire group via GroupEditor -> keeps daemon group & remaining session alive.
    await app.rightClick("id:group-group-1");
    await app.waitFor("id:group-editor-detach");
    await app.press("id:group-editor-detach");
    await app.waitUntil(() => !app.shows("id:group-group-1"));
    expect(calls).toContain("detach:mac-studio::rs-2");
    expect(calls).not.toContain("close:mac-studio::rs-2");
    expect(calls.filter((c) => c.startsWith("removeGroup:"))).toEqual([]);
    expect(remoteGroups.has("rg-api")).toBe(true);

    // Re-attach the still-alive remote group, then explicitly Delete it -> closes sessions & removes daemon group.
    await app.press("id:new-group");
    await app.waitFor("id:new-group-path");
    await app.press("id:group-host-mac-studio");
    await app.waitFor("id:attach-remote-group-rg-api");
    await app.press("id:attach-remote-group-rg-api");
    await app.waitFor("id:tab-mac-studio::rs-1");

    await app.rightClick("text:Remote API");
    await app.waitFor("id:group-editor-delete");
    await app.press("id:group-editor-delete");
    await app.waitFor("id:confirm-detach-group");
    await app.press("id:confirm-close-group");
    await app.waitUntil(() => !app.shows("text:Remote API"));
    expect(calls).toContain("close:mac-studio::rs-1");
    expect(calls).toContain("close:mac-studio::rs-2");
    expect(calls).toContain("removeGroup:mac-studio:rg-api");
    expect(remoteGroups.has("rg-api")).toBe(false);

    // Attach an ungrouped remote session on demand.
    await app.press("id:new-group");
    await app.waitFor("id:new-group-path");
    await app.press("id:group-host-mac-studio");
    await app.waitFor("id:attach-remote-session-mac-studio::rs-loose");
    await app.press("id:attach-remote-session-mac-studio::rs-loose");
    await app.waitFor("id:tab-mac-studio::rs-loose");
    expect(app.shows("id:detach-mac-studio::rs-loose")).toBe(true);
    expect(calls.filter((c) => c.startsWith("open:"))).toEqual([]);
  } finally {
    app.dispose();
  }
});

test("Local sessions and groups hide per-item Detach controls", async () => {
  const app = await open("./fixtures/DaemonGroupsFixture.tsx", {
    ...baseOptions,
    storage: {
      workspace: JSON.stringify({
        version: 1,
        groups: [
          { id: "group-1", title: "termlevel", cwd: "~/Projects/termlevel", color: "green", collapsed: false },
        ],
        tabs: [
          { id: "local-1", title: "zsh", cwd: "~/Projects/termlevel", groupId: "group-1", pinned: false },
          { id: "local-2", title: "Home", cwd: "~", groupId: null, pinned: false },
        ],
        activeTabId: "local-1",
      }),
      settings: JSON.stringify({ version: 1 }),
    },
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Hosts.list": () => [
          { id: "local", label: "This Mac", kind: "local", target: "local", state: "connected", daemonVersion: "0.1.0", daemonPid: 101, sessionCount: 2, capabilities: ["sessions"], error: null },
        ],
        "Hosts.upsert": () => {},
        "Hosts.remove": () => {},
        "Sessions.list": [
          { id: "local-1", cwd: "~/Projects/termlevel", title: "zsh", state: "running", groupId: "group-1" },
          { id: "local-2", cwd: "~", title: "Home", state: "running", groupId: null },
        ],
        "Sessions.listGroups": [
          { id: "group-1", title: "termlevel", cwd: "~/Projects/termlevel", color: "green" },
        ],
        "Sessions.acknowledge": () => {},
        "Sessions.setClipboardRead": () => {},
        "Sessions.setScrollback": () => {},
        "Sessions.shutdown": () => {},
        "Sessions.settled": () => true,
        "Sessions.upsertGroup": () => {},
        "Sessions.removeGroup": () => {},
        "Sessions.setGroup": () => {},
        "Sessions.detach": () => {},
        "Sessions.close": () => {},
      },
    },
  });

  try {
    await app.waitFor("id:tab-local-1");
    expect(app.shows("id:close-local-1")).toBe(true);
    expect(app.shows("id:detach-local-1")).toBe(false);
    expect(app.shows("id:close-local-2")).toBe(true);
    expect(app.shows("id:detach-local-2")).toBe(false);

    await app.rightClick("id:group-group-1");
    await app.waitFor("id:group-editor");
    expect(app.shows("id:group-editor-detach")).toBe(false);
    expect(app.shows("id:group-editor-delete")).toBe(true);

    await app.press("id:group-editor-delete");
    await app.waitFor("id:confirm-close-group");
    expect(app.shows("id:confirm-detach-group")).toBe(false);
  } finally {
    app.dispose();
  }
});

test("closeRemoved removes an externally closed tab locally without re-sending close or detach", () => {
  const calls: string[] = [];
  const store = createWorkspace({
    cwd: "~",
    list: () => [
      { id: "mac-studio::rs-1", cwd: "~/api", title: "api", state: "running", groupId: "rg-api" },
      { id: "mac-studio::rs-2", cwd: "~/api", title: "worker", state: "running", groupId: "rg-api" },
    ],
    open: (cwd) => ({ id: "unexpected", cwd, title: "zsh", state: "running" }),
    close: (id) => { calls.push(`close:${id}`); },
    detach: (id) => { calls.push(`detach:${id}`); },
    listGroups: () => [],
    upsertGroup: () => {},
    removeGroup: () => {},
    setSessionGroup: () => {},
  }, {
    snapshot: {
      version: 1,
      groups: [
        { id: "group-1", title: "Remote API", cwd: "~/api", color: "blue", collapsed: false, hostId: "mac-studio", remoteGroupId: "rg-api" },
      ],
      tabs: [
        { id: "mac-studio::rs-1", title: "api", cwd: "~/api", groupId: "group-1", pinned: false, customTitle: false },
        { id: "mac-studio::rs-2", title: "worker", cwd: "~/api", groupId: "group-1", pinned: false, customTitle: false },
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

  expect(store.tabs().map((t) => t.id)).toEqual(["mac-studio::rs-1", "mac-studio::rs-2"]);
  store.closeRemoved("mac-studio::rs-1");
  expect(store.tabs().map((t) => t.id)).toEqual(["mac-studio::rs-2"]);
  expect(store.activeId()).toBe("mac-studio::rs-2");
  expect(calls).toEqual([]);
});
