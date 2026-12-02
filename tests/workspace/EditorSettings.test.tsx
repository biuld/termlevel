import { expect, open, test } from "nsh/test";

const options = {
  platform: "macos" as const,
  width: 1400,
  height: 900,
  colorScheme: "dark" as const,
  modules: { "termlevel/native": { "Runtime.previewMode": true } },
};

test("editor settings are saved and restored through the Editor page", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: { workspace: JSON.stringify({ version: 1 }) },
  });
  let savedSettings: string;
  try {
    await app.waitFor("id:settings");
    await app.press("id:settings");
    await app.press("id:settings-editor");
    await app.waitFor("id:setting-show-hidden-files");
    expect(app.accessibility("id:setting-show-hidden-files")?.description).toBe(
      "Display dotfiles and hidden folders in the Files tree.",
    );
    await app.press("id:setting-show-hidden-files");
    await app.waitUntil(() => !!app.storage().settings && JSON.parse(app.storage().settings).showHiddenFiles === true);
    await app.press("id:setting-auto-focus-active-file");
    await app.waitUntil(() => JSON.parse(app.storage().settings).autoFocusActiveFile === false);
    await app.press("id:setting-diff-layout-split");
    await app.waitUntil(() => JSON.parse(app.storage().settings).diffLayout === "split");
    await app.press("id:setting-diff-ignore-whitespace");
    await app.waitUntil(() => JSON.parse(app.storage().settings).diffIgnoreWhitespace === true);
    await app.press("id:setting-changed-files-list");
    await app.waitUntil(() => JSON.parse(app.storage().settings).changedFilesView === "list");
    await app.press("id:setting-editor-soft-wrap");
    await app.waitUntil(() => JSON.parse(app.storage().settings).editorSoftWrap === true);
    await app.press("id:setting-editor-show-whitespaces");
    await app.waitUntil(() => JSON.parse(app.storage().settings).editorShowWhitespaces === true);
    await app.press("id:setting-editor-tab-size-2");
    await app.waitUntil(() => JSON.parse(app.storage().settings).editorTabSize === 2);
    savedSettings = app.storage().settings;
  } finally { app.dispose(); }

  const restored = await open("./fixtures/RestoreFixture.tsx", {
    ...options,
    storage: { workspace: JSON.stringify({ version: 1 }), settings: savedSettings },
  });
  try {
    await restored.waitFor("id:settings");
    await restored.press("id:settings");
    await restored.press("id:settings-editor");
    await restored.waitFor("id:setting-show-hidden-files");
    const doc = JSON.parse(savedSettings);
    expect(doc.showHiddenFiles).toBe(true);
    expect(doc.autoFocusActiveFile).toBe(false);
    expect(doc.diffLayout).toBe("split");
    expect(doc.diffIgnoreWhitespace).toBe(true);
    expect(doc.changedFilesView).toBe("list");
    expect(doc.editorSoftWrap).toBe(true);
    expect(doc.editorShowWhitespaces).toBe(true);
    expect(doc.editorTabSize).toBe(2);
  } finally { restored.dispose(); }
});
