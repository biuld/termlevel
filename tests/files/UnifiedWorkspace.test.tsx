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

    // Clicking a directory never opens it as a file tab.
    await app.waitFor("id:file-src");
    await app.press("id:file-src");
    expect(app.shows("id:editor-tab-src")).toBe(false);

    // Open a file and make an unsaved edit.
    await app.waitFor("id:file-README-md");
    await app.press("id:file-README-md");
    await app.waitFor("id:files-editor");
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
    await app.waitFor("id:editor-tab-diff-preview");
    await app.waitFor("id:changes-diff-unified");
    expect(app.count("id:editor-tab-diff-preview")).toBe(1);

    // Pin the README.md diff tab, then select src/app.ts to get a fresh preview tab alongside it.
    await app.press("id:diff-pin-tab");
    await app.waitUntil(() => !app.shows("id:editor-tab-diff-preview"));
    await app.waitFor("id:change-file-src-app-ts");
    await app.press("id:change-file-src-app-ts");
    await app.waitFor("id:editor-tab-diff-preview");
    await app.waitFor("id:changes-open-file");

    // Opening source from Diff opens src/app.ts in the same DockArea.
    await app.press("id:changes-open-file");
    await app.waitFor("id:files-editor");
    expect(app.value("id:files-editor")).toContain("export const version = 1;");

    // Switch to History mode: left sidebar shows full-height Branches & Worktrees,
    // right DockArea automatically opens the wide History graph tab + Commit inspector.
    await app.press("id:editor-mode-history");
    await app.waitFor("id:history-panel");
    await app.waitFor("id:editor-tab-history");
    await app.waitFor("id:history-tab-pane");
    await app.press("id:history-tab-worktrees");
    await app.waitFor("id:history-worktree-list");
    await app.press("id:history-tab-branches");

    await app.waitFor("id:history-commit-aaaaaaa");
    expect(app.texts()).not.toContain("Git query cancelled.");
    await app.press("id:history-commit-aaaaaaa");
    await app.waitFor("id:history-commit-inspector");
    await app.waitFor("id:history-file-src-util-ts");

    // Clicking a changed file in the Commit inspector opens the Commit Diff preview tab in DockArea.
    await app.press("id:history-file-src-util-ts");
    await app.waitFor("id:editor-tab-commit-preview");
    await app.waitFor("id:commit-diff-unified");
    await app.waitFor("id:commit-pin-tab");
    await app.press("id:commit-pin-tab");
    await app.waitUntil(() => !app.shows("id:editor-tab-commit-preview"));

    // Return to the History graph tab, close inspector, then pick another commit to re-open it.
    await app.press("id:editor-tab-history");
    await app.waitFor("id:history-close-inspector");
    await app.press("id:history-close-inspector");
    expect(app.shows("id:history-commit-inspector")).toBe(false);
    await app.press("id:history-commit-bbbbbbb");
    await app.waitFor("id:history-commit-inspector");
    await app.waitFor("id:history-file-README-md");
    await app.press("id:history-file-README-md");
    await app.waitFor("id:editor-tab-commit-preview");

    // Return to README.md tab and verify unsaved draft survived all mode switches.
    await app.press("id:editor-mode-files");
    await app.press("id:file-README-md");
    await app.waitFor("id:files-editor");
    expect(app.value("id:files-editor")).toContain("draft ");
  } finally {
    app.dispose();
  }
});
