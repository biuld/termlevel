import { expect, open, test, type App } from "nsh/test";

const options = {
  platform: "macos" as const,
  width: 1000,
  height: 720,
  colorScheme: "dark" as const,
  modules: { "termlevel/native": { "Runtime.previewMode": true } },
};

async function openSearch(app: App) {
  await app.press("id:find-terminal");
  await app.chooseMenuItem("Search files…");
  await app.waitFor("id:search-panel");
}

test("search opens from the title bar and a result opens Files at its line", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  await openSearch(app);
  await app.type("id:search-files-query", "needle");
  await app.waitFor("text:2 matches in 2 files");
  await app.waitFor("id:search-result-0");
  expect(app.texts()).toContain("main.ts");
  await app.keyboard.press("enter");
  await app.waitFor("id:files-view");
  await app.waitFor("id:files-editor");
  expect(app.texts()).toContain("src/main.ts");
  expect(app.shows("id:search-panel")).toBe(false);
  app.dispose();
});

test("the case toggle reaches the search and updates the results", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  await openSearch(app);
  await app.type("id:search-files-query", "needle");
  await app.waitFor("text:2 matches in 2 files");
  await app.press("id:search-case");
  await app.waitFor("text:1 match in 1 file");
  app.dispose();
});

test("an empty query and no matches have their own states", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  await openSearch(app);
  await app.waitFor("text:Search file contents in this group.");
  await app.type("id:search-files-query", "zzz");
  await app.waitFor("text:No matches.");
  app.dispose();
});

test("escape closes the panel", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  await openSearch(app);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:search-panel"));
  app.dispose();
});

test("search asks for a group when the workspace has none", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  await app.press("id:workspace-ungrouped");
  await openSearch(app);
  await app.waitFor("text:Select a group to search its files.");
  app.dispose();
});

test("search is unavailable in preview without a transport", async () => {
  const app = await open("./fixtures/PreviewApp.tsx", options);
  await openSearch(app);
  await app.waitFor("text:Search is unavailable in preview.");
  app.dispose();
});
