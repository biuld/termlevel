import { expect, open, test } from "nsh/test";
import { createWorkspace } from "../../ui/workspace/state";

test("switching groups, ungrouped, or terminals never blocks on unsaved edits while close still guards", () => {
  const store = createWorkspace();
  const groupB = store.addGroup("/tmp/other");
  const tabB = store.tabs().find((tab) => tab.groupId === groupB)!.id;
  const looseTab = store.addTab(null, false, "/tmp");

  store.openFiles("termlevel");
  store.openFilesTab("termlevel", "readme.md");
  store.setGroupDirtyPaths("termlevel", new Set(["readme.md"]));
  expect(store.groupHasUnsaved("termlevel")).toBe(true);

  // Switching to another group keeps dirty buffers alive without blocking.
  store.selectGroup(groupB);
  expect(store.workspaceKey()).toBe(groupB);
  expect(store.filesLeave()).toBe(null);
  expect(store.files()["termlevel"]?.showing).toBe(true);
  expect(store.groupHasUnsaved("termlevel")).toBe(true);

  // Switching to Ungrouped or a terminal in the same/other group never prompts.
  store.openFiles("termlevel");
  store.selectUngrouped();
  expect(store.workspaceKey()).toBe("");
  expect(store.filesLeave()).toBe(null);

  store.openFiles("termlevel");
  store.select(tabB);
  expect(store.workspaceKey()).toBe(groupB);
  expect(store.activeId()).toBe(tabB);
  expect(store.filesLeave()).toBe(null);

  const tabA = store.tabs().find((tab) => tab.groupId === "termlevel")!.id;
  store.openFiles("termlevel");
  store.select(tabA);
  expect(store.files()["termlevel"]?.showing).toBe(false);
  expect(store.activeId()).toBe(tabA);
  expect(store.filesLeave()).toBe(null);
  expect(store.groupHasUnsaved("termlevel")).toBe(true);

  store.openFiles("termlevel");
  store.select(looseTab);
  expect(store.workspaceKey()).toBe("");
  expect(store.activeId()).toBe(looseTab);
  expect(store.filesLeave()).toBe(null);

  // Closing a hidden dirty group Editor reveals it and prompts to save or discard.
  expect(store.closeFiles("termlevel")).toBe(false);
  expect(store.workspaceKey()).toBe("termlevel");
  expect(store.filesShowing()).toBe(true);
  expect(store.filesLeave()?.action).toBe("close");
  store.releaseFiles();
  expect(store.files()["termlevel"]?.open).toBe(false);
  expect(store.groupHasUnsaved("termlevel")).toBe(false);
});

test("leaving a dirty StandaloneEditor never blocks, while closing it reveals and guards", () => {
  const store = createWorkspace();
  const groupTab = store.tabs().find((tab) => tab.groupId === "termlevel")!.id;
  store.openEditorFile("/tmp/draft.md");
  store.standaloneUnsaved.set(true);

  store.selectGroup("termlevel");
  expect(store.workspaceKey()).toBe("termlevel");
  expect(store.editorShowing()).toBe(false);
  expect(store.standaloneLeave()).toBe(null);
  expect(store.standaloneUnsaved()).toBe(true);

  // Selecting a terminal in a group while StandaloneEditor is visible also stays non-blocking.
  store.showEditor();
  store.select(groupTab);
  expect(store.workspaceKey()).toBe("termlevel");
  expect(store.activeId()).toBe(groupTab);
  expect(store.standaloneLeave()).toBe(null);

  // Explicitly closing the hidden dirty StandaloneEditor reveals it and prompts.
  expect(store.closeEditor()).toBe(false);
  expect(store.editorShowing()).toBe(true);
  expect(store.standaloneLeave()?.action).toBe("close");
  store.releaseStandaloneEditor();
  expect(store.standaloneEditor().open).toBe(false);
});

test("requestAppQuit guards hidden and visible dirty Files and StandaloneEditor sequentially", () => {
  const store = createWorkspace();
  expect(store.requestAppQuit()).toBe(true);

  store.openFiles("termlevel");
  store.setGroupDirtyPaths("termlevel", new Set(["a.ts"]));
  // Hide Files behind a terminal — quit must still detect and reveal it.
  const tabA = store.tabs().find((tab) => tab.groupId === "termlevel")!.id;
  store.select(tabA);
  expect(store.filesShowing()).toBe(false);

  expect(store.requestAppQuit()).toBe(false);
  expect(store.filesShowing()).toBe(true);
  expect(store.filesLeave()?.action).toBe("quit");
  store.filesLeave.set(null);
  store.setGroupDirtyPaths("termlevel", new Set());
  expect(store.requestAppQuit()).toBe(true);

  // Dirty StandaloneEditor + dirty hidden group Editor chain sequentially on quit.
  store.setGroupDirtyPaths("termlevel", new Set(["a.ts"]));
  store.openEditorFile("/tmp/draft.md");
  store.standaloneUnsaved.set(true);
  let quitProceeded = 0;
  expect(store.requestAppQuit(() => { quitProceeded++; })).toBe(false);
  expect(store.editorShowing()).toBe(true);
  expect(store.standaloneLeave()?.action).toBe("quit");
  const afterStandalone = store.standaloneLeave()?.then;
  store.standaloneLeave.set(null);
  store.standaloneUnsaved.set(false);
  afterStandalone?.();
  expect(quitProceeded).toBe(0);
  expect(store.filesShowing()).toBe(true);
  expect(store.filesLeave()?.action).toBe("quit");
  const afterFiles = store.filesLeave()?.then;
  store.filesLeave.set(null);
  store.setGroupDirtyPaths("termlevel", new Set());
  afterFiles?.();
  expect(quitProceeded).toBe(1);
});

test("opening past 32 tabs never silently evicts a dirty tab and background exits preserve StandaloneEditor", () => {
  const store = createWorkspace();
  store.openFiles("termlevel");
  store.openFilesTab("termlevel", "dirty-0.ts");
  store.filesDirtyPaths.set(new Set(["dirty-0.ts"]));
  for (let i = 1; i <= 35; i++) {
    store.openFilesTab("termlevel", `clean-${i}.ts`);
  }
  const tabs = store.files()["termlevel"].openTabs;
  expect(tabs).toContain("dirty-0.ts");
  expect(tabs.length).toBe(32);

  // Same for standalone editor.
  store.filesDirtyPaths.set(new Set());
  store.openEditorFile("/tmp/dirty-0.ts");
  store.standaloneDirtyPaths.set(new Set(["/tmp/dirty-0.ts"]));
  for (let i = 1; i <= 35; i++) {
    store.openEditorFile(`/tmp/clean-${i}.ts`);
  }
  const standaloneTabs = store.standaloneEditor().openTabs;
  expect(standaloneTabs).toContain("/tmp/dirty-0.ts");
  expect(standaloneTabs.length).toBe(32);

  // A background shell exiting must not dismiss StandaloneEditor.
  const bg = store.addTab(null, false, "/tmp");
  store.closeCleanExit(bg);
  expect(store.editorShowing()).toBe(true);
});

test("opening past 32 tabs never silently evicts a pinned tab", () => {
  const store = createWorkspace();
  store.openFiles("termlevel");
  store.openFilesTab("termlevel", "pinned-0.ts");
  store.session.togglePinnedTab("termlevel", "pinned-0.ts");
  for (let i = 1; i <= 35; i++) {
    store.openFilesTab("termlevel", `clean-${i}.ts`);
  }
  const tabs = store.files()["termlevel"].openTabs;
  expect(tabs).toContain("pinned-0.ts");
  expect(tabs.length).toBe(32);

  store.openEditorFile("/tmp/pinned-0.ts");
  store.session.togglePinnedTab("\0standalone", "/tmp/pinned-0.ts");
  for (let i = 1; i <= 35; i++) {
    store.openEditorFile(`/tmp/clean-${i}.ts`);
  }
  const standaloneTabs = store.standaloneEditor().openTabs;
  expect(standaloneTabs).toContain("/tmp/pinned-0.ts");
  expect(standaloneTabs.length).toBe(32);
});

test("ungroup guards dirty Files edits and requestAppQuit preserves custom quit callbacks", () => {
  const store = createWorkspace();
  store.openFiles("termlevel");
  store.filesUnsaved.set(true);

  // Ungrouping while Files is dirty must block instead of silently forgetting edits.
  store.ungroup("termlevel");
  expect(store.group("termlevel")).toBeDefined();
  expect(store.filesLeave()?.action).toBe("close");
  store.releaseFiles();
  expect(store.group("termlevel")).toBeUndefined();

  // Re-open standalone with unsaved edits and verify requestAppQuit retains onProceed callback.
  let quitProceeded = 0;
  store.openEditorFile("/tmp/draft.md");
  store.standaloneUnsaved.set(true);
  expect(store.requestAppQuit(() => { quitProceeded++; })).toBe(false);
  expect(store.standaloneLeave()?.action).toBe("quit");
  store.standaloneLeave()?.then?.();
  expect(quitProceeded).toBe(1);
});

test("unsaved indicator stays scoped to the dirty group when multiple group editors are open", () => {
  const store = createWorkspace();
  const groupB = store.addGroup("/tmp/other");
  const groupC = store.addGroup("/tmp/third");

  // Open Editor in three groups so each retains `showing: true`.
  store.openFiles("termlevel");
  store.openFiles(groupB);
  store.openFiles(groupC);
  expect(store.files()["termlevel"]?.showing).toBe(true);
  expect(store.files()[groupB]?.showing).toBe(true);
  expect(store.files()[groupC]?.showing).toBe(true);
  expect(store.workspaceKey()).toBe(groupC);

  // Per-group dirty tracking only marks the edited group.
  store.setGroupDirtyPaths(groupC, new Set(["notes.md"]));
  expect(store.groupHasUnsaved(groupC)).toBe(true);
  expect(store.groupHasUnsaved(groupB)).toBe(false);
  expect(store.groupHasUnsaved("termlevel")).toBe(false);

  // Even legacy global `filesUnsaved` / `filesDirtyPaths` writes must stay scoped
  // to the active workspace group rather than bleeding into other open editors.
  store.setGroupDirtyPaths(groupC, new Set());
  store.filesUnsaved.set(true);
  store.filesDirtyPaths.set(new Set(["draft.md"]));
  expect(store.groupHasUnsaved(groupC)).toBe(true);
  expect(store.groupHasUnsaved(groupB)).toBe(false);
  expect(store.groupHasUnsaved("termlevel")).toBe(false);
});

test("mounted sidebar only shows the unsaved dot on the group whose editor was modified", async () => {
  const app = await open("./fixtures/MultiGroupDirtyFixture.tsx", {
    platform: "macos",
    width: 1200,
    height: 780,
    colorScheme: "dark",
    modules: { "termlevel/native": { "Runtime.previewMode": true } },
  });
  try {
    await app.waitFor("id:files-tab-termlevel");
    await app.waitFor("id:files-view");
    await app.waitFor("id:files-editor");
    expect(app.shows("id:files-tab-dirty-termlevel")).toBe(false);

    // Edit the active second group's editor buffer.
    await app.type("id:files-editor", " edited");
    await app.waitUntil(() => app.shows("id:files-tab-dirty-group-1"));

    // Only the edited group shows the dirty indicator; Termlevel's editor tab stays clean.
    expect(app.shows("id:files-tab-dirty-group-1")).toBe(true);
    expect(app.shows("id:files-tab-dirty-termlevel")).toBe(false);
  } finally {
    app.dispose();
  }
});
