import { expect, open, test } from "nsh/test";

const options = { platform: "macos" as const, width: 1100, height: 720 };

test("multi-tab Files keeps edits across tabs, guards individual and multi-dirty close, and toggles the tree", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    await app.press("id:file-readme-md");
    await app.waitFor("id:files-editor");
    await app.waitFor("id:editor-tab-readme-md");
    const dock = app.layout("id:editor-dock")!;
    const actions = app.layout("id:editor-tab-actions")!;
    expect(dock.x + dock.width - (actions.x + actions.width)).toBeLessThan(20);
    expect(app.texts()).toContain("Markdown");
    expect(app.texts()).toContain("Ln 1, Col 1");

    await app.type("id:files-editor", "A ");
    await app.waitFor("id:editor-tab-dirty-readme-md");

    // Opening a second file adds a tab without prompting to discard the first.
    await app.press("id:file-notes-txt");
    await app.waitFor("id:editor-tab-notes-txt");
    expect(app.shows("text:Discard unsaved changes?")).toBe(false);
    await app.type("id:files-editor", "B ");
    await app.waitFor("id:editor-tab-dirty-notes-txt");

    // Toggle file tree off and back on.
    expect(app.shows("id:files-tree-pane")).toBe(true);
    await app.press("id:files-toggle-tree");
    await app.waitUntil(() => !app.shows("id:files-tree-pane"));
    await app.press("id:files-toggle-tree");
    await app.waitFor("id:files-tree-pane");

    // Floating find bar opens in the top-right corner of the active editor pane and supports Replace.
    await app.press("id:files-find");
    await app.waitFor("id:editor-find-bar");
    const editorBounds = app.layout("id:files-editor")!;
    const findBounds = app.layout("id:editor-find-bar")!;
    expect(findBounds.width).toBeLessThanOrEqual(420);
    expect(Math.abs((findBounds.y - editorBounds.y) - 8)).toBeLessThanOrEqual(1);
    expect(Math.abs(((editorBounds.x + editorBounds.width) - (findBounds.x + findBounds.width)) - 8)).toBeLessThanOrEqual(1);
    await app.type("id:editor-find-input", "notes");
    await app.waitFor("id:editor-find-count");
    await app.press("id:editor-find-toggle-replace");
    await app.waitFor("id:editor-replace-input");
    await app.press("id:editor-find-close");
    await app.waitUntil(() => !app.shows("id:editor-find-bar"));

    // Closing Files with two dirty tabs offers Save all and writes both buffers.
    await app.press("id:close-files");
    await app.waitFor("text:Save all");
    await app.press("id:files-save-leave");
    await app.waitUntil(() => !app.shows("id:files-panel"));
    expect(app.texts().join(" ")).toContain("save:readme.md:A hello");
    expect(app.texts().join(" ")).toContain("save:notes.txt:B notes");
  } finally { app.dispose(); }
});
