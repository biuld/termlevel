import { expect, open, test, type App } from "nsh/test";

const options = {
  platform: "macos" as const,
  width: 1000,
  height: 720,
  colorScheme: "dark" as const,
  modules: { "termlevel/native": { "Runtime.previewMode": true } },
};

async function openSearch(app: App) {
  await app.press("id:search-files");
  await app.waitFor("id:search-panel");
}

test("search opens from the title bar and a result opens Files at its line", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  await openSearch(app);
  await app.type("id:search-files-query", "needle");
  await app.waitFor("text:2 matches in 2 files · termlevel");
  await app.waitFor("id:search-result-0");
  expect(app.texts()).toContain("main.ts");
  expect(app.texts().join("")).toContain("const needle = 2;");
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
  await app.waitFor("text:2 matches in 2 files · termlevel");
  await app.press("id:search-case");
  await app.waitFor("text:1 match in 1 file · termlevel");
  app.dispose();
});

test("an empty query and no matches have their own states", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  await openSearch(app);
  await app.waitFor("text:Search terminals and file contents. · termlevel");
  await app.type("id:search-files-query", "zzz");
  await app.waitFor("text:No matches. · termlevel");
  app.dispose();
});

test("escape closes the panel", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  await openSearch(app);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:search-panel"));
  app.dispose();
});

test("scope tabs filter terminals and file contents", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  await openSearch(app);
  await app.type("id:search-files-query", "needle");
  await app.waitFor("id:search-result-0");
  await app.press("id:search-scope-terminals");
  await app.waitFor("text:No terminals.");
  expect(app.shows("id:search-result-0")).toBe(false);
  await app.press("id:search-scope-files");
  await app.waitFor("id:search-result-0");
  app.dispose();
});

test("search finds terminals without a group and opens one", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  await app.press("id:workspace-ungrouped");
  await openSearch(app);
  await app.type("id:search-files-query", "Terminal");
  await app.waitFor("id:search-terminal-home");
  await app.keyboard.press("enter");
  await app.waitFor("id:terminal-home");
  expect(app.shows("id:search-panel")).toBe(false);
  app.dispose();
});

test("terminals match when file contents are unavailable", async () => {
  const app = await open("./fixtures/PreviewApp.tsx", options);
  await openSearch(app);
  await app.type("id:search-files-query", "Color");
  await app.waitFor("id:search-terminal-colors");
  await app.keyboard.press("enter");
  await app.waitFor("id:terminal-colors");
  app.dispose();
});

test("late output does not steal the selected file in mixed search", async () => {
  const app = await open("./fixtures/MixedSearch.tsx", options);
  try {
    await app.type("id:search-files-query", "timeout");
    await app.waitFor("id:search-result-0");
    await app.keyboard.press("down");
    await app.keyboard.press("mod+shift+y");
    await app.waitFor("id:search-output-output-42");
    for (const id of ["search-result-0", "search-output-output-42", "search-terminal-repro"]) {
      expect(app.viewStyle(`id:${id} >> id:search-result-icon`)?.backgroundColor).toBe("#181d25ff");
    }
    await app.keyboard.press("enter");
    await app.waitFor("text:Opened src/client.ts:42");
  } finally {
    app.dispose();
  }
});

test("working terminal search results use their group color", async () => {
  const app = await open("./fixtures/MixedSearch.tsx", options);
  try {
    const working = "id:search-terminal-repro >> text:Working";
    await app.waitFor(working);
    expect(app.spanStyle(working).color).toBe("#e09b70ff");
  } finally {
    app.dispose();
  }
});

test("terminal search tooltips only show single-line runtime details without duplicating row fields", async () => {
  const app = await open("./fixtures/MixedSearch.tsx", options);
  try {
    await app.waitFor("id:search-terminal-repro");
    await app.hover("id:search-terminal-repro");
    await app.waitUntil(() => app.texts().filter(text => text === "Working").length >= 2);
    expect(app.texts()).not.toContain("~/demo");
    expect(app.texts().some(text => text.includes("\n"))).toBe(false);
  } finally {
    app.dispose();
  }
});

test("file name search finds files by path and opens the editor", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  try {
    await openSearch(app);
    await app.type("id:search-files-query", "main");
    await app.waitFor("id:search-path-0");
    await app.waitFor("text:1 file name · termlevel");
    await app.keyboard.press("enter");
    await app.waitFor("id:files-view");
    await app.waitFor("id:files-editor");
    expect(app.texts()).toContain("src/main.ts");
    expect(app.shows("id:search-panel")).toBe(false);
  } finally {
    app.dispose();
  }
});
