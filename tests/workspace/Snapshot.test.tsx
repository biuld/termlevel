import { expect, test } from "nsh/test";
import {
  createSessionStore,
  migrateLegacySettings,
  parseSettingsSnapshot,
  serializeSettingsSnapshot,
} from "../../ui/state";
import { resolveMonoFont } from "../../ui/shared/fonts";
import { parseSnapshot } from "../../ui/workspace/workspace-snapshot";

test("a stored document is accepted, deduplicated and normalized", () => {
  const snapshot = parseSnapshot(JSON.stringify({
    version: 1,
    groups: [
      { id: "group-1", title: "termlevel", cwd: "/work", color: "purple", collapsed: true },
      { id: "group-1", title: "duplicate", cwd: "/other", color: "red", collapsed: false },
      { id: "group-2", cwd: "/play", color: "not-a-color" },
    ],
    tabs: [
      { id: "old-a", title: "A", cwd: "/work", groupId: "group-1", pinned: true, customTitle: true,
        progress: { state: "set", percent: 42 }, activity: { state: "blocked" }, status: { state: "blocked" }, statusRevision: 17, shellPhase: "prompt" },
      { id: "old-b", title: "B", cwd: "/work", groupId: "missing", pinned: true, customTitle: false },
      { id: "old-a", title: "duplicate", cwd: "/", groupId: null, pinned: false, customTitle: false },
    ],
    layouts: {
      "group-1": {
        root: {
          kind: "split", id: "split-1", axis: "row", ratio: 2,
          first: { kind: "pane", id: "pane-1", sessionId: "old-a" },
          second: { kind: "pane", id: "pane-2", sessionId: "old-b" },
        },
        focusedPaneId: "pane-2", zoomed: true,
      },
      bad: { root: { kind: "pane", id: "pane-x", sessionId: 5 }, focusedPaneId: null, zoomed: false },
    },
    activeTabId: "old-b",
    workspaceKey: "group-1",
    dashboards: ["group-1", "missing", "group-1"],
    expanded: false,
    sidebarWidth: 240.5,
    sidebarPosition: "left",
    fontSize: "large",
    scrollback: 20000,
    appearance: "dark",
    interfaceFont: "Georgia",
    monoFont: 3,
  }));

  expect(snapshot).not.toBe(null);
  expect(snapshot!.version).toBe(1);
  expect(snapshot!.groups.length).toBe(2);
  expect(snapshot!.groups[1].title).toBe("group-2");
  expect(snapshot!.groups[1].color).toBe("purple");
  expect(snapshot!.groups[1].collapsed).toBe(false);
  expect(snapshot!.tabs.length).toBe(2);
  // A pinned tab that names a group belongs to that group.
  expect(snapshot!.tabs[0].groupId).toBe("group-1");
  expect(snapshot!.tabs[0].pinned).toBe(true);
  // An unknown group is not a pin: the tab returns to the ungrouped section.
  expect(snapshot!.tabs[1].groupId).toBe(null);
  expect(snapshot!.tabs[1].pinned).toBe(true);
  // OSC 9;4 / 7501 are runtime metadata; unknown persisted keys are dropped.
  expect("progress" in snapshot!.tabs[0]).toBe(false);
  expect("activity" in snapshot!.tabs[0]).toBe(false);
  expect("status" in snapshot!.tabs[0]).toBe(false);
  expect("statusRevision" in snapshot!.tabs[0]).toBe(false);
  expect("shellPhase" in snapshot!.tabs[0]).toBe(false);
  expect(snapshot!.layouts["group-1"].focusedPaneId).toBe("pane-2");
  expect(snapshot!.layouts["group-1"].zoomed).toBe(true);
  expect((snapshot!.layouts["group-1"].root as { ratio: number }).ratio).toBe(1);
  expect(snapshot!.layouts.bad).toBe(undefined);
  expect(snapshot!.activeTabId).toBe("old-b");
  expect(snapshot!.dashboards).toEqual(["group-1"]);
  expect(snapshot!.expanded).toBe(false);
  expect(snapshot!.sidebarWidth).toBe(240.5);
  expect(snapshot!.sidebarPosition).toBe("left");
  expect(snapshot!.fontSize).toBe(null);
  expect(snapshot!.scrollback).toBe(20000);
  expect(snapshot!.appearance).toBe("dark");
  expect(snapshot!.interfaceFont).toBe("Georgia");
  expect(snapshot!.monoFont).toBe(null);
});

test("a file view is kept when its paths stay under the group", () => {
  const snapshot = parseSnapshot(JSON.stringify({
    version: 1,
    groups: [{ id: "group-1", title: "work", cwd: "/work", color: "blue", collapsed: false }],
    files: {
      "group-1": { open: true, showing: true, showHidden: true, expanded: ["src", "../etc", "/tmp"], selected: "src/main.ts" },
      missing: { open: true, showing: true, showHidden: false, expanded: [], selected: null },
    },
  }));
  expect(snapshot!.files?.["group-1"]).toEqual({
    open: true, showing: true, treeOpen: true, panelMode: "files",
    expanded: ["src"], openTabs: ["src/main.ts"], selected: "src/main.ts",
  });
  expect(snapshot!.files?.missing).toBe(undefined);

  const multi = parseSnapshot(JSON.stringify({
    version: 1,
    groups: [{ id: "group-1", title: "work", cwd: "/work", color: "blue", collapsed: false }],
    files: {
      "group-1": {
        open: true, showing: true, treeOpen: false, panelMode: "history",
        expanded: [], openTabs: ["a.ts", "../bad", "b.ts", "a.ts"], selected: "b.ts",
      },
    },
  }));
  expect(multi!.files?.["group-1"]).toEqual({
    open: true, showing: true, treeOpen: false, panelMode: "history",
    expanded: [], openTabs: ["a.ts", "b.ts"], selected: "b.ts",
  });

  const migratedGitViews = parseSnapshot(JSON.stringify({
    version: 1,
    groups: [{ id: "group-1", title: "work", cwd: "/work", color: "blue", collapsed: false }],
    gitViews: {
      "group-1": { open: ["changes", "history"], selected: "history" },
    },
  }));
  expect(migratedGitViews!.files?.["group-1"]).toEqual({
    open: true, showing: true, treeOpen: true, panelMode: "history",
    expanded: [], openTabs: [], selected: null,
  });

  const migratedDashboards = parseSnapshot(JSON.stringify({
    version: 1,
    groups: [{ id: "group-2", title: "play", cwd: "/play", color: "green", collapsed: false }],
    dashboards: ["group-2"],
  }));
  expect(migratedDashboards!.files?.["group-2"]).toEqual({
    open: true, showing: true, treeOpen: true, panelMode: "changes",
    expanded: [], openTabs: [], selected: null,
  });
});

test("an empty versioned document is valid, and broken or newer ones are ignored", () => {
  const empty = parseSnapshot('{"version":1}');
  expect(empty).not.toBe(null);
  expect(empty!.groups).toEqual([]);
  expect(empty!.tabs).toEqual([]);
  expect(empty!.layouts).toEqual({});
  expect(empty!.activeTabId).toBe(null);
  expect(empty!.workspaceKey).toBe("");
  expect(empty!.dashboards).toEqual([]);
  expect(empty!.expanded).toBe(true);
  expect(empty!.appearance).toBe("system");
  expect(empty!.sidebarPosition).toBe("right");

  expect(parseSnapshot("{not json")).toBe(null);
  expect(parseSnapshot("[]")).toBe(null);
  expect(parseSnapshot(JSON.stringify({ version: 2, groups: [] }))).toBe(null);
});

test("a layout that would draw one terminal twice is dropped", () => {
  const snapshot = parseSnapshot(JSON.stringify({
    version: 1,
    layouts: {
      "group-1": {
        root: {
          kind: "split", id: "split-1", axis: "row", ratio: 0.5,
          first: { kind: "pane", id: "pane-1", sessionId: "tab-a" },
          second: { kind: "pane", id: "pane-1", sessionId: "tab-a" },
        },
        focusedPaneId: "pane-1", zoomed: false,
      },
      "group-2": {
        root: {
          kind: "split", id: "split-2", axis: "column", ratio: 0.5,
          first: { kind: "pane", id: "pane-2", sessionId: "tab-a" },
          second: { kind: "pane", id: "pane-3", sessionId: "tab-a" },
        },
        focusedPaneId: "pane-2", zoomed: false,
      },
    },
  }));
  expect(snapshot).not.toBe(null);
  expect(snapshot!.layouts["group-1"]).toBe(undefined);
  expect(snapshot!.layouts["group-2"]).toBe(undefined);
});

test("terminal identity defaults safely for old or unknown settings", () => {
  for (const terminalIdentity of [undefined, null, "unknown", 4]) {
    expect(parseSnapshot(JSON.stringify({ version: 1, terminalIdentity }))!.terminalIdentity).toBe("termlevel");
  }
  expect(parseSnapshot(JSON.stringify({ version: 1, terminalIdentity: "ghostty" }))!.terminalIdentity).toBe("ghostty");
});

test("cursor style defaults safely and round-trips Block / Hollow / Underline / Bar", () => {
  for (const cursorStyle of [undefined, null, "unknown", 4]) {
    expect(parseSettingsSnapshot(JSON.stringify({ version: 1, cursorStyle }))!.cursorStyle).toBe("block");
  }
  for (const cursorStyle of ["block", "hollow", "underline", "bar"] as const) {
    const parsed = parseSettingsSnapshot(JSON.stringify({ version: 1, cursorStyle }))!;
    expect(parsed.cursorStyle).toBe(cursorStyle);
    expect(parseSettingsSnapshot(serializeSettingsSnapshot(parsed))!.cursorStyle).toBe(cursorStyle);
  }
});

test("doubleShiftSearch defaults to true and round-trips", () => {
  expect(parseSettingsSnapshot(JSON.stringify({ version: 1 }))!.doubleShiftSearch).toBe(true);
  const disabled = parseSettingsSnapshot(JSON.stringify({ version: 1, doubleShiftSearch: false }))!;
  expect(disabled.doubleShiftSearch).toBe(false);
  expect(parseSettingsSnapshot(serializeSettingsSnapshot(disabled))!.doubleShiftSearch).toBe(false);
});

test("working indicator defaults safely for old or unknown settings", () => {
  for (const workingIndicator of [undefined, null, "unknown", "dashes", "spectrum", 4]) {
    expect(parseSnapshot(JSON.stringify({ version: 1, workingIndicator }))!.workingIndicator).toBe("bars");
  }
  for (const workingIndicator of ["vinyl", "wave", "beat"]) {
    expect(parseSnapshot(JSON.stringify({ version: 1, workingIndicator }))!.workingIndicator).toBe(workingIndicator);
  }
});

test("repository choices restore only for existing groups and reject invalid paths", () => {
  const snapshot = parseSnapshot(JSON.stringify({ version: 1,
    groups: [{ id: "one", title: "One", cwd: "/work", color: "purple" }], tabs: [], layouts: {},
    gitRepositories: {
      one: { selectedRoot: " /work/alpha ", manual: true, addedRoots: ["/external", "/external", "", 7] },
      missing: { selectedRoot: "/elsewhere", manual: true },
    },
  }));
  expect(snapshot?.gitRepositories).toEqual({ one: { selectedRoot: "/work/alpha", manual: true, addedRoots: ["/external"] } });
  const invalid = parseSnapshot(JSON.stringify({ ...snapshot, gitRepositories: { one: { selectedRoot: 7, manual: true, addedRoots: [] } } }));
  expect(invalid?.gitRepositories?.one.manual).toBe(false);
});

test("link settings default safely and reject invalid values", () => {
  const empty = parseSnapshot('{"version":1}')!;
  expect(empty.openLinkEditor).toBe("system");
  expect(empty.openLinkCommand).toBe(null);
  expect(empty.linkSchemes).toBe(null);
  expect(empty.linkUrls).toBe(true);
  expect(empty.linkPaths).toBe(true);
  expect(empty.linkRules).toEqual([]);

  const parsed = parseSnapshot(JSON.stringify({
    version: 1,
    openLinkEditor: "zed",
    openLinkCommand: "code -g {path}:{line}:{column}",
    linkSchemes: "https, ssh",
    linkUrls: false,
    linkPaths: false,
    linkRules: [
      { pattern: "JIRA-(\\d+)", template: "https://jira.example/browse/JIRA-$1" },
      { pattern: "", template: "ignored" },
    ],
  }))!;
  expect(parsed.openLinkEditor).toBe("zed");
  expect(parsed.openLinkCommand).toBe("code -g {path}:{line}:{column}");
  expect(parsed.linkSchemes).toBe("https, ssh");
  expect(parsed.linkUrls).toBe(false);
  expect(parsed.linkPaths).toBe(false);
  expect(parsed.linkRules).toEqual([{ pattern: "JIRA-(\\d+)", template: "https://jira.example/browse/JIRA-$1" }]);

  for (const openLinkEditor of ["", "cursor", 4, null]) {
    expect(parseSnapshot(JSON.stringify({ version: 1, openLinkEditor }))!.openLinkEditor).toBe("system");
  }
  expect(parseSnapshot(JSON.stringify({ version: 1, openLinkCommand: "bad\u0000command" }))!.openLinkCommand).toBe(null);
  expect(parseSnapshot(JSON.stringify({ version: 1, linkSchemes: "https\u0000" }))!.linkSchemes).toBe(null);
});

test("macOS system integration settings default safely and round-trip", () => {
  const empty = parseSnapshot('{"version":1}')!;
  expect(empty.showInMenuBar).toBe(true);
  expect(empty.showSessionCountInMenuBar).toBe(true);
  expect(empty.keepSessionsOnQuit).toBe(true);
  expect(parseSettingsSnapshot('{"version":1}')!.hideFromScreenCapture).toBe(false);

  const custom = parseSnapshot(JSON.stringify({
    version: 1,
    showInMenuBar: false,
    showSessionCountInMenuBar: false,
    keepSessionsOnQuit: false,
  }))!;
  expect(custom.showInMenuBar).toBe(false);
  expect(custom.showSessionCountInMenuBar).toBe(false);
  expect(custom.keepSessionsOnQuit).toBe(false);

  const privateSettings = parseSettingsSnapshot(JSON.stringify({
    version: 1,
    hideFromScreenCapture: true,
  }))!;
  expect(privateSettings.hideFromScreenCapture).toBe(true);
  expect(parseSettingsSnapshot(serializeSettingsSnapshot(privateSettings))!.hideFromScreenCapture).toBe(true);
});

test("standalone settings snapshot parses, round-trips, and migrates legacy workspace settings", () => {
  const migrated = migrateLegacySettings(JSON.stringify({
    version: 1,
    appearance: "dark",
    sidebarPosition: "left",
    fontSize: 16,
    scrollback: 15000,
    terminalIdentity: "ghostty",
    workingIndicator: "vinyl",
    tabDropAction: "split",
    openLinkEditor: "zed",
    showInMenuBar: false,
  }))!;
  expect(migrated).not.toBe(null);
  expect(migrated.appearance).toBe("dark");
  expect(migrated.sidebarPosition).toBe("left");
  expect(migrated.fontSize).toBe(16);
  expect(migrated.scrollback).toBe(15000);
  expect(migrated.terminalIdentity).toBe("ghostty");
  expect(migrated.workingIndicator).toBe("vinyl");
  expect(migrated.tabDropAction).toBe("split");
  expect(migrated.openLinkEditor).toBe("zed");
  expect(migrated.showInMenuBar).toBe(false);
  expect(migrated.showHiddenFiles).toBe(false);
  expect(migrated.autoFocusActiveFile).toBe(true);
  expect(migrated.diffLayout).toBe("unified");
  expect(migrated.diffIgnoreWhitespace).toBe(false);
  expect(migrated.changedFilesView).toBe("tree");

  const migratedLegacyReveal = parseSettingsSnapshot(JSON.stringify({
    version: 1,
    autoRevealActiveFile: false,
  }));
  expect(migratedLegacyReveal?.autoFocusActiveFile).toBe(false);

  const migratedLegacyHidden = migrateLegacySettings(JSON.stringify({
    version: 1,
    files: {
      "group-1": { open: true, showing: true, showHidden: true, expanded: [], selected: null },
    },
  }))!;
  expect(migratedLegacyHidden.showHiddenFiles).toBe(true);

  const customSettings = parseSettingsSnapshot(serializeSettingsSnapshot({
    ...migrated,
    showHiddenFiles: true,
    autoFocusActiveFile: false,
    diffLayout: "split",
    diffIgnoreWhitespace: true,
    changedFilesView: "list",
    editorAutoSave: "afterDelay",
    editorTrimTrailingWhitespace: true,
    editorFontSize: 15,
    editorHardTabs: true,
    editorRulers: [80, 120],
    editorIndentGuides: false,
    editorAutoClose: false,
  }));
  expect(customSettings?.showHiddenFiles).toBe(true);
  expect(customSettings?.autoFocusActiveFile).toBe(false);
  expect(customSettings?.diffLayout).toBe("split");
  expect(customSettings?.diffIgnoreWhitespace).toBe(true);
  expect(customSettings?.changedFilesView).toBe("list");
  expect(customSettings?.editorAutoSave).toBe("afterDelay");
  expect(customSettings?.editorTrimTrailingWhitespace).toBe(true);
  expect(customSettings?.editorFontSize).toBe(15);
  expect(customSettings?.editorHardTabs).toBe(true);
  expect(customSettings?.editorRulers).toEqual([80, 120]);
  expect(customSettings?.editorIndentGuides).toBe(false);
  expect(customSettings?.editorAutoClose).toBe(false);

  const roundTripped = parseSettingsSnapshot(serializeSettingsSnapshot(migrated));
  expect(roundTripped).toEqual(migrated);
  expect(parseSettingsSnapshot("{bad")).toBe(null);
  expect(parseSettingsSnapshot(JSON.stringify({ version: 2 }))).toBe(null);
});

test("SessionStore isolates per-scope preview overrides and split dock layouts", () => {
  const session = createSessionStore();
  session.setPreviewMode("g1", "readme.md", true);
  session.setPreviewMode("g1", "notes.md", true);
  session.setPreviewMode("g2", "doc.md", true);
  session.setPreviewScroll("g1", "readme.md", 320);
  session.setPreviewScroll("g1", "notes.md", 140);
  session.setEditorScroll("g1", "readme.md", { x: 12, y: 240 });
  session.setEditorScroll("g1", "notes.md", { x: 0, y: 80 });
  session.setDockLayout("g1", {
    center: {
      type: "split",
      axis: "horizontal",
      children: [
        { type: "tabs", panels: ["readme.md"], activeIndex: 0 },
        { type: "tabs", panels: ["notes.md"], activeIndex: 0 },
      ],
    },
  });

  expect(session.previewModesFor("g1")).toEqual({ "readme.md": true, "notes.md": true });
  expect(session.previewScrollFor("g1", "readme.md")).toBe(320);
  expect(session.editorScrollFor("g1", "readme.md")).toEqual({ x: 12, y: 240 });
  expect(session.dockLayoutFor("g1")?.center.type).toBe("split");

  session.prunePreviewModes("g1", ["readme.md"]);
  expect(session.previewModesFor("g1")).toEqual({ "readme.md": true });
  expect(session.previewScrollFor("g1", "readme.md")).toBe(320);
  expect(session.previewScrollFor("g1", "notes.md")).toBe(0);
  expect(session.editorScrollFor("g1", "notes.md")).toBe(undefined);

  session.forgetScope("g1");
  expect(session.previewModesFor("g1")).toBe(undefined);
  expect(session.previewScrollFor("g1", "readme.md")).toBe(0);
  expect(session.editorScrollFor("g1", "readme.md")).toBe(undefined);
  expect(session.dockLayoutFor("g1")).toBe(undefined);
  expect(session.previewModesFor("g2")).toEqual({ "doc.md": true });
});

test("window translucency defaults to medium, rejects unknown values and round-trips", () => {
  expect(parseSettingsSnapshot('{"version":1}')!.windowTranslucency).toBe("medium");
  expect(parseSettingsSnapshot('{"version":1,"windowTranslucency":"glass"}')!.windowTranslucency).toBe("medium");
  for (const level of ["off", "low", "medium", "high"] as const) {
    const parsed = parseSettingsSnapshot(JSON.stringify({ version: 1, windowTranslucency: level }))!;
    expect(parsed.windowTranslucency).toBe(level);
    expect(parseSettingsSnapshot(serializeSettingsSnapshot(parsed))!.windowTranslucency).toBe(level);
  }
});

test("mono font preset resolution migrates legacy bundled and system font chains", () => {
  expect(resolveMonoFont("OpenMono Nerd, ui-monospace")).toBe("OpenMono Nerd, ui-monospace");
  expect(resolveMonoFont("OpenMono Nerd")).toBe("OpenMono Nerd, ui-monospace");
  expect(resolveMonoFont("JetBrains Mono, Sarasa Term SC, ui-monospace")).toBe("OpenMono Nerd, ui-monospace");
  expect(resolveMonoFont("JetBrains Mono")).toBe("OpenMono Nerd, ui-monospace");
  expect(resolveMonoFont("Menlo, Sarasa Term SC, ui-monospace")).toBe("Menlo, ui-monospace");
  expect(resolveMonoFont("Menlo")).toBe("Menlo, ui-monospace");
  expect(resolveMonoFont("ui-monospace, Sarasa Term SC")).toBe("ui-monospace");
  expect(resolveMonoFont("Unknown Font")).toBe(null);
  expect(resolveMonoFont(null)).toBe(null);
});

test("shellIntegration defaults to true and round-trips", () => {
  expect(parseSettingsSnapshot('{"version":1}')!.shellIntegration).toBe(true);
  const disabled = parseSettingsSnapshot('{"version":1,"shellIntegration":false}')!;
  expect(disabled.shellIntegration).toBe(false);
  expect(parseSettingsSnapshot(serializeSettingsSnapshot(disabled))!.shellIntegration).toBe(false);
});
