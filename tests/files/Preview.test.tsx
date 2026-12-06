import { expect, open, test } from "nsh/test";

const options = { platform: "macos" as const, width: 1100, height: 720 };

test("Markdown switches between the editor and the rendered unsaved text", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    await app.press("id:file-readme-md");
    await app.waitFor("id:files-editor");
    await app.type("id:files-editor", "updated ");
    // Open Find bar in edit mode, then switch to Preview: FindBar stays open for preview search without Replace controls.
    await app.press("id:files-find");
    await app.waitFor("id:editor-find-bar");
    expect(app.shows("id:editor-find-toggle-replace")).toBe(true);
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview");
    expect(app.shows("id:editor-find-bar")).toBe(true);
    expect(app.shows("id:editor-find-toggle-replace")).toBe(false);
    expect(app.texts()).toContain("updated hello");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:files-editor");
    expect(app.shows("id:editor-find-toggle-replace")).toBe(true);
    await app.press("id:editor-find-close");
    await app.waitUntil(() => !app.shows("id:editor-find-bar"));
    await app.press("id:file-notes-txt");
    await app.waitFor("id:editor-tab-notes-txt");
    expect(app.shows("id:editor-tab-dirty-readme-md")).toBe(true);
    await app.press("id:editor-tab-close-readme-md");
    await app.waitFor("text:Save changes to readme.md?");
  } finally { app.dispose(); }
});

test("image and media choose their preview and unsupported files open externally", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    await app.press("id:file-photo-png");
    await app.waitFor("id:file-image-preview");
    await app.press("id:file-movie-mp4");
    await app.waitFor("id:file-media-preview");
    await app.press("id:file-song-mp3");
    await app.waitFor("id:file-media-preview");
    await app.press("id:file-report-pdf");
    await app.waitFor("id:files-open-with");
    await app.press("id:files-open-with");
    await app.waitFor("text:open:report.pdf");
  } finally { app.dispose(); }
});


test("HTML and SVG keep editable source alongside their previews", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    await app.press("id:file-page-html");
    await app.waitFor("id:files-editor");
    await app.press("id:files-preview-toggle");
    await app.waitFor("text:Page title");
    await app.press("id:file-drawing-svg");
    await app.waitFor("id:file-image-preview");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:files-editor");
    expect(app.texts()).toContain("<svg></svg>");
  } finally { app.dispose(); }
});

test("the save action appears only while the open file has unsaved edits", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    await app.press("id:file-readme-md");
    await app.waitFor("id:files-editor");
    expect(app.shows("id:files-save")).toBe(false);
    await app.type("id:files-editor", "changed ");
    await app.waitFor("id:files-save");
    await app.press("id:files-preview-toggle");
    expect(app.shows("id:files-save")).toBe(true);
    await app.press("id:files-save");
    await app.waitUntil(() => !app.shows("id:files-save"));
    expect(app.texts()).toContain("save:readme.md:changed hello");
  } finally { app.dispose(); }
});

test("Markdown and HTML previews center within a bounded reading width and shrink on narrow panes", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", { platform: "macos" as const, width: 1400, height: 720 });
  try {
    await app.press("id:file-readme-md");
    await app.waitFor("id:files-editor");
    await app.type("id:files-editor", "\n\n```\n" + "x".repeat(160) + "\n```\n");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview");

    const wideScroll = app.layout("id:file-text-preview-scroll");
    const widePreview = app.layout("id:file-text-preview");
    expect(wideScroll).not.toBeNull();
    expect(widePreview).not.toBeNull();
    expect(wideScroll!.width).toBeGreaterThan(900);
    expect(widePreview!.width).toBe(800);
    const leftMargin = widePreview!.x - wideScroll!.x;
    const rightMargin = (wideScroll!.x + wideScroll!.width) - (widePreview!.x + widePreview!.width);
    expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(1);
    expect(leftMargin).toBeGreaterThan(50);

    await app.press("id:file-page-html");
    await app.waitFor("id:files-editor");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview");
    const htmlPreview = app.layout("id:file-text-preview");
    expect(htmlPreview).not.toBeNull();
    expect(htmlPreview!.width).toBe(800);

    await app.setViewport(700, 720);
    const narrowScroll = app.layout("id:file-text-preview-scroll");
    const narrowPreview = app.layout("id:file-text-preview");
    expect(narrowScroll).not.toBeNull();
    expect(narrowPreview).not.toBeNull();
    expect(narrowScroll!.width).toBeLessThan(800);
    expect(Math.abs(narrowPreview!.width - narrowScroll!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(narrowPreview!.x - narrowScroll!.x)).toBeLessThanOrEqual(1);
  } finally { app.dispose(); }
});

test("Markdown and HTML previews resolve relative local images through previewUrl while ignoring external and escaping paths", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    await app.press("id:file-readme-md");
    await app.waitFor("id:files-editor");
    await app.type("id:files-editor", "\n\n![Local](photo.png)\n\n![Missing](missing.png)\n\n![Escape](../outside.png)\n\n![Remote](https://example.com/remote.png)\n\n");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview");
    await app.waitUntil(() => app.texts().some((line) => line.includes("photo.png")));
    const callsText = app.texts().find((line) => line.includes("photo.png")) ?? "";
    expect(callsText).toContain("photo.png");
    expect(callsText).toContain("missing.png");
    expect(callsText).not.toContain("outside.png");
    expect(callsText).not.toContain("https://example.com/remote.png");
    await app.waitFor("id:markdown-figure-fallback >> nth=0");
    expect(app.texts().some((line) => line.includes("Missing (image unavailable)"))).toBe(true);

    await app.press("id:file-page-html");
    await app.waitFor("id:files-editor");
    await app.type("id:files-editor", '<img src="./drawing.svg" alt="SVG" />');
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview");
    await app.waitUntil(() => app.texts().some((line) => line.includes("drawing.svg")));
  } finally { app.dispose(); }
});

test("standalone image tabs expose zoom controls and reset cleanly", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    await app.press("id:file-photo-png");
    await app.waitFor("id:file-image-preview");
    await app.waitFor("id:file-image-toolbar");
    const tabScroll = app.layout("id:file-image-scroll");
    const tabStage = app.layout("id:file-image-stage");
    expect(tabScroll).not.toBeNull();
    expect(tabStage).not.toBeNull();
    const tabLeft = tabStage!.x - tabScroll!.x;
    const tabRight = (tabScroll!.x + tabScroll!.width) - (tabStage!.x + tabStage!.width);
    const tabTop = tabStage!.y - tabScroll!.y;
    const tabBottom = (tabScroll!.y + tabScroll!.height) - (tabStage!.y + tabStage!.height);
    expect(Math.abs(tabLeft - tabRight)).toBeLessThanOrEqual(1);
    expect(Math.abs(tabTop - tabBottom)).toBeLessThanOrEqual(1);
    expect(app.texts()).toContain("100%");
    await app.press("id:file-image-zoom-in");
    await app.waitFor("text:125%");
    await app.press("id:file-image-zoom-out");
    await app.waitFor("text:100%");
    await app.press("id:file-image-zoom-out");
    await app.waitFor("text:75%");
    await app.press("id:file-image-zoom-reset");
    await app.waitFor("text:100%");
  } finally { app.dispose(); }
});

test("clicking an image in Markdown preview opens a zoomable Lightbox with multi-image navigation and Open in tab", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    await app.press("id:file-readme-md");
    await app.waitFor("id:files-editor");
    await app.type("id:files-editor", '\n\n<img src="photo.png" alt="First shot" title="Main workspace" width="240" height="120" />\n\n<img src="drawing.svg" alt="Vector art" width="120" height="80" />\n\n');
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview");
    await app.waitUntil(() => app.texts().some((line) => line.includes("photo.png") && line.includes("drawing.svg")));
    await app.waitFor("id:markdown-figure-caption");
    expect(app.texts()).toContain("Main workspace");

    // Narrow block figures center horizontally inside the Markdown reading column.
    const figBox = app.layout("id:markdown-figure >> nth=0");
    const figFrame = app.layout("id:markdown-figure-frame >> nth=0");
    expect(figBox).not.toBeNull();
    expect(figFrame).not.toBeNull();
    const figLeft = figFrame!.x - figBox!.x;
    const figRight = (figBox!.x + figBox!.width) - (figFrame!.x + figFrame!.width);
    expect(Math.abs(figLeft - figRight)).toBeLessThanOrEqual(1);
    expect(figLeft).toBeGreaterThan(20);

    await app.press("label:First shot");
    await app.waitFor("id:image-lightbox");
    await app.waitFor("id:lightbox-image");
    const dockBounds = app.layout("id:editor-dock");
    const previewBounds = app.layout("id:file-preview");
    const lightboxBounds = app.layout("id:image-lightbox");
    expect(dockBounds).not.toBeNull();
    expect(previewBounds).not.toBeNull();
    expect(lightboxBounds).not.toBeNull();
    expect(lightboxBounds!.x).toBe(previewBounds!.x);
    expect(lightboxBounds!.y).toBe(previewBounds!.y);
    expect(lightboxBounds!.width).toBe(previewBounds!.width);
    expect(lightboxBounds!.height).toBe(previewBounds!.height);
    expect(lightboxBounds!.y).toBeGreaterThanOrEqual(dockBounds!.y + 35);
    expect(lightboxBounds!.x).toBeGreaterThan(200);
    const lbScroll = app.layout("id:lightbox-scroll");
    const lbStage = app.layout("id:lightbox-stage");
    expect(lbScroll).not.toBeNull();
    expect(lbStage).not.toBeNull();
    const lbLeft = lbStage!.x - lbScroll!.x;
    const lbRight = (lbScroll!.x + lbScroll!.width) - (lbStage!.x + lbStage!.width);
    const lbTop = lbStage!.y - lbScroll!.y;
    const lbBottom = (lbScroll!.y + lbScroll!.height) - (lbStage!.y + lbStage!.height);
    expect(Math.abs(lbLeft - lbRight)).toBeLessThanOrEqual(1);
    expect(Math.abs(lbTop - lbBottom)).toBeLessThanOrEqual(1);
    expect(lbLeft).toBeGreaterThan(20);
    expect(app.texts()).toContain("Main workspace");
    expect(app.texts()).toContain("1 / 2");
    expect(app.texts()).toContain("100%");

    await app.press("id:lightbox-zoom-in");
    await app.waitFor("text:125%");
    await app.press("id:lightbox-zoom-reset");
    await app.waitFor("text:100%");
    await app.press("id:lightbox-zoom-out");
    await app.waitFor("text:75%");

    await app.press("id:lightbox-next");
    await app.waitFor("text:Vector art");
    expect(app.texts()).toContain("2 / 2");
    expect(app.texts()).toContain("100%");

    await app.press("id:lightbox-prev");
    await app.waitFor("text:Main workspace");
    expect(app.texts()).toContain("1 / 2");

    await app.press("id:lightbox-close");
    await app.waitUntil(() => !app.shows("id:lightbox-image"));
    expect(app.shows("id:file-text-preview")).toBe(true);

    // Re-open Lightbox and verify switching to another tab hides it for the other tab.
    await app.press("label:First shot");
    await app.waitFor("id:image-lightbox");
    await app.press("id:file-notes-txt");
    await app.waitFor("id:editor-tab-notes-txt");
    await app.waitUntil(() => !app.shows("id:lightbox-image"));

    // Return to readme.md, re-open Lightbox, and jump to the local image in its own Editor tab.
    await app.press("id:editor-tab-readme-md");
    await app.waitFor("id:file-text-preview");
    await app.press("label:First shot");
    await app.waitFor("id:lightbox-open-tab");
    await app.press("id:lightbox-open-tab");
    await app.waitUntil(() => !app.shows("id:lightbox-image"));
    await app.waitFor("id:file-image-preview");
    expect(app.shows("id:editor-tab-photo-png")).toBe(true);
  } finally { app.dispose(); }
});

test("Markdown Mermaid blocks render via merman, open in Lightbox, and standalone .mmd files preview with zoom", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    await app.press("id:file-readme-md");
    await app.waitFor("id:files-editor");
    await app.type("id:files-editor", "\n\n```mermaid\nflowchart LR\n  A[Start] --> B[End]\n```\n\n```mermaid\nnot valid mermaid @@@\n```\n\n");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview");

    // Valid Mermaid block renders inside a Fleet card; invalid block shows an inline error banner + source.
    await app.waitFor("id:mermaid-card >> nth=0");
    await app.waitFor("label:Mermaid flowchart");
    await app.waitFor("id:mermaid-error");
    expect(app.texts().some((text) => text.includes("not valid mermaid @@@"))).toBe(true);

    // Toggle Mermaid card to Source mode and back, and copy source.
    await app.press("id:mermaid-toggle-source");
    await app.waitFor("text:Diagram");
    expect(app.texts().some((text) => text.includes("A[Start] --> B[End]"))).toBe(true);
    await app.press("id:mermaid-copy >> nth=0");
    await app.waitUntil(() => (app.clipboard() ?? "").includes("A[Start] --> B[End]"));
    await app.press("id:mermaid-toggle-source");
    await app.waitFor("label:Mermaid flowchart");

    // Clicking the rendered Mermaid diagram opens the tab-scoped zoomable Lightbox.
    await app.press("label:Mermaid flowchart");
    await app.waitFor("id:image-lightbox");
    await app.waitFor("id:lightbox-image");
    expect(app.texts()).toContain("Mermaid flowchart");
    await app.press("id:lightbox-zoom-in");
    await app.waitFor("text:125%");
    await app.press("id:lightbox-close");
    await app.waitUntil(() => !app.shows("id:lightbox-image"));

    // Standalone .mmd files open in the editor and toggle to a zoomable Mermaid preview.
    await app.press("id:file-diagram-mmd");
    await app.waitFor("id:files-editor");
    expect(app.texts()).toContain("Mermaid");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-mermaid-preview");
    expect(app.texts()).toContain("100%");
    await app.press("id:file-image-zoom-in");
    await app.waitFor("text:125%");
  } finally { app.dispose(); }
});

test("Markdown preview survives switching away to a terminal and live-reloads on external disk edits", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    await app.press("id:file-readme-md");
    await app.waitFor("id:files-editor");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview");
    expect(app.texts()).toContain("hello");

    // Switching to another file tab and back keeps preview mode.
    await app.press("id:file-notes-txt");
    await app.waitFor("id:editor-tab-notes-txt");
    await app.press("id:editor-tab-readme-md");
    await app.waitFor("id:file-text-preview");

    // Switching away to a terminal unmounts FilesWorkspace; returning restores preview mode.
    await app.press("id:show-terminal");
    await app.waitUntil(() => !app.shows("id:files-panel"));
    await app.press("id:reopen-files");
    await app.waitFor("id:file-text-preview");

    // External disk edits live-reload Markdown in-place without exiting preview mode.
    await app.press("id:external-update-readme");
    await app.waitFor("text:Live disk update");
    expect(app.shows("id:file-text-preview")).toBe(true);

    // Closing the tab clears its remembered preview override so reopening starts in source mode.
    await app.press("id:editor-tab-close-readme-md");
    await app.waitUntil(() => !app.shows("id:editor-tab-readme-md"));
    await app.press("id:file-readme-md");
    await app.waitFor("id:files-editor");
  } finally { app.dispose(); }
});

test("Markdown preview remembers scroll position across Preview/Edit toggles, tab switches, and terminal switches", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    await app.press("id:file-long-md");
    await app.waitFor("id:files-editor");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview-scroll");

    const topBefore = app.layout("id:file-text-preview")!.y;
    await app.scroll("id:file-text-preview-scroll", 450);
    await app.waitUntil(() => app.layout("id:file-text-preview")!.y < topBefore - 300);
    const scrolledY = app.layout("id:file-text-preview")!.y;

    // Switching to another tab and back preserves preview scroll position.
    await app.press("id:file-notes-txt");
    await app.waitFor("id:editor-tab-notes-txt");
    await app.press("id:editor-tab-long-md");
    await app.waitFor("id:file-text-preview");
    await app.waitUntil(() => Math.abs(app.layout("id:file-text-preview")!.y - scrolledY) < 40);

    // Toggling Edit -> Preview remounts FilePreview and restores the saved scroll offset.
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:files-editor");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview");
    await app.waitUntil(() => Math.abs(app.layout("id:file-text-preview")!.y - scrolledY) < 40);

    // Switching away to a terminal unmounts FilesWorkspace; returning restores the saved scroll offset.
    await app.press("id:show-terminal");
    await app.waitUntil(() => !app.shows("id:files-panel"));
    await app.press("id:reopen-files");
    await app.waitFor("id:file-text-preview");
    await app.waitUntil(() => Math.abs(app.layout("id:file-text-preview")!.y - scrolledY) < 40);

    // Closing the tab resets its remembered preview scroll state.
    await app.press("id:editor-tab-close-long-md");
    await app.waitUntil(() => !app.shows("id:editor-tab-long-md"));
    await app.press("id:file-long-md");
    await app.waitFor("id:files-editor");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview");
    expect(Math.abs(app.layout("id:file-text-preview")!.y - topBefore)).toBeLessThan(10);
  } finally { app.dispose(); }
});

test("standalone image tabs and embedded Markdown preview images refresh when local files change on disk", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    // Open a standalone image tab and verify initial previewUrl fetch.
    await app.press("id:file-photo-png");
    await app.waitFor("id:file-image-preview");
    await app.waitUntil(() => app.texts().some((line) => line.includes("photo.png@v1")));

    // Open a Markdown preview referencing both photo.png and initially-missing missing.png.
    await app.press("id:file-readme-md");
    await app.waitFor("id:files-editor");
    await app.type("id:files-editor", "\n\n![Shot](photo.png)\n\n![Later](missing.png)\n\n");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:file-text-preview");
    await app.waitFor("id:markdown-figure-fallback");
    expect(app.texts().some((line) => line.includes("Later (image unavailable)"))).toBe(true);

    // Simulate external disk updates to photo.png and missing.png while readme.md itself is unchanged.
    await app.press("id:external-update-photo");
    await app.waitUntil(() => app.texts().some((line) => line.includes("photo.png@v2")));
    await app.waitUntil(() => app.texts().some((line) => line.includes("missing.png@v2")));
    await app.waitUntil(() => !app.shows("id:markdown-figure-fallback"));

    // Switching back to the standalone image tab shows it reloaded without leaving preview mode.
    await app.press("id:editor-tab-photo-png");
    await app.waitFor("id:file-image-preview");
  } finally { app.dispose(); }
});

test("Markdown preview offers a collapsible Table of Contents and live side-by-side split preview", async () => {
  const app = await open("./fixtures/FilesFixture.tsx", options);
  try {
    // Open long.md in Preview mode and open the TOC outline.
    await app.press("id:file-long-md");
    await app.waitFor("id:files-editor");
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:preview-toc-toggle");
    await app.press("id:preview-toc-toggle");
    await app.waitFor("id:preview-toc-panel");
    await app.waitFor("id:preview-toc-scroll");
    await app.waitFor("id:preview-toc-item-0");
    await app.waitFor("id:preview-toc-item-1");
    const tocPanelBox = app.layout("id:preview-toc-panel")!;
    const tocScrollBox = app.layout("id:preview-toc-scroll")!;
    const tocItem0 = app.layout("id:preview-toc-item-0")!;
    const tocItem1 = app.layout("id:preview-toc-item-1")!;
    expect(tocScrollBox.height).toBeGreaterThanOrEqual(56);
    expect(tocPanelBox.height).toBeGreaterThanOrEqual(tocScrollBox.height + 28);
    expect(tocItem0.height).toBe(24);
    expect(tocItem1.y).toBeGreaterThan(tocItem0.y);
    expect(app.texts()).toContain("Section 1");
    expect(app.texts()).toContain("Section 2");

    // Type in the source editor, then open live side-by-side preview and verify both stay visible & synced.
    await app.press("id:file-readme-md");
    await app.waitFor("id:files-editor");
    await app.type("id:files-editor", "LIVE ");
    await app.waitFor("text:LIVE hello");
    await app.press("id:files-split-preview");
    await app.waitFor("id:editor-tab-preview-readme-md");
    await app.waitFor("id:side-preview-pane");
    await app.waitFor("id:file-text-preview");
    const edBox = app.layout("id:files-editor");
    const pvBox = app.layout("id:side-preview-pane");
    expect(edBox).not.toBeNull();
    expect(pvBox).not.toBeNull();
    expect(edBox!.width).toBeGreaterThan(100);
    expect(pvBox!.x).toBeGreaterThan(edBox!.x + edBox!.width - 2);
    // Both source editor and live side-by-side preview render the unsaved edit simultaneously.
    await app.waitUntil(() => app.texts().filter((line) => line.includes("LIVE hello")).length >= 2);

    // Source editor remains interactive after splitting and live-syncs new edits into the side preview.
    await app.type("id:files-editor", "MORE ");
    await app.waitUntil(() => app.texts().filter((line) => line.includes("LIVE MORE hello")).length >= 2);

    // All second-layer pane buttons (Find, Preview toggle, Open preview to the side, Save) remain clickable after split.
    await app.press("id:files-find");
    await app.waitFor("id:editor-find-bar");
    await app.press("id:editor-find-close");
    await app.waitUntil(() => !app.shows("id:editor-find-bar"));

    // Clicking Open preview to the side while already open focuses the side preview tab;
    // then clicking Preview toggle on the inactive source pane still works in a single click.
    await app.press("id:files-split-preview");
    await app.waitFor("id:files-preview-toggle-readme-md");
    await app.press("id:files-preview-toggle-readme-md");
    await app.waitUntil(() => !app.shows("id:files-editor"));

    // Toggle back to source editor, save from the second-layer Save button, then close and reopen side preview.
    await app.press("id:files-preview-toggle");
    await app.waitFor("id:files-editor");
    await app.press("id:files-save");
    await app.waitUntil(() => !app.shows("id:files-save"));
    await app.press("id:editor-tab-preview-readme-md >> role:button");
    await app.waitUntil(() => !app.shows("id:side-preview-pane"));
    await app.press("id:files-split-preview");
    await app.waitFor("id:side-preview-pane");
  } finally { app.dispose(); }
});
