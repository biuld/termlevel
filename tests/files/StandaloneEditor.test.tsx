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
  await app.waitFor("id:editor-view");
  await app.waitFor("id:standalone-editor");
  await app.waitFor("id:standalone-editor-tab");
  expect(app.texts()).toContain("Editor · notes.md");
  expect(app.texts()).toContain("/tmp/notes.md");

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
  app.dispose();
});
