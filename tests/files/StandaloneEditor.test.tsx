import { expect, open, test } from "nsh/test";

const options = {
  platform: "macos" as const,
  width: 1200,
  height: 780,
  colorScheme: "dark" as const,
  modules: { "termlevel/native": { "Runtime.previewMode": true } },
};

test("the ungrouped standalone editor opens, saves, guards unsaved edits, and closes", async () => {
  const app = await open("./fixtures/StandaloneEditorFixture.tsx", options);
  try {
    await app.waitFor("id:editor-view");
    await app.waitFor("id:standalone-editor");
    await app.waitFor("id:standalone-editor-tab");
    expect(app.texts()).toContain("Editor · notes.md");
    expect(app.shows("id:editor-breadcrumbs")).toBe(true);
    expect(app.shows("id:breadcrumb-dir-0 >> text:tmp")).toBe(true);
    expect(app.shows("id:breadcrumb-file >> text:notes.md")).toBe(true);

    await app.press("id:standalone-preview-toggle");
    await app.waitFor("id:file-text-preview");
    await app.press("id:standalone-preview-toggle");
    await app.waitFor("id:standalone-editor");

    await app.type("id:standalone-editor", "!");
    await app.waitFor("id:standalone-save");
    await app.press("id:standalone-close");
    await app.waitFor("id:standalone-discard");
    await app.press("id:standalone-save-leave");
    await app.waitUntil(() => !app.shows("id:editor-view"));
    expect(app.shows("id:standalone-editor-tab")).toBe(false);
  } finally { app.dispose(); }
});

test("the standalone editor supports multiple tabs with independent dirty state", async () => {
  const app = await open("./fixtures/StandaloneEditorFixture.tsx", options);
  try {
    await app.waitFor("id:standalone-editor");
    await app.type("id:standalone-editor", "edited ");
    await app.waitFor("id:editor-tab-dirty--tmp-notes-md");

    await app.press("id:standalone-open-file");
    await app.waitFor("id:editor-tab--etc-hosts");
    await app.waitFor("id:standalone-editor-count");
    expect(app.texts()).toContain("2");
    expect(app.shows("id:breadcrumb-dir-0 >> text:etc")).toBe(true);
    expect(app.shows("id:breadcrumb-file >> text:hosts")).toBe(true);

    // Closing the clean tab keeps the dirty first tab open with its line-2 reveal edit.
    await app.press("id:editor-tab-close--etc-hosts");
    await app.waitUntil(() => !app.shows("id:editor-tab--etc-hosts"));
    expect(app.shows("id:editor-tab-dirty--tmp-notes-md")).toBe(true);
    expect(app.texts()).toContain("edited Line two");
    expect(app.texts()).toContain("Ln 2, Col 8");
  } finally { app.dispose(); }
});

test("the standalone editor preserves Markdown preview across terminal switches and reloads on external edits", async () => {
  const app = await open("./fixtures/StandaloneEditorFixture.tsx", options);
  try {
    await app.waitFor("id:standalone-editor");
    await app.press("id:standalone-preview-toggle");
    await app.waitFor("id:file-text-preview");
    expect(app.texts()).toContain("Hello");

    // Switching to a terminal tab hides StandaloneEditor; returning restores preview mode.
    await app.press("id:tab-prototype");
    await app.waitUntil(() => !app.shows("id:editor-view"));
    await app.press("id:standalone-editor-tab");
    await app.waitFor("id:file-text-preview");

    // External disk edits live-reload the rendered Markdown in-place.
    await app.press("id:standalone-external-update");
    await app.waitFor("text:Standalone live reload");
    expect(app.shows("id:file-text-preview")).toBe(true);
  } finally { app.dispose(); }
});

test("the standalone editor opens relative Markdown links with anchors in Preview mode", async () => {
  const app = await open("./fixtures/StandaloneEditorFixture.tsx", options);
  try {
    await app.waitFor("id:standalone-editor");
    await app.press("id:standalone-preview-toggle");
    await app.waitFor("id:file-text-preview");
    await app.press("text:Guide");
    await app.waitFor("id:editor-tab--tmp-guide-md");
    await app.waitFor("id:file-text-preview");
    expect(app.shows("id:breadcrumb-dir-0 >> text:tmp")).toBe(true);
    expect(app.shows("id:breadcrumb-file >> text:guide.md")).toBe(true);
    expect(app.texts()).toContain("Reached details.");
  } finally { app.dispose(); }
});


test("standalone watches newly opened Markdown tabs and flushes hidden updates", async () => {
  const app = await open("./fixtures/StandaloneEditorFixture.tsx", options);
  try {
    await app.waitFor("id:standalone-editor");
    await app.press("id:standalone-preview-toggle");
    await app.press("text:Guide");
    await app.waitFor("text:Reached details.");
    await app.press("id:standalone-update-guide");
    await app.waitFor("text:Updated guide preview");
    expect(app.shows("id:file-text-preview")).toBe(true);

    await app.press("id:tab-prototype");
    await app.waitUntil(() => !app.shows("id:editor-view"));
    await app.press("id:standalone-external-update");
    await app.press("id:standalone-editor-tab");
    await app.press("id:editor-tab--tmp-notes-md");
    await app.waitFor("text:Standalone live reload");
  } finally { app.dispose(); }
});
