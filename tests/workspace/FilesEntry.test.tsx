import { expect, open, test } from "nsh/test";

const options = { platform: "macos" as const, width: 1200, height: 780, colorScheme: "dark" as const, modules: { "termlevel/native": { "Runtime.previewMode": true } } };

test("the title bar and group options open Editor for the current group", async () => {
  const app = await open("./fixtures/PreviewApp.tsx", options);
  await app.press("id:titlebar-editor");
  await app.waitFor("id:files-view");
  await app.waitFor("id:files-tab-termlevel");
  expect(app.texts()).toContain("Editor · Termlevel");
  expect(app.texts()).toContain("Files are unavailable in preview.");
  await app.press("id:close-files-termlevel");
  expect(app.shows("id:files-tab-termlevel")).toBe(false);
  await app.rightClick("id:group-termlevel");
  await app.press("id:group-editor-files");
  await app.waitFor("id:files-view");
  await app.press("id:workspace-ungrouped");
  await app.press("id:titlebar-editor");
  expect(app.shows("id:files-view")).toBe(false);
  app.dispose();
});

test("middle-click closes sidebar tool and unpinned terminal tabs via onAuxClick", async () => {
  const app = await open("./fixtures/PreviewApp.tsx", options);
  try {
    await app.press("id:titlebar-editor");
    await app.waitFor("id:files-tab-termlevel");
    await app.press("id:files-tab-termlevel", { button: "middle" });
    await app.waitUntil(() => !app.shows("id:files-tab-termlevel"));

    // Create a new terminal tab and middle-click to close it.
    await app.press("id:new-terminal");
    await app.waitFor("id:tab-tab-1");
    await app.press("id:tab-tab-1", { button: "middle" });
    await app.waitUntil(() => !app.shows("id:tab-tab-1"));
  } finally {
    app.dispose();
  }
});
