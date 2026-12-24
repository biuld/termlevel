import { expect, open, test } from "nsh/test";

const options = {
  platform: "macos" as const,
  width: 1360,
  height: 820,
  colorScheme: "dark" as const,
  modules: { "termlevel/native": { "Runtime.previewMode": true } },
};

test("unified Editor switches Files, Changes, and History while sharing one DockArea and preserving edits", async () => {
  const app = await open("./fixtures/UnifiedEditorFixture.tsx", options);
  try {
    // Single titlebar entry and single sidebar tab; stale directory tab auto-heals.
    await app.press("id:titlebar-editor");
    await app.waitFor("id:files-view");
    await app.waitFor("id:files-tab-termlevel");
    expect(app.shows("id:titlebar-git")).toBe(false);
    await app.waitUntil(() => !app.shows("id:editor-tab-src"));

    // Sidebar toggle sits on the right side of the sidebar header; refresh lives once in the window title bar.
    expect(app.shows("id:files-hidden")).toBe(false);
    expect(app.shows("id:files-refresh")).toBe(false);
    expect(app.shows("id:dashboard-refresh")).toBe(false);
    expect(app.shows("id:history-refresh")).toBe(false);
    expect(app.shows("id:history-tab-refresh")).toBe(false);
    expect(app.shows("id:global-actions >> id:titlebar-refresh")).toBe(true);
    const modeHistory = app.layout("id:editor-mode-history")!;
    const locateBtn = app.layout("id:files-locate")!;
    const toggleBtn = app.layout("id:files-toggle-tree")!;
    const rootTitle = app.layout("id:files-root-title")!;
    expect(toggleBtn.x).toBeGreaterThan(modeHistory.x);
    expect(locateBtn.y).toBeGreaterThan(toggleBtn.y);
    expect(locateBtn.x).toBeGreaterThan(rootTitle.x);
    expect(app.shows("id:file--env")).toBe(false);

    // Enabling Show hidden files in Settings -> Editor immediately reveals dotfiles in the tree.
    await app.press("id:settings");
    await app.press("id:settings-editor");
    await app.waitFor("id:setting-show-hidden-files");
    await app.press("id:setting-show-hidden-files");
    await app.press("label:Close settings");
    await app.waitFor("id:file--env");

    // Clicking a directory never opens it as a file tab.
    await app.waitFor("id:file-src");
    await app.press("id:file-src");
    expect(app.shows("id:editor-tab-src")).toBe(false);

    // Open a file and make an unsaved edit; verify left and right second-layer sub-headers align at 28 pt,
    // and floating symbol outline opens from the breadcrumb trigger (Outline is no longer a sidebar mode tab).
    await app.waitFor("id:file-README-md");
    await app.press("id:file-README-md");
    await app.waitFor("id:files-editor");
    await app.waitFor("id:editor-breadcrumbs");
    expect(app.shows("id:editor-mode-outline")).toBe(false);
    const leftSubheader = app.layout("id:files-subheader")!;
    const rightBreadcrumbs = app.layout("id:editor-breadcrumbs")!;
    expect(Math.abs(leftSubheader.height - rightBreadcrumbs.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(leftSubheader.y - rightBreadcrumbs.y)).toBeLessThanOrEqual(1);
    await app.type("id:files-editor", "draft ");
    expect(app.value("id:files-editor")).toContain("draft ");

    // Switch to Changes mode; folders collapse and expand on click, and single-clicking changed files reuses the diff preview tab.
    await app.press("id:editor-mode-changes");
    await app.waitFor("id:changes-sidebar");
    await app.waitFor("id:change-dir-src");
    await app.waitFor("id:change-file-src-app-ts");
    expect(app.shows("label:material-icon:folder-src-open")).toBe(true);
    await app.press("id:change-dir-src");
    await app.waitUntil(() => !app.shows("id:change-file-src-app-ts"));
    await app.waitFor("label:material-icon:folder-src");
    await app.press("id:change-dir-src");
    await app.waitFor("id:change-file-src-app-ts");
    await app.waitFor("label:material-icon:folder-src-open");
    await app.waitFor("id:change-file-README-md");
    await app.press("id:change-file-README-md");
    await app.waitFor("id:editor-tab-diff-README-md");
    await app.waitFor("id:changes-diff-unified");
    expect(app.count("id:editor-tab-diff-README-md")).toBe(1);

    // Switch diff layout to Split via Settings -> Editor, then select src/app.ts to open a second dedicated Diff tab alongside README.md.
    expect(app.shows("id:diff-layout-unified")).toBe(false);
    expect(app.shows("id:diff-layout-split")).toBe(false);
    await app.press("id:settings");
    await app.press("id:settings-editor");
    await app.press("id:setting-diff-layout-split");
    await app.press("label:Close settings");
    await app.waitFor("id:changes-diff-split");
    await app.waitFor("id:change-file-src-app-ts");
    await app.press("id:change-file-src-app-ts");
    await app.waitFor("id:editor-tab-diff-src-app-ts");
    expect(app.shows("id:editor-tab-diff-README-md")).toBe(true);
    await app.waitFor("id:changes-diff-split");
    await app.waitFor("id:changes-open-file");

    // Opening source from Diff opens src/app.ts in the same DockArea and switches the left sidebar to Files.
    await app.press("id:changes-open-file");
    await app.waitFor("id:files-editor");
    expect(app.value("id:files-editor")).toContain("export const version = 1;");
    await app.waitUntil(() => !app.shows("id:changes-sidebar"));
    await app.waitFor("id:files-locate");
    await app.waitFor("id:file-src-app-ts");

    // Double-clicking a changed file in Changes opens its source file on the right and follows in the left Files tree.
    await app.press("id:editor-mode-changes");
    await app.waitFor("id:changes-sidebar");
    await app.waitFor("id:change-file-README-md");
    await app.press("id:change-file-README-md");
    await app.press("id:change-file-README-md");
    await app.waitFor("id:files-editor");
    expect(app.value("id:files-editor")).toContain("draft ");
    await app.waitUntil(() => !app.shows("id:changes-sidebar"));
    await app.waitFor("id:file-README-md");

    // Switch to History mode: left sidebar shows full-height Branches & Worktrees,
    // right DockArea automatically opens the wide History graph tab + Commit inspector.
    await app.press("id:editor-mode-history");
    await app.waitFor("id:history-panel");
    await app.waitFor("id:editor-tab-history");
    await app.waitFor("id:history-tab-pane");
    await app.waitFor("id:history-subheader >> id:history-open-tab");

    // Closing the History tab while staying in History mode can reopen it directly
    // from the History sub-header button, branch context menu "Open history", or "Filter history by <branch>".
    await app.press("id:editor-tab-close--history");
    await app.waitUntil(() => !app.shows("id:editor-tab-history"));
    await app.press("id:history-subheader >> id:history-open-tab");
    await app.waitFor("id:editor-tab-history");
    await app.waitFor("id:history-tab-pane");

    await app.press("id:editor-tab-close--history");
    await app.waitUntil(() => !app.shows("id:editor-tab-history"));
    await app.waitFor("id:history-branch-refs-heads-main");
    await app.rightClick("id:history-branch-refs-heads-main");
    await app.chooseMenuItem("Open history");
    await app.waitFor("id:editor-tab-history");
    await app.waitFor("id:history-tab-pane");

    await app.press("id:editor-tab-close--history");
    await app.waitUntil(() => !app.shows("id:editor-tab-history"));
    await app.rightClick("id:history-branch-refs-heads-main");
    await app.chooseMenuItem("Filter history by main");
    await app.waitFor("id:editor-tab-history");
    await app.waitFor("id:history-filter-branch >> text:main");
    await app.press("id:history-filter-clear");

    // History sidebar focuses on Branches & Tags; worktrees are managed via the unified Worktree context bar.
    expect(app.shows("id:history-tab-worktrees")).toBe(false);

    // Floating History search overlay matches the top-right find bar pattern and filters commits.
    await app.press("id:history-search-open");
    await app.waitFor("id:history-search-bar");
    await app.type("id:history-search", "Initial");
    await app.waitFor("id:history-commit-bbbbbbb");
    await app.press("id:history-search-close");
    await app.waitUntil(() => !app.shows("id:history-search-bar"));

    await app.waitFor("id:history-commit-aaaaaaa");
    expect(app.texts()).not.toContain("Git query cancelled.");
    await app.press("id:history-commit-aaaaaaa");
    await app.waitFor("id:history-commit-inspector");
    await app.waitFor("id:history-file-src-util-ts");

    // Single-clicking a changed file selects it while staying on History;
    // double-clicking opens a dedicated Commit Diff tab sharing the Split diff layout.
    expect(app.shows("id:history-file-view-toggle")).toBe(false);
    await app.press("id:history-file-src-util-ts");
    expect(app.shows("id:editor-tab-commit-aaaaaaa-src-util-ts")).toBe(false);
    await app.press("id:history-file-src-util-ts");
    await app.waitFor("id:editor-tab-commit-aaaaaaa-src-util-ts");
    await app.waitFor("id:commit-diff-split");
    expect(app.shows("id:commit-diff-unified")).toBe(false);
    expect(app.count("id:commit-diff-split")).toBe(1);

    // Return to the History graph tab, close inspector, then pick another commit to re-open it.
    await app.press("id:editor-tab-history");
    await app.waitFor("id:history-close-inspector");
    await app.press("id:history-close-inspector");
    expect(app.shows("id:history-commit-inspector")).toBe(false);
    await app.press("id:history-commit-bbbbbbb");
    await app.waitFor("id:history-commit-inspector");
    await app.waitFor("id:history-file-README-md");
    await app.press("id:history-file-README-md");
    await app.press("id:history-file-README-md");
    await app.waitFor("id:editor-tab-commit-bbbbbbb-README-md");
    expect(app.shows("id:editor-tab-commit-aaaaaaa-src-util-ts")).toBe(true);

    // Opening source from Commit Diff switches both the right tab and left sidebar to Files, preserving the unsaved draft.
    await app.waitFor("id:commit-open-file");
    await app.press("id:commit-open-file");
    await app.waitFor("id:files-editor");
    expect(app.value("id:files-editor")).toContain("draft ");
    await app.waitUntil(() => !app.shows("id:history-panel"));
    await app.waitFor("id:file-README-md");
    await app.press("id:files-save");
    await app.waitUntil(() => !app.shows("id:files-save"));

    // Activate History tab and close the commit inspector, then unmount FilesPanel by opening
    // a terminal tab and return to Editor: virtual tabs, active virtual tab, inspector state,
    // and unified split diff layout all survive the round-trip via SessionStore.
    await app.press("id:editor-tab-history");
    await app.waitFor("id:history-close-inspector");
    await app.press("id:history-close-inspector");
    expect(app.shows("id:history-commit-inspector")).toBe(false);
    await app.press("id:titlebar-new-terminal");
    await app.waitUntil(() => !app.shows("id:files-view"));
    await app.press("id:files-tab-termlevel");
    await app.waitFor("id:files-view");
    await app.waitFor("id:editor-tab-history");
    await app.waitFor("id:history-tab-pane");
    expect(app.shows("id:history-commit-inspector")).toBe(false);
    expect(app.shows("id:editor-tab-commit-bbbbbbb-README-md")).toBe(true);
    await app.press("id:editor-tab-commit-bbbbbbb-README-md");
    await app.waitFor("id:commit-diff-split");

    // Right-clicking a file in the Files tree ("Show Git History") opens the History tab
    // filtered to that file path, and clearing the path chip restores full history.
    await app.waitFor("id:file-README-md");
    await app.rightClick("id:file-README-md");
    await app.chooseMenuItem("Show Git History");
    await app.waitFor("id:history-tab-pane");
    await app.waitFor("id:history-filter-path");
    expect(app.shows("id:history-filter-path >> text:README.md")).toBe(true);
    await app.waitFor("id:history-commit-bbbbbbb");
    await app.waitUntil(() => !app.shows("id:history-commit-aaaaaaa"));
    await app.press("id:history-filter-path-clear");
    await app.waitUntil(() => !app.shows("id:history-filter-path"));
    await app.waitFor("id:history-commit-aaaaaaa");

    // Multi-selecting two commits switches the History inspector into 2-commit Compare mode,
    // and double-clicking a compared file opens its RevisionComparePane diff tab.
    await app.press("id:history-commit-bbbbbbb");
    await app.rightClick("id:history-commit-aaaaaaa");
    await app.chooseMenuItem("Add to selection");
    await app.waitFor("id:history-compare-inspector");
    await app.waitFor("id:history-compare-file-src-util-ts");
    await app.press("id:history-compare-file-src-util-ts");
    await app.press("id:history-compare-file-src-util-ts");
    await app.waitFor("id:revision-compare-pane");
    await app.waitFor("id:compare-diff-prev-hunk");
    await app.waitFor("id:compare-diff-next-hunk");

    // Right-clicking a file in the Files tree ("Compare with Branch or Tag…") opens the branch picker
    // and launches a working-tree comparison tab.
    await app.rightClick("id:file-README-md");
    await app.chooseMenuItem("Compare with Branch or Tag…");
    await app.waitFor("id:branch-compare-search");
    await app.press("id:branch-compare-item-refs-remotes-origin-main");
    await app.waitFor("id:editor-tab-compare-origin-main-README-md");
    await app.waitFor("id:revision-compare-range >> text:Working Tree");

    // Status bar hosts the IDEA-style clickable Git branch switcher widget from any Editor mode.
    await app.waitFor("id:editor-status-branch");
    expect(app.shows("id:editor-status-branch >> text:main")).toBe(true);
    await app.press("id:editor-status-branch");
    await app.waitFor("id:status-branch-popover");
    await app.waitFor("id:status-branch-search");
    await app.waitFor("id:status-branch-item-refs-heads-main");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:status-branch-popover"));

    // Changes tree context menu supports Show File History, and History sidebar supports branch search filtering.
    await app.press("id:editor-mode-changes");
    await app.waitFor("id:change-file-src-app-ts");
    await app.rightClick("id:change-file-src-app-ts");
    await app.chooseMenuItem("Show File History");
    await app.waitFor("id:history-filter-path >> text:app.ts");
    await app.press("id:editor-mode-history");
    await app.waitFor("id:history-branches-search-toggle");
    await app.press("id:history-branches-search-toggle");
    await app.waitFor("id:history-branches-search");
    await app.type("id:history-branches-search", "origin");
    await app.waitFor("id:history-branch-refs-remotes-origin-main");
    expect(app.shows("id:history-branch-refs-heads-main")).toBe(false);
  } finally {
    app.dispose();
  }
});
