import { expect, open, test } from "nsh/test";

const options = {
  platform: "macos" as const,
  width: 1400,
  height: 900,
  colorScheme: "dark" as const,
  modules: { "termlevel/native": { "Runtime.previewMode": true } },
};

test("Settings -> Hosts surfaces unconfigured leftover workspace hosts and removes them cleanly", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: {
      workspace: JSON.stringify({
        version: 1,
        groups: [
          { id: "group-local", title: "local", cwd: "~", color: "green", collapsed: false },
          { id: "group-orphan", title: "legacy", cwd: "~/legacy", color: "blue", collapsed: false, hostId: "legacy-box" },
        ],
        tabs: [
          { id: "local-1", title: "zsh", cwd: "~", groupId: "group-local", pinned: false, customTitle: false },
          { id: "legacy-box::s1", title: "sh", cwd: "~/legacy", groupId: "group-orphan", pinned: false, customTitle: false },
        ],
        activeTabId: "legacy-box::s1",
        workspaceKey: "group-orphan",
      }),
      settings: JSON.stringify({ version: 1, hosts: [] }),
    },
  });

  try {
    await app.waitFor("id:sidebar-host-legacy-box");
    await app.press("id:settings");
    await app.press("id:settings-hosts");
    await app.waitFor("id:host-row-orphan-legacy-box");
    await app.press("id:host-remove-orphan-legacy-box");
    await app.waitUntil(() => !app.shows("id:host-row-orphan-legacy-box"));
    await app.press("label:Close settings");
    expect(app.shows("id:sidebar-host-legacy-box")).toBe(false);
    await app.waitUntil(() => {
      const raw = app.storage().workspace;
      return !!raw && !raw.includes("legacy-box");
    });
  } finally { app.dispose(); }
});
