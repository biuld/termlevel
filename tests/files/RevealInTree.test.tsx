import { expect, open, test } from "nsh/test";

const options = { platform: "macos" as const, width: 1100, height: 520 };

function assertCenteredInTree(app: Awaited<ReturnType<typeof open>>, rowSelector: string) {
  const pane = app.layout("id:files-tree-pane")!;
  const row = app.layout(rowSelector)!;
  expect(pane).not.toBeNull();
  expect(row).not.toBeNull();
  // Tree body sits below the 36 pt sidebar header.
  const bodyTop = pane.y + 36;
  const bodyHeight = pane.height - 36;
  const bodyCenter = bodyTop + bodyHeight / 2;
  const rowCenter = row.y + row.height / 2;
  expect(row.y).toBeGreaterThanOrEqual(bodyTop);
  expect(row.y + row.height).toBeLessThanOrEqual(pane.y + pane.height + 1);
  // Centered rather than pinned at the top or bottom edge.
  expect(Math.abs(rowCenter - bodyCenter)).toBeLessThan(80);
}

test("auto-focus expands nested folders on tab switch, centers deep rows in the Files tree, respects disabled setting, and supports manual locate and Reveal in Files", async () => {
  const app = await open("./fixtures/RevealInTreeFixture.tsx", options);
  try {
    await app.waitFor("id:file-root-ts");
    expect(app.shows("id:file-a-b-deep-ts")).toBe(false);

    // Switching to a nested tab auto-expands ancestor folders and focuses the row.
    await app.press("id:editor-tab-a-b-deep-ts");
    await app.waitFor("id:file-a-b-deep-ts");
    expect(app.shows("id:file-a-b-sibling-ts")).toBe(true);

    // Manually collapsing folders does not fight the user by re-expanding.
    await app.press("id:collapse-all");
    await app.waitUntil(() => !app.shows("id:file-a-b-deep-ts"));

    // Manual Locate button re-expands and focuses the active file.
    await app.press("id:files-locate");
    await app.waitFor("id:file-a-b-deep-ts");

    // Switching to a mid-tree file with auto-focus enabled centers it in the tree viewport.
    await app.press("id:editor-tab-m-mid-ts");
    await app.waitFor("id:file-m-mid-ts");
    await app.waitUntil(() => {
      const pane = app.layout("id:files-tree-pane");
      const row = app.layout("id:file-m-mid-ts");
      if (!pane || !row) return false;
      const bodyCenter = pane.y + 36 + (pane.height - 36) / 2;
      return Math.abs(row.y + row.height / 2 - bodyCenter) < 80;
    });
    assertCenteredInTree(app, "id:file-m-mid-ts");

    // Auto-focus does not silently turn on showHidden for hidden paths on tab switch.
    await app.press("id:editor-tab--hidden-secret-ts");
    await app.waitFor("text:content of .hidden/secret.ts");
    expect(app.texts()).toContain("hidden:off");
    expect(app.shows("id:file--hidden-secret-ts")).toBe(false);

    // Manual Locate on a hidden file enables showHidden and reveals it.
    await app.press("id:files-locate");
    await app.waitFor("id:file--hidden-secret-ts");
    expect(app.texts()).toContain("hidden:on");

    // Disable auto-focus: switching tabs no longer expands collapsed folders.
    await app.press("id:toggle-auto-focus");
    await app.waitFor("text:auto:off");
    await app.press("id:collapse-all");
    await app.waitUntil(() => !app.shows("id:file-m-mid-ts"));
    await app.press("id:editor-tab-m-mid-ts");
    await app.waitFor("text:content of m/mid.ts");
    expect(app.shows("id:file-m-mid-ts")).toBe(false);

    // Manual Locate button centers `m/mid.ts` in the middle of the tree viewport (not pinned at the bottom).
    await app.press("id:files-locate");
    await app.waitFor("id:file-m-mid-ts");
    await app.waitUntil(() => {
      const pane = app.layout("id:files-tree-pane");
      const row = app.layout("id:file-m-mid-ts");
      if (!pane || !row) return false;
      const bodyCenter = pane.y + 36 + (pane.height - 36) / 2;
      return Math.abs(row.y + row.height / 2 - bodyCenter) < 80;
    });
    assertCenteredInTree(app, "id:file-m-mid-ts");

    // Re-enabling auto-focus immediately focuses and centers the currently active collapsed file.
    await app.press("id:collapse-all");
    await app.waitUntil(() => !app.shows("id:file-m-mid-ts"));
    await app.press("id:toggle-auto-focus");
    await app.waitFor("text:auto:on");
    await app.waitFor("id:file-m-mid-ts");
    await app.waitUntil(() => {
      const pane = app.layout("id:files-tree-pane");
      const row = app.layout("id:file-m-mid-ts");
      if (!pane || !row) return false;
      const bodyCenter = pane.y + 36 + (pane.height - 36) / 2;
      return Math.abs(row.y + row.height / 2 - bodyCenter) < 80;
    });
    assertCenteredInTree(app, "id:file-m-mid-ts");

    // Hide the sidebar and use the tab menu's "Reveal in Files" to open the tree,
    // expand `z`, and bring `z/last.ts` into the tree viewport.
    await app.press("id:toggle-auto-focus");
    await app.waitFor("text:auto:off");
    await app.press("id:collapse-all");
    await app.press("id:editor-tab-z-last-ts");
    await app.waitFor("text:content of z/last.ts");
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

    // Explicit external reveal (e.g. Changes double-click / Open source file) switches from Changes to Files
    // and scrolls the target file into view even while auto-focus is disabled.
    await app.press("id:collapse-all");
    await app.press("id:mode-changes");
    await app.waitUntil(() => !app.shows("id:files-locate"));
    await app.press("id:reveal-last");
    await app.waitFor("id:files-locate");
    await app.waitFor("id:file-z-last-ts");
    const revealedPane = app.layout("id:files-tree-pane")!;
    const revealedRow = app.layout("id:file-z-last-ts")!;
    expect(revealedRow.y).toBeGreaterThanOrEqual(revealedPane.y + 36);
    expect(revealedRow.y + revealedRow.height).toBeLessThanOrEqual(revealedPane.y + revealedPane.height + 1);

    // Switching sidebar to Changes mode and invoking "Reveal in Files" on an inactive tab switches back to Files and reveals it.
    await app.press("id:collapse-all");
    await app.press("id:mode-changes");
    await app.waitUntil(() => !app.shows("id:files-locate"));
    await app.rightClick("id:editor-tab-a-b-deep-ts");
    await app.chooseMenuItem("Reveal in Files");
    await app.waitFor("id:files-locate");
    await app.waitFor("id:file-a-b-deep-ts");

    // Verify top row is never pushed down by a blank gap after revealing near-top rows from a deep scroll.
    const subheader = app.layout("id:files-subheader")!;
    const firstRow = app.layout("id:file-a")!;
    expect(firstRow).not.toBeNull();
    const treeBodyTop = subheader.y + subheader.height;
    expect(firstRow.y).toBeGreaterThanOrEqual(treeBodyTop);
    expect(firstRow.y).toBeLessThanOrEqual(treeBodyTop + 32);
  } finally { app.dispose(); }
});

test("deeply nested files enable horizontal scrolling and keep the revealed filename readable", async () => {
  const deepSlug = `${Array.from({ length: 12 }, (_, i) => `level-${String(i + 1).padStart(2, "0")}`).join("-")}-very-deep-component-tsx`;
  const app = await open("./fixtures/RevealInTreeFixture.tsx", options);
  try {
    await app.waitFor("id:files-tree-hscroll");
    await app.press(`id:editor-tab-${deepSlug}`);
    await app.waitFor(`id:file-${deepSlug}`);

    const pane = app.layout("id:files-tree-pane")!;
    const row = app.layout(`id:file-${deepSlug}`)!;
    const label = app.layout(`id:file-label-${deepSlug}`)!;
    expect(pane).not.toBeNull();
    expect(row).not.toBeNull();
    expect(label).not.toBeNull();
    // Row expands beyond the narrow sidebar width inside the horizontal Scroll,
    // so the deeply nested filename is never squished to zero width.
    expect(row.width).toBeGreaterThan(pane.width);
    expect(label.width).toBeGreaterThan(80);
  } finally { app.dispose(); }
});
