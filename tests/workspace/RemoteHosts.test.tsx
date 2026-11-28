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
    await app.type("id:host-port-input", "99999");
    await app.press("id:host-save");
    await app.waitFor("id:host-form-error");
    await app.press("id:host-cancel");

    await app.press("id:add-ssh-host");
    await app.waitFor("id:host-form");
    await app.type("id:host-label-input", "Mac Studio");
    await app.type("id:host-target-input", "alice@192.168.1.20");
    await app.type("id:host-port-input", "2222");
    await app.type("id:host-bin-input", "/opt/homebrew/bin/termleveld");
    await app.press("id:host-save");
    await app.waitFor("id:host-row-mac-studio");
    expect(app.shows("text:ssh alice@192.168.1.20:2222")).toBe(true);
    await app.waitUntil(() => {
      const raw = app.storage().settings;
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed.hosts) && parsed.hosts.length === 1 && parsed.hosts[0].id === "mac-studio";
    });
    await app.press("label:Close settings");

    // Create a remote group targeting Mac Studio via GroupPathDialog.
    await app.press("id:new-group");
    await app.waitFor("id:new-group-path");
    await app.press("id:group-host-mac-studio");
    await app.waitFor("id:group-remote-path");
    expect(app.shows("id:group-path-browse")).toBe(false);
    await app.type("id:group-remote-path", "/work");
    await app.press("id:group-remote-create");

    await app.waitFor("id:terminal-mac-studio::session-1");
    expect(app.shows("id:group-host-badge-group-1")).toBe(true);
    expect(app.shows("label:Finder unavailable for remote hosts")).toBe(true);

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
    expect(restored.shows("id:group-host-badge-group-1")).toBe(true);
    await restored.press("id:settings");
    await restored.press("id:settings-hosts");
    await restored.waitFor("id:host-row-mac-studio");
    await restored.press("id:host-remove-mac-studio");
    await restored.waitUntil(() => !restored.shows("id:host-row-mac-studio"));
  } finally { restored.dispose(); }
});
