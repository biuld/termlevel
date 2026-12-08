import { expect, open, test } from "nsh/test";

const baseOptions = {
  platform: "macos" as const,
  width: 1400,
  height: 900,
  colorScheme: "dark" as const,
};

test("GroupPathDialog unifies local and remote path input with live smart matching, Tab completion, and listing cache", async () => {
  const localFs: Record<string, Array<{ name: string; kind: string; hidden: boolean }>> = {
    "/Users/localdev": [
      { name: ".config", kind: "directory", hidden: true },
      { name: "Projects", kind: "directory", hidden: false },
      { name: "Documents", kind: "directory", hidden: false },
      { name: "notes.md", kind: "file", hidden: false },
    ],
    "/Users/localdev/Projects": [
      { name: "termlevel", kind: "directory", hidden: false },
      { name: "toolbox", kind: "directory", hidden: false },
    ],
    "/Users/localdev/.config": [
      { name: "nvim", kind: "directory", hidden: false },
    ],
  };
  const remoteFs: Record<string, Array<{ name: string; kind: string; hidden: boolean }>> = {
    "/home/alice": [
      { name: "services", kind: "directory", hidden: false },
      { name: ".ssh", kind: "directory", hidden: true },
    ],
    "/home/alice/services": [
      { name: "billing-api", kind: "directory", hidden: false },
      { name: "auth-gateway", kind: "directory", hidden: false },
    ],
  };

  const listCalls: string[] = [];
  const openCalls: Array<{ cwd: string; hostId: string | null }> = [];

  const app = await open("./fixtures/DaemonGroupsFixture.tsx", {
    ...baseOptions,
    storage: {
      workspace: JSON.stringify({ version: 1 }),
      settings: JSON.stringify({
        version: 1,
        hosts: [
          { id: "prod", label: "Prod Box", kind: "remote", target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", relayUrl: null },
        ],
      }),
    },
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Runtime.home": "/Users/localdev",
        "Hosts.list": () => [
          { id: "local", label: "This Mac", kind: "local", target: "local", state: "connected", daemonVersion: "0.1.0", daemonPid: 101, sessionCount: 0, capabilities: ["sessions", "workspace"], error: null },
          { id: "prod", label: "Prod Box", kind: "remote", target: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", state: "connected", daemonVersion: "0.1.0", daemonPid: 202, sessionCount: 0, capabilities: ["sessions", "workspace"], error: null },
        ],
        "Hosts.homeDir": (hostId: string | null) => (!hostId || hostId === "local" ? "/Users/localdev" : "/home/alice"),
        "Hosts.upsert": () => {},
        "Hosts.remove": () => {},
        "Files.homeDir": async (hostId: string | null) => (!hostId || hostId === "local" ? "/Users/localdev" : "/home/alice"),
        "Files.listAbsolute": async (path: string, hostId: string | null) => {
          const host = hostId ?? "local";
          listCalls.push(`${host}:${path}`);
          const table = host === "local" ? localFs : remoteFs;
          const entries = table[path];
          if (!entries) return { entries: [], truncated: false, unreadable: "The folder is unavailable." };
          return { entries, truncated: false, unreadable: null };
        },
        "Sessions.list": [],
        "Sessions.listGroups": [],
        "Sessions.listHostWorkspace": async (hostId: string) => ({
          hostId,
          connected: true,
          groups: [],
          sessions: [],
        }),
        "Sessions.acknowledge": () => {},
        "Sessions.setClipboardRead": () => {},
        "Sessions.setScrollback": () => {},
        "Sessions.shutdown": () => {},
        "Sessions.settled": () => true,
        "Sessions.upsertGroup": () => {},
        "Sessions.removeGroup": () => {},
        "Sessions.setGroup": () => {},
        "Sessions.open": (opts: { cwd: string; hostId?: string | null; groupId?: string | null }) => {
          openCalls.push({ cwd: opts.cwd, hostId: opts.hostId ?? null });
          const prefix = opts.hostId && opts.hostId !== "local" ? `${opts.hostId}::` : "";
          return { id: `${prefix}s-${openCalls.length}`, cwd: opts.cwd, title: "zsh", state: "running", groupId: opts.groupId ?? null };
        },
      },
    },
  });

  try {
    // 1. Local smart matching: empty shows Home + home folders, typing ~/pr matches ~/Projects, Tab drills in!
    await app.waitFor("id:new-group");
    await app.press("id:new-group");
    await app.waitFor("id:new-group-path");
    await app.waitFor("id:group-path-input");
    await app.waitFor("text:~/Projects");

    // Typing incremental prefix hits the directory cache (no extra RPC for /Users/localdev).
    const beforeLocalType = listCalls.filter((c) => c === "local:/Users/localdev").length;
    await app.type("id:group-path-input", "~/pr");
    await app.waitFor("id:group-path-0 >> text:~/Projects");
    expect(listCalls.filter((c) => c === "local:/Users/localdev").length).toBe(beforeLocalType);

    // Tab completes ~/Projects -> ~/Projects/ and lists children inside Projects.
    await app.keyboard.press("tab");
    await app.waitFor("text:~/Projects/termlevel");
    await app.waitFor("text:~/Projects/toolbox");

    // Arrow down selects ~/Projects/termlevel, Return opens the local group there.
    await app.keyboard.press("down");
    await app.keyboard.press("enter");
    await app.waitUntil(() => !app.shows("id:new-group-path"));
    expect(openCalls[0]).toEqual({ cwd: "~/Projects/termlevel", hostId: null });

    // 2. Remote smart matching uses the exact same input + multi-segment fallback (~/ser/bill -> ~/services/billing-api).
    await app.press("id:new-group");
    await app.waitFor("id:new-group-path");
    await app.press("id:group-host-prod");
    await app.waitFor("text:~/services");
    await app.type("id:group-path-input", "~/ser/bill");
    await app.waitFor("id:group-path-0 >> text:~/services/billing-api");
    await app.press("id:group-path-create");
    await app.waitUntil(() => !app.shows("id:new-group-path"));
    expect(openCalls[1]).toEqual({ cwd: "~/services/billing-api", hostId: "prod" });

    // 3. Reopening follows the active host (Prod Box); switching back to local reveals dotfiles on leading `.` and drills in via `>`.
    await app.press("id:new-group");
    await app.waitFor("id:new-group-path");
    await app.waitFor("text:~/services");
    await app.press("id:group-host-local");
    await app.waitFor("text:~/Projects");
    await app.type("id:group-path-input", "~/.co");
    await app.waitFor("id:group-path-0 >> text:~/.config");
    await app.press("id:group-path-enter-0");
    await app.waitFor("text:~/.config/nvim");
    await app.press("id:group-path-0");
    await app.waitUntil(() => !app.shows("id:new-group-path"));
    expect(openCalls[2]).toEqual({ cwd: "~/.config/nvim", hostId: null });
  } finally {
    app.dispose();
  }
});
