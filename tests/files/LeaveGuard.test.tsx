import { expect, test } from "nsh/test";
import { createWorkspace } from "../../ui/workspace/state";

test("switching groups, ungrouped, or terminals blocks when Files has unsaved edits and completes on release", () => {
  const store = createWorkspace();
  const groupB = store.addGroup("/tmp/other");
  const tabB = store.tabs().find((tab) => tab.groupId === groupB)!.id;
  const looseTab = store.addTab(null, false, "/tmp");

  store.openFiles("termlevel");
  store.openFilesTab("termlevel", "readme.md");
  store.filesUnsaved.set(true);

  // Switching to another group must block instead of silently dropping edits.
  store.selectGroup(groupB);
  expect(store.workspaceKey()).toBe("termlevel");
  expect(store.filesShowing()).toBe(true);
  expect(store.filesLeave()?.action).toBe("switch");
  store.releaseFiles();
  expect(store.workspaceKey()).toBe(groupB);
  // Group A still remembers its Editor view when returning later.
  expect(store.files()["termlevel"]?.showing).toBe(true);

  // Switching to Ungrouped while Files is dirty also blocks and completes on release.
  store.openFiles("termlevel");
  store.filesUnsaved.set(true);
  store.selectUngrouped();
  expect(store.workspaceKey()).toBe("termlevel");
  expect(store.filesLeave()?.action).toBe("switch");
  store.releaseFiles();
  expect(store.workspaceKey()).toBe("");

  // Selecting a terminal in another group blocks on the currently showing Files group.
  store.openFiles("termlevel");
  store.filesUnsaved.set(true);
  store.select(tabB);
  expect(store.workspaceKey()).toBe("termlevel");
  expect(store.filesShowing()).toBe(true);
  expect(store.filesLeave()?.id).toBe("termlevel");
  expect(store.filesLeave()?.action).toBe("switch");
  store.releaseFiles();
  expect(store.workspaceKey()).toBe(groupB);
  expect(store.activeId()).toBe(tabB);

  // Selecting a terminal in the SAME group hides Files after release.
  const tabA = store.tabs().find((tab) => tab.groupId === "termlevel")!.id;
  store.openFiles("termlevel");
  store.filesUnsaved.set(true);
  store.select(tabA);
  expect(store.filesLeave()?.action).toBe("hide");
  store.releaseFiles();
  expect(store.files()["termlevel"]?.showing).toBe(false);
  expect(store.activeId()).toBe(tabA);

  // Selecting an ungrouped terminal blocks too.
  store.openFiles("termlevel");
  store.filesUnsaved.set(true);
  store.select(looseTab);
  expect(store.workspaceKey()).toBe("termlevel");
  expect(store.filesLeave()?.id).toBe("termlevel");
  store.releaseFiles();
  expect(store.workspaceKey()).toBe("");
  expect(store.activeId()).toBe(looseTab);
});

test("leaving a dirty StandaloneEditor via group switch or terminal selection is guarded and completes on release", () => {
  const store = createWorkspace();
  const groupTab = store.tabs().find((tab) => tab.groupId === "termlevel")!.id;
  store.openEditorFile("/tmp/draft.md");
  store.standaloneUnsaved.set(true);

  store.selectGroup("termlevel");
  expect(store.workspaceKey()).toBe("");
  expect(store.editorShowing()).toBe(true);
  expect(store.standaloneLeave()?.action).toBe("hide");
  store.releaseStandaloneEditor();
  expect(store.workspaceKey()).toBe("termlevel");
  expect(store.editorShowing()).toBe(false);

  // Re-open standalone, mark dirty, and select a terminal in a group.
  store.showEditor();
  store.standaloneUnsaved.set(true);
  store.select(groupTab);
  expect(store.editorShowing()).toBe(true);
  expect(store.standaloneLeave()?.action).toBe("hide");
  store.releaseStandaloneEditor();
  expect(store.workspaceKey()).toBe("termlevel");
  expect(store.activeId()).toBe(groupTab);
});

test("requestAppQuit guards dirty Files and StandaloneEditor centrally", () => {
  const store = createWorkspace();
  expect(store.requestAppQuit()).toBe(true);

  store.openFiles("termlevel");
  store.filesUnsaved.set(true);
  expect(store.requestAppQuit()).toBe(false);
  expect(store.filesLeave()?.action).toBe("quit");
  store.filesLeave.set(null);
  store.filesUnsaved.set(false);
  expect(store.requestAppQuit()).toBe(true);

  store.openEditorFile("/tmp/draft.md");
  store.standaloneUnsaved.set(true);
  expect(store.requestAppQuit()).toBe(false);
  expect(store.standaloneLeave()?.action).toBe("quit");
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
