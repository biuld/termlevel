import { expect, open, test } from "nsh/test";

const options = { platform: "macos" as const, width: 1100, height: 520 };

test("auto-reveal expands nested folders on tab switch, scrolls deep rows into view, respects disabled setting, and supports manual locate and Reveal in Files", async () => {
  const app = await open("./fixtures/RevealInTreeFixture.tsx", options);
  try {
    await app.waitFor("id:file-a");
    expect(app.shows("id:file-a-b-deep-ts")).toBe(false);

    // Switching to a nested tab auto-expands ancestor folders and reveals the row.
    await app.press("id:editor-tab-a-b-deep-ts");
    await app.waitFor("id:file-a-b-deep-ts");
    expect(app.shows("id:file-a-b-sibling-ts")).toBe(true);

    // Manually collapsing folders does not fight the user by re-expanding.
    await app.press("id:collapse-all");
    await app.waitUntil(() => !app.shows("id:file-a-b-deep-ts"));

    // Manual Locate button re-expands and reveals the active file.
    await app.press("id:files-locate");
    await app.waitFor("id:file-a-b-deep-ts");

    // Auto-reveal does not silently turn on showHidden for hidden paths on tab switch.
    await app.press("id:editor-tab--hidden-secret-ts");
    await app.waitFor("text:content of .hidden/secret.ts");
    expect(app.texts()).toContain("hidden:off");
    expect(app.shows("id:file--hidden-secret-ts")).toBe(false);

    // Manual Locate on a hidden file enables showHidden and reveals it.
    await app.press("id:files-locate");
    await app.waitFor("id:file--hidden-secret-ts");
    expect(app.texts()).toContain("hidden:on");

    // Disable auto-reveal: switching tabs no longer expands collapsed folders.
    await app.press("id:toggle-auto-reveal");
    await app.waitFor("text:auto:off");
    await app.press("id:collapse-all");
    await app.waitUntil(() => !app.shows("id:file-z-last-ts"));
    await app.press("id:editor-tab-z-last-ts");
    await app.waitFor("text:content of z/last.ts");
    expect(app.shows("id:file-z-last-ts")).toBe(false);

    // Hide the sidebar and use the tab menu's "Reveal in Files" to open the tree,
    // expand `z`, and scroll `z/last.ts` (past 28 directories) into the tree viewport.
    await app.press("id:files-toggle-tree");
    await app.waitUntil(() => !app.shows("id:files-tree-pane"));
    await app.press("id:editor-tab-actions");
    await app.chooseMenuItem("Reveal in Files");
    await app.waitFor("id:files-tree-pane");
    await app.waitFor("id:file-z-last-ts");
    const pane = app.layout("id:files-tree-pane")!;
    const row = app.layout("id:file-z-last-ts")!;
    expect(row.y).toBeGreaterThanOrEqual(pane.y);
    expect(row.y + row.height).toBeLessThanOrEqual(pane.y + pane.height + 1);

    // Switching sidebar to Changes mode and invoking "Reveal in Files" on an inactive tab switches back to Files and reveals it.
    await app.press("id:collapse-all");
    await app.press("id:mode-changes");
    await app.waitUntil(() => !app.shows("id:files-locate"));
    await app.rightClick("id:editor-tab-a-b-deep-ts");
    await app.chooseMenuItem("Reveal in Files");
    await app.waitFor("id:files-locate");
    await app.waitFor("id:file-a-b-deep-ts");
  } finally { app.dispose(); }
});
