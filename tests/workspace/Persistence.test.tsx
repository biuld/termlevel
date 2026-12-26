import { expect, open, test } from "nsh/test";

const options = {
  platform: "macos" as const,
  width: 1400,
  height: 900,
  colorScheme: "dark" as const,
  modules: { "termlevel/native": { "Runtime.previewMode": true } },
};

test("sidebar position persists and the right divider grows inward", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", options);
  let savedWorkspace: string;
  let savedSettings: string;
  try {
    await app.press("id:empty-new-terminal");
    await app.type("id:terminal-session-1", "echo sidebar-keeps-output");
    await app.keyboard.press("enter");
    expect(app.count("id:toggle-sidebar")).toBe(1);
    expect(app.shows("id:global-actions >> id:toggle-sidebar")).toBe(true);
    await app.press("id:settings");
    await app.press("id:sidebar-position-left");
    await app.press("label:Close settings");
    expect(app.count("id:toggle-sidebar")).toBe(1);
    expect(app.shows("id:global-actions >> id:toggle-sidebar")).toBe(false);
    await app.waitUntil(() => !!app.storage().settings && JSON.parse(app.storage().settings).sidebarPosition === "left");
    await app.press("id:settings");
    await app.press("id:sidebar-position-right");
    await app.press("label:Close settings");
    expect(app.count("id:toggle-sidebar")).toBe(1);
    expect(app.shows("id:global-actions >> id:toggle-sidebar")).toBe(true);
    await app.waitUntil(() => !!app.storage().settings && JSON.parse(app.storage().settings).sidebarPosition === "right");
    const width = JSON.parse(app.storage().workspace).sidebarWidth;
    await app.drag("label:Resize terminal sidebar", { x: -45 });
    await app.waitUntil(() => JSON.parse(app.storage().workspace).sidebarWidth > width + 30);
    await app.press("id:toggle-sidebar");
    await app.hover("id:sidebar-panel");
    await app.waitFor("id:sidebar-heading");
    await app.hover("id:session-toolbar");
    expect(app.shows("id:sidebar-heading")).toBe(false);
    await app.press("id:toggle-sidebar");
    await app.waitFor("text:sidebar-keeps-output");
    expect(app.count("id:terminal-session-1")).toBe(1);
    await app.waitUntil(() => JSON.parse(app.storage().workspace).expanded === true);
    savedWorkspace = app.storage().workspace;
    savedSettings = app.storage().settings;
  } finally { app.dispose(); }

  const restored = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: { workspace: savedWorkspace, settings: savedSettings },
  });
  try {
    await restored.waitFor("id:terminal-session-1");
    expect(restored.shows("id:global-actions >> id:toggle-sidebar")).toBe(true);
    const width = JSON.parse(savedWorkspace).sidebarWidth;
    await restored.drag("label:Resize terminal sidebar", { x: 35 });
    await restored.waitUntil(() => JSON.parse(restored.storage().workspace).sidebarWidth < width - 20);
    await restored.press("id:settings");
    await restored.press("id:sidebar-position-left");
    await restored.waitUntil(() => JSON.parse(restored.storage().settings).sidebarPosition === "left");
    await restored.press("label:Close settings");
    expect(restored.count("id:toggle-sidebar")).toBe(1);
    expect(restored.shows("id:global-actions >> id:toggle-sidebar")).toBe(false);
  } finally { restored.dispose(); }
});

test("a first launch is empty and its terminal starts in the home folder", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", options);
  await app.waitFor("id:empty-state");
  expect(app.shows("id:empty-new-group")).toBe(true);
  expect(app.shows("id:empty-new-terminal")).toBe(true);
  expect(app.shows("id:sidebar-heading")).toBe(true);

  await app.press("id:empty-new-terminal");
  await app.waitFor("id:terminal-session-1");
  expect(app.shows("id:empty-state")).toBe(false);
  expect(app.shows("id:tab-session-1")).toBe(true);

  await app.waitUntil(() => !!app.storage().workspace);
  const saved = JSON.parse(app.storage().workspace);
  expect(saved.version).toBe(1);
  expect(saved.tabs.length).toBe(1);
  expect(saved.tabs[0].cwd).toBe("~");
  expect(saved.activeTabId).toBe("session-1");
  app.dispose();
});

test("the empty guide can create a home group with its first terminal", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", options);
  await app.waitFor("id:empty-state");
  await app.press("id:empty-new-group");
  await app.waitFor("id:new-group-path");
  // With no terminals open, the home folder is the only suggested path.
  await app.press("id:group-path-0");
  await app.waitFor("id:group-group-1");
  expect(app.shows("id:empty-state")).toBe(false);
  expect(app.texts()).toContain("Home");

  await app.waitUntil(() => !!app.storage().workspace);
  const saved = JSON.parse(app.storage().workspace);
  expect(saved.groups[0].title).toBe("Home");
  expect(saved.tabs.length).toBe(1);
  expect(saved.tabs[0].groupId).toBe("group-1");
  app.dispose();
});

test("a saved workspace reopens groups, pins and the split in new sessions", async () => {
  const stored = {
    version: 1,
    groups: [
      { id: "group-1", title: "termlevel", cwd: "/work", color: "purple", collapsed: false },
      { id: "group-2", title: "Playground", cwd: "/play", color: "blue", collapsed: true },
    ],
    tabs: [
      { id: "old-a", title: "UI prototype", cwd: "/work", groupId: "group-1", pinned: true, customTitle: true },
      { id: "old-b", title: "Build & preview", cwd: "/work", groupId: "group-1", pinned: false, customTitle: true },
      { id: "old-c", title: "Color test", cwd: "/play", groupId: "group-2", pinned: false, customTitle: true },
      { id: "old-pin", title: "Pinned", cwd: "~", groupId: null, pinned: true, customTitle: true },
    ],
    layouts: {
      "group-1": {
        root: {
          kind: "split", id: "split-1", axis: "row", ratio: 0.5,
          first: { kind: "pane", id: "pane-1", sessionId: "old-a" },
          second: { kind: "pane", id: "pane-2", sessionId: "old-b" },
        },
        focusedPaneId: "pane-2", zoomed: false,
      },
      "": { root: { kind: "pane", id: "pane-3", sessionId: "old-pin" }, focusedPaneId: "pane-3", zoomed: false },
    },
    activeTabId: "old-a",
    workspaceKey: "group-1",
    expanded: true,
    sidebarWidth: 240,
    fontSize: 18,
    scrollback: 20000,
    appearance: "light",
    interfaceFont: "Georgia",
    monoFont: "Menlo",
  };
  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options, storage: { workspace: JSON.stringify(stored) },
  });

  await app.waitFor("id:terminal-session-1");
  expect(app.shows("id:group-group-1")).toBe(true);
  expect(app.shows("id:group-group-2")).toBe(true);
  expect(app.shows("id:split-unit-group-1 >> id:tab-session-1")).toBe(true);
  expect(app.shows("id:split-unit-group-1 >> id:tab-session-2")).toBe(true);
  expect(app.shows("id:terminal-session-1")).toBe(true);
  expect(app.shows("id:terminal-session-2")).toBe(true);
  // The saved active tab wins over the saved pane focus.
  expect(app.shows("id:pane-session-1 >> id:session-toolbar")).toBe(true);
  // A collapsed group keeps its saved state instead of expanding for the restore.
  expect(app.shows("id:tab-session-3")).toBe(false);
  expect(app.shows("id:tab-session-4")).toBe(true);
  expect(app.texts()).toContain("UI prototype");
  expect(app.texts()).toContain("Pinned");

  await app.waitUntil(() => {
    const raw = app.storage().workspace;
    return !!raw && JSON.parse(raw).activeTabId === "session-1" && !!app.storage().settings;
  });
  const saved = JSON.parse(app.storage().workspace);
  const savedSettings = JSON.parse(app.storage().settings);
  expect(saved.tabs.map((tab: { id: string }) => tab.id)).toEqual(["session-1", "session-2", "session-3", "session-4"]);
  expect(saved.tabs[0].groupId).toBe("group-1");
  expect(saved.tabs[0].pinned).toBe(true);
  expect(saved.sidebarWidth).toBe(240);
  expect(savedSettings.fontSize).toBe(18);
  expect(savedSettings.scrollback).toBe(20000);
  expect(savedSettings.appearance).toBe("light");
  expect(saved.layouts["group-1"].root.first.sessionId).toBe("session-1");
  app.dispose();
});

test("a saved directory that disappeared reopens in the home folder", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: {
      workspace: JSON.stringify({
        version: 1,
        groups: [],
        tabs: [{ id: "old-a", title: "Gone", cwd: "/missing", groupId: null, pinned: false, customTitle: true }],
        layouts: {
          "": { root: { kind: "pane", id: "pane-1", sessionId: "old-a" }, focusedPaneId: "pane-1", zoomed: false },
        },
        activeTabId: "old-a",
        workspaceKey: "",
        expanded: true,
      }),
    },
  });
  // session-1 is the failed open; it is closed and session-2 starts in home.
  await app.waitFor("id:terminal-session-2");
  expect(app.shows("id:tab-session-1")).toBe(false);
  expect(app.shows("id:session-path")).toBe(true);
  expect(app.texts()).toContain("~");

  await app.waitUntil(() => {
    const raw = app.storage().workspace;
    return !!raw && JSON.parse(raw).tabs[0]?.id === "session-2";
  });
  const saved = JSON.parse(app.storage().workspace);
  expect(saved.tabs[0].cwd).toBe("~");
  expect(saved.layouts[""].root.sessionId).toBe("session-2");
  app.dispose();
});

test("corrupt storage and group-only storage both fall back to the empty guide", async () => {
  const broken = await open("./fixtures/RestoreFixture.tsx", {
    ...options, storage: { workspace: "{not json" },
  });
  await broken.waitFor("id:empty-state");
  expect(broken.shows("id:group-group-1")).toBe(false);
  broken.dispose();

  const groups = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: {
      workspace: JSON.stringify({
        version: 1,
        groups: [{ id: "group-1", title: "termlevel", cwd: "/work", color: "purple", collapsed: false }],
        tabs: [],
        layouts: {},
        activeTabId: null,
        workspaceKey: "",
        expanded: true,
      }),
    },
  });
  await groups.waitFor("id:empty-state");
  expect(groups.shows("id:group-group-1")).toBe(true);
  expect(groups.shows("id:tab-session-1")).toBe(false);
  groups.dispose();
});

test("terminal identity is saved and restored through settings", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: { workspace: JSON.stringify({ version: 1, terminalIdentity: "ghostty" }) },
  });
  try {
    await app.waitFor("id:empty-state");
    await app.press("id:settings");
    await app.press("id:settings-terminal");
    expect(app.texts()).toContain("TERM_PROGRAM=ghostty");
    await app.press("id:terminal-identity-termlevel");
    await app.waitUntil(() => !!app.storage().settings && JSON.parse(app.storage().settings).terminalIdentity === "termlevel");
    await app.press("id:terminal-identity-ghostty");
    await app.waitUntil(() => JSON.parse(app.storage().settings).terminalIdentity === "ghostty");
  } finally {
    app.dispose();
  }
});

test("the working indicator is saved and restored through settings", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: { workspace: JSON.stringify({ version: 1, workingIndicator: "nope" }) },
  });
  try {
    await app.waitFor("id:empty-state");
    // An unknown stored value falls back and is rewritten by the settings save.
    await app.waitUntil(() => !!app.storage().settings && JSON.parse(app.storage().settings).workingIndicator === "bars");
    await app.press("id:settings");
    expect(app.shows("id:settings-interface")).toBe(false);
    expect(app.shows("id:appearance-dark")).toBe(true);
    await app.press("id:working-indicator-vinyl");
    await app.waitUntil(() => JSON.parse(app.storage().settings).workingIndicator === "vinyl");
    await app.press("id:working-indicator-beat");
    await app.waitUntil(() => JSON.parse(app.storage().settings).workingIndicator === "beat");
    await app.scroll("id:settings-content", 500);
    await app.press("id:ui-font-Georgia");
    await app.waitUntil(() => JSON.parse(app.storage().settings).interfaceFont === "Georgia");
  } finally {
    app.dispose();
  }
});

test("system notification preference is saved and restored", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: { workspace: JSON.stringify({ version: 1, systemNotifications: true }) },
  });
  try {
    await app.waitUntil(() => !!app.storage().settings && JSON.parse(app.storage().settings).systemNotifications === true);
    await app.press("id:settings");
    await app.press("id:settings-terminal");
    await app.press("id:system-notifications");
    await app.waitUntil(() => JSON.parse(app.storage().settings).systemNotifications === false);
  } finally { app.dispose(); }
});

test("a saved group overview migrates to the unified Editor in Changes mode and returns to its terminal", async () => {
  const stored = {
    version: 1,
    groups: [{ id: "group-1", title: "termlevel", cwd: "/work", color: "purple", collapsed: false }],
    tabs: [{ id: "old-a", title: "Shell", cwd: "/work", groupId: "group-1", pinned: false, customTitle: false }],
    layouts: {
      "group-1": {
        root: { kind: "pane", id: "pane-1", sessionId: "old-a" },
        focusedPaneId: "pane-1", zoomed: false,
      },
    },
    activeTabId: "old-a",
    workspaceKey: "group-1",
    dashboards: ["group-1"],
    expanded: true,
    appearance: "dark",
  };
  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options, storage: { workspace: JSON.stringify(stored) },
  });
  await app.waitFor("id:files-view");
  await app.waitFor("id:changes-sidebar");
  expect(app.shows("id:files-tab-group-1")).toBe(true);
  expect(app.shows("id:terminal-session-1")).toBe(false);
  await app.keyboard.press("mod+w");
  expect(app.shows("id:files-view")).toBe(false);
  expect(app.shows("id:terminal-session-1")).toBe(true);
  app.dispose();
});

test("legacy Git views migrate into the unified Editor without creating terminal sessions", async () => {
  const stored = {
    version: 1,
    groups: [{ id: "group-1", title: "project", cwd: "/work", color: "purple", collapsed: false }],
    tabs: [{ id: "old-a", title: "Shell", cwd: "/work", groupId: "group-1", pinned: false, customTitle: false }],
    layouts: { "group-1": { root: { kind: "pane", id: "pane-1", sessionId: "old-a" }, focusedPaneId: "pane-1", zoomed: false } },
    activeTabId: "old-a", workspaceKey: "group-1", dashboards: [],
    gitViews: { "group-1": { open: ["changes", "history"], selected: "history" } },
  };
  const app = await open("./fixtures/RestoreFixture.tsx", { ...options, storage: { workspace: JSON.stringify(stored) } });
  await app.waitFor("id:history-panel");
  expect(app.shows("id:files-tab-group-1")).toBe(true);
  expect(app.count("id:terminal-session-1")).toBe(0);
  await app.press("id:tab-session-1");
  await app.waitFor("id:terminal-session-1");
  expect(app.shows("id:terminal-session-2")).toBe(false);
  app.dispose();
});

test("deleting a group with only an Editor view clears its context", async () => {
  const stored = {
    version: 1, groups: [{ id: "group-1", title: "project", cwd: "/work", color: "purple", collapsed: false }],
    tabs: [], layouts: {}, activeTabId: null, workspaceKey: "group-1", dashboards: [],
    gitViews: { "group-1": { open: ["changes"], selected: "changes" } },
  };
  const app = await open("./fixtures/RestoreFixture.tsx", { ...options, storage: { workspace: JSON.stringify(stored) } });
  await app.waitFor("id:files-view");
  await app.rightClick("id:group-group-1");
  await app.press("id:group-editor-delete");
  await app.press("id:confirm-close-group");
  await app.waitFor("id:empty-state");
  await app.press("id:titlebar-new-terminal");
  await app.waitFor("id:terminal-session-1");
  await app.waitUntil(() => JSON.parse(app.storage().workspace).workspaceKey === "");
  app.dispose();
});

test("restoring an empty Ungrouped workspace preserves its selected context", async () => {
  const stored = {
    version: 1, groups: [{ id: "group-1", title: "project", cwd: "/work", color: "purple", collapsed: false }],
    tabs: [{ id: "old-a", title: "Shell", cwd: "/work", groupId: "group-1", pinned: false, customTitle: false }],
    layouts: { "group-1": { root: { kind: "pane", id: "pane-1", sessionId: "old-a" }, focusedPaneId: "pane-1", zoomed: false } },
    activeTabId: null, workspaceKey: "", dashboards: [],
  };
  const app = await open("./fixtures/RestoreFixture.tsx", { ...options, storage: { workspace: JSON.stringify(stored) } });
  await app.waitFor("id:empty-state");
  await app.press("id:titlebar-new-terminal");
  await app.waitFor("id:terminal-session-2");
  await app.waitUntil(() => JSON.parse(app.storage().workspace).tabs.some((tab: { id: string; groupId: string | null }) => tab.id === "session-2" && tab.groupId === null));
  app.dispose();
});


test("tab drop action is saved and restored", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: { workspace: JSON.stringify({ version: 1 }) },
  });
  try {
    await app.press("id:settings");
    await app.press("id:settings-terminal");
    await app.press("id:tab-drop-split");
    await app.waitUntil(() => !!app.storage().settings && JSON.parse(app.storage().settings).tabDropAction === "split");
  } finally { app.dispose(); }
  const restored = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: { settings: JSON.stringify({ version: 1, tabDropAction: "split" }) },
  });
  try {
    await restored.press("id:settings");
    await restored.press("id:settings-terminal");
    await restored.waitUntil(() => !!restored.storage().settings && JSON.parse(restored.storage().settings).tabDropAction === "split");
  } finally { restored.dispose(); }
});

test("link editor and detection settings are saved through the Links page", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: { workspace: JSON.stringify({ version: 1 }) },
  });
  try {
    await app.press("id:settings");
    await app.press("id:settings-links");
    await app.press("id:open-link-editor-zed");
    await app.waitUntil(() => !!app.storage().settings && JSON.parse(app.storage().settings).openLinkEditor === "zed");
    await app.press("id:link-detect-urls");
    await app.waitUntil(() => JSON.parse(app.storage().settings).linkUrls === false);
    await app.scroll("id:settings-content", 300);
    await app.type("id:link-schemes", "https, ssh");
    await app.waitUntil(() => JSON.parse(app.storage().settings).linkSchemes === "https, ssh");
  } finally { app.dispose(); }
});

test("macOS system settings persist through the System page", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: { workspace: JSON.stringify({ version: 1 }) },
  });
  let savedWorkspace: string;
  let savedSettings: string;
  try {
    await app.press("id:empty-new-terminal");
    await app.waitFor("id:terminal-session-1");
    await app.press("id:settings");
    await app.press("id:settings-system");
    await app.waitFor("id:setting-show-in-menu-bar");
    await app.press("id:setting-menu-bar-count");
    await app.waitUntil(() => !!app.storage().settings && JSON.parse(app.storage().settings).showSessionCountInMenuBar === false);
    await app.press("id:setting-keep-sessions-on-quit");
    await app.waitUntil(() => JSON.parse(app.storage().settings).keepSessionsOnQuit === false);
    await app.press("id:setting-hide-from-screen-capture");
    await app.waitUntil(() => JSON.parse(app.storage().settings).hideFromScreenCapture === true);
    savedWorkspace = app.storage().workspace;
    savedSettings = app.storage().settings;
  } finally { app.dispose(); }

  const restored = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: { workspace: savedWorkspace, settings: savedSettings },
  });
  try {
    await restored.waitFor("id:terminal-session-1");
    await restored.press("id:settings");
    await restored.press("id:settings-system");
    await restored.waitFor("id:setting-show-in-menu-bar");
    const doc = JSON.parse(savedSettings);
    expect(doc.showSessionCountInMenuBar).toBe(false);
    expect(doc.keepSessionsOnQuit).toBe(false);
    expect(doc.hideFromScreenCapture).toBe(true);
  } finally { restored.dispose(); }
});

test("closing the macOS user window hides it without quitting the app host and reopen restores it", async () => {
  let activated = 0;
  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Runtime.activateApp": async () => { activated += 1; },
        "Sessions.shutdown": () => {},
        "Sessions.settled": () => true,
      },
    },
    storage: { workspace: JSON.stringify({ version: 1 }) },
  });
  try {
    await app.press("id:empty-new-terminal");
    await app.waitFor("id:terminal-session-1");
    expect(app.window("main").state()?.visible).toBe(true);

    await app.window("main").pressClose();
    await app.waitUntil(() => app.window("main").state()?.visible === false);
    expect(app.quit()).toBe(false);
    expect(app.windowIds()).toEqual(["main"]);

    await app.reopen();
    await app.waitUntil(() => app.window("main").state()?.visible === true);
    expect(activated).toBe(1);
    expect(app.windowIds()).toEqual(["main"]);
    await app.waitFor("id:terminal-session-1");

    await app.quitRequest();
    await app.waitUntil(() => app.quit());
  } finally { app.dispose(); }
});
