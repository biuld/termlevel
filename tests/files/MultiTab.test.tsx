import { expect, open, test } from "nsh/test";
import { createEditorFind, normalizeFindSeed } from "../../ui/files/editor";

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

    // Toggle file tree off and back on: collapsed toggle renders in the top-left tab bar prefix.
    expect(app.shows("id:files-tree-pane")).toBe(true);
    expect(app.shows("id:editor-tab-bar-prefix")).toBe(false);
    await app.press("id:files-toggle-tree");
    await app.waitUntil(() => !app.shows("id:files-tree-pane"));
    await app.waitFor("id:editor-tab-bar-prefix");
    const prefix = app.layout("id:editor-tab-bar-prefix")!;
    const firstTab = app.layout("id:editor-tab-readme-md")!;
    expect(prefix.x + prefix.width).toBeLessThanOrEqual(firstTab.x + 1);
    await app.press("id:files-toggle-tree");
    await app.waitFor("id:files-tree-pane");
    expect(app.shows("id:editor-tab-bar-prefix")).toBe(false);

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

test("editor tab menu supports Close tabs to the left, Close tabs to the right, and Close all tabs with dirty guards and split scoping", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    // Open four tabs in order: readme.md, notes.txt, page.html, drawing.svg.
    for (const id of ["file-readme-md", "file-notes-txt", "file-page-html", "file-drawing-svg"]) {
      await app.press(`id:${id}`);
    }
    await app.waitFor("id:editor-tab-drawing-svg");

    // Leftmost tab disables "Close tabs to the left"; rightmost tab disables "Close tabs to the right".
    await app.rightClick("id:editor-tab-readme-md");
    expect(app.menu()?.find((item) => item.label === "Close tabs to the left")?.disabled).toBe(true);
    expect(app.menu()?.find((item) => item.label === "Close tabs to the right")?.disabled).toBe(false);
    expect(app.menu()?.find((item) => item.label === "Close all tabs")?.disabled).toBe(false);
    await app.closeMenu();

    await app.rightClick("id:editor-tab-drawing-svg");
    expect(app.menu()?.find((item) => item.label === "Close tabs to the left")?.disabled).toBe(false);
    expect(app.menu()?.find((item) => item.label === "Close tabs to the right")?.disabled).toBe(true);
    await app.closeMenu();

    // Dirty notes.txt, then Close tabs to the left of page.html: readme.md closes immediately, notes.txt prompts.
    await app.press("id:editor-tab-notes-txt");
    await app.waitFor("id:files-editor");
    await app.type("id:files-editor", "edited ");
    await app.waitFor("id:editor-tab-dirty-notes-txt");

    await app.rightClick("id:editor-tab-page-html");
    await app.chooseMenuItem("Close tabs to the left");
    await app.waitFor("text:Save changes to notes.txt?");
    expect(app.shows("id:editor-tab-readme-md")).toBe(false);
    expect(app.shows("id:editor-tab-notes-txt")).toBe(true);
    await app.press("id:files-discard");
    await app.waitUntil(() => !app.shows("id:editor-tab-notes-txt"));
    expect(app.shows("id:editor-tab-page-html")).toBe(true);
    expect(app.shows("id:editor-tab-drawing-svg")).toBe(true);

    // Open diagram.mmd, then Close tabs to the right of page.html.
    await app.press("id:file-diagram-mmd");
    await app.waitFor("id:editor-tab-diagram-mmd");
    await app.rightClick("id:editor-tab-page-html");
    await app.chooseMenuItem("Close tabs to the right");
    await app.waitUntil(() => !app.shows("id:editor-tab-drawing-svg") && !app.shows("id:editor-tab-diagram-mmd"));
    expect(app.shows("id:editor-tab-page-html")).toBe(true);

    // Split notes.txt to the right while the sidebar is collapsed: the expand prefix stays on the top-left pane only.
    await app.press("id:file-notes-txt");
    await app.waitFor("id:editor-tab-notes-txt");
    await app.press("id:files-toggle-tree");
    await app.waitFor("id:editor-tab-bar-prefix");
    await app.rightClick("id:editor-tab-notes-txt");
    await app.chooseMenuItem("Split right");
    await app.waitFor("id:editor-tab-bar-prefix");
    const prefixInSplit = app.layout("id:editor-tab-bar-prefix")!;
    const leftTab = app.layout("id:editor-tab-page-html")!;
    const rightTab = app.layout("id:editor-tab-notes-txt")!;
    expect(prefixInSplit.x + prefixInSplit.width).toBeLessThanOrEqual(leftTab.x + 1);
    expect(rightTab.x).toBeGreaterThan(leftTab.x + leftTab.width);
    await app.press("id:files-toggle-tree");
    await app.waitFor("id:files-tree-pane");
    await app.press("id:file-readme-md");
    await app.waitFor("id:editor-tab-readme-md");

    await app.rightClick("id:editor-tab-notes-txt");
    expect(app.menu()?.find((item) => item.label === "Close tabs to the left")?.disabled).toBe(true);
    expect(app.menu()?.find((item) => item.label === "Close tabs to the right")?.disabled).toBe(false);
    await app.chooseMenuItem("Close all tabs");
    await app.waitUntil(() => !app.shows("id:editor-tab-notes-txt") && !app.shows("id:editor-tab-readme-md"));
    expect(app.shows("id:editor-tab-page-html")).toBe(true);

    // Close all tabs on the remaining pane empties the dock.
    await app.rightClick("id:editor-tab-page-html");
    await app.chooseMenuItem("Close all tabs");
    await app.waitFor("text:Select a file to edit it.");
    expect(app.shows("id:editor-tab-page-html")).toBe(false);
  } finally { app.dispose(); }
});

test("pinning editor tabs keeps them grouped on the left and protects them from bulk close actions", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    for (const id of ["file-readme-md", "file-notes-txt", "file-page-html", "file-drawing-svg"]) {
      await app.press(`id:${id}`);
    }
    await app.waitFor("id:editor-tab-drawing-svg");

    // Pin page.html: moves to the leftmost position and shows the pin icon instead of close.
    await app.rightClick("id:editor-tab-page-html");
    await app.chooseMenuItem("Pin tab");
    await app.waitFor("id:editor-tab-pinned-page-html");
    expect(app.layout("id:editor-tab-page-html")!.x).toBeLessThan(app.layout("id:editor-tab-readme-md")!.x);

    // Close tabs to the left of notes.txt closes readme.md but skips pinned page.html.
    await app.rightClick("id:editor-tab-notes-txt");
    await app.chooseMenuItem("Close tabs to the left");
    await app.waitUntil(() => !app.shows("id:editor-tab-readme-md"));
    expect(app.shows("id:editor-tab-page-html")).toBe(true);
    expect(app.shows("id:editor-tab-notes-txt")).toBe(true);
    expect(app.shows("id:editor-tab-drawing-svg")).toBe(true);

    // Close all tabs closes every unpinned tab while keeping pinned page.html open.
    await app.rightClick("id:editor-tab-notes-txt");
    await app.chooseMenuItem("Close all tabs");
    await app.waitUntil(() => !app.shows("id:editor-tab-notes-txt") && !app.shows("id:editor-tab-drawing-svg"));
    expect(app.shows("id:editor-tab-page-html")).toBe(true);

    // When only pinned tabs remain, Close all tabs is disabled, while Unpin tab / clicking the pin icon unpins it.
    await app.rightClick("id:editor-tab-page-html");
    expect(app.menu()?.find((item) => item.label === "Unpin tab")?.disabled).toBe(false);
    expect(app.menu()?.find((item) => item.label === "Close all tabs")?.disabled).toBe(true);
    await app.closeMenu();

    await app.press("id:editor-tab-unpin-page-html");
    await app.waitUntil(() => !app.shows("id:editor-tab-pinned-page-html"));
    await app.waitFor("id:editor-tab-close-page-html");
  } finally { app.dispose(); }
});

test("external disk change on a dirty tab proactively shows conflict banner and Compare with disk diff dialog", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    await app.press("id:file-readme-md");
    await app.waitFor("id:files-editor");
    await app.type("id:files-editor", "local ");
    await app.waitFor("id:editor-tab-dirty-readme-md");
    expect(app.shows("id:editor-disk-conflict-banner")).toBe(false);

    // Trigger external disk change while buffer is dirty (without pressing Save).
    await app.press("id:external-update-readme");
    await app.waitFor("id:editor-disk-conflict-banner");
    await app.press("id:editor-conflict-compare");
    await app.waitFor("id:disk-compare-diff");

    // Reloading from the compare dialog resolves the conflict and loads the external text.
    await app.press("id:disk-compare-reload");
    await app.waitUntil(() => !app.shows("id:disk-compare-body"));
    await app.waitUntil(() => !app.shows("id:editor-disk-conflict-banner"));
    await app.waitFor("text:# Live disk update");
  } finally { app.dispose(); }
});

test("Files tree inline filter, single-file split view, and Copy relative path work cleanly", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    // Inline tree filter narrows the visible rows and clearing restores them.
    await app.press("id:files-filter-toggle");
    await app.waitFor("id:files-tree-filter");
    await app.type("id:files-tree-filter", "diagram");
    await app.waitUntil(() => app.shows("id:file-diagram-mmd") && !app.shows("id:file-notes-txt"));
    await app.press("id:files-filter-clear");
    await app.waitFor("id:file-notes-txt");
    await app.press("id:files-filter-toggle");

    // With only a single file open, Split right clones it into a side-by-side synchronized view,
    // and the tab context menu offers Copy relative path.
    await app.press("id:file-readme-md");
    await app.waitFor("id:files-editor");
    await app.rightClick("id:editor-tab-readme-md");
    expect(app.menu()?.find((item) => item.label === "Copy relative path")).toBeDefined();
    expect(app.menu()?.find((item) => item.label === "Split right")?.disabled).toBe(false);
    await app.chooseMenuItem("Split right");
    await app.waitFor("id:editor-tab-clone-readme-md");
    await app.waitFor("id:split-clone-pane");

    // Regression guard (longbridge/nsh#4655): after DockArea splits, the left source editor and
    // second-layer buttons (Find, Preview toggle, Save) remain interactive.
    await app.type("id:files-editor", "SYNC ");
    await app.waitUntil(() => app.texts().filter((line) => line.includes("SYNC hello")).length >= 2);
    await app.press("id:files-find");
    await app.waitFor("id:editor-find-bar");
    await app.press("id:editor-find-close");
    await app.waitUntil(() => !app.shows("id:editor-find-bar"));
    await app.press("id:files-preview-toggle");
    await app.waitUntil(() => !app.shows("id:files-editor"));
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:files-editor");
    await app.press("id:files-save");
    await app.waitUntil(() => !app.shows("id:files-save"));
  } finally { app.dispose(); }
});

test("Find and Replace seed query from the active editor selection without clobbering focused find input", async () => {
  expect(normalizeFindSeed("word")).toBe("word");
  expect(normalizeFindSeed("a\nb")).toBeUndefined();
  expect(normalizeFindSeed("x".repeat(600))).toBeUndefined();
  expect(normalizeFindSeed("foo.bar(1)", { escapeRegex: true })).toBe("foo\\.bar\\(1\\)");

  const find = createEditorFind();
  let syncSel = "alpha";
  let asyncSel = "";
  const unregister = find.registerSelectionReader({
    readSync: () => syncSel,
    readAsync: () => Promise.resolve(asyncSel),
  });
  find.openWith();
  expect(find.query()).toBe("alpha");

  // Pressing Find again while the Find input itself is focused preserves user edits.
  find.inputFocused.set(true);
  find.query.set("custom");
  syncSel = "beta";
  find.openWith();
  expect(find.query()).toBe("custom");

  // Leaving the Find input allows a new editor selection to seed Replace as well.
  find.inputFocused.set(false);
  find.openReplace();
  expect(find.query()).toBe("beta");
  expect(find.showReplace()).toBe(true);
  expect(find.consumeReplaceFocus()).toBe(true);

  // Async fallback seeds when sync selection is empty (e.g. LargeFileViewer / preview).
  find.close();
  find.query.set("");
  syncSel = "";
  asyncSel = "gamma";
  find.openWith();
  await Promise.resolve();
  expect(find.query()).toBe("gamma");
  unregister();

  // End-to-end: selecting a word in the native Editor and opening Find auto-populates the Find bar.
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    await app.press("id:file-notes-txt");
    await app.waitFor("id:files-editor");
    await app.type("id:files-editor", "hello ");
    await app.keyboard.press("mod+a");
    await app.waitUntil(() => app.texts().some((t) => t.includes("(11 selected)")));

    await app.press("id:files-find");
    await app.waitFor("id:editor-find-bar");
    await app.waitFor("id:editor-find-count");
    expect(app.value("id:editor-find-input")).toBe("hello notes");
    expect(app.texts()).toContain("1 / 1");
  } finally { app.dispose(); }
});
