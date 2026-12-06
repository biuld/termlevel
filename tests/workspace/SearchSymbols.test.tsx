import { expect, open, test } from "nsh/test";

const options = {
  platform: "macos" as const,
  width: 1120,
  height: 760,
  colorScheme: "dark" as const,
  modules: { "termlevel/native": { "Runtime.previewMode": true } },
};

test("Search Everywhere exposes Symbols tab, streams matches, and opens Files at symbol line", async () => {
  const app = await open("./fixtures/SearchSymbolsApp.tsx", options);
  try {
    await app.press("id:search-files");
    await app.waitFor("id:search-panel");
    expect(app.shows("id:search-scope-symbols")).toBe(true);

    // Switch to Symbols tab and search for `verifyToken`.
    await app.press("id:search-scope-symbols");
    await app.type("id:search-files-query", "verifyToken");
    await app.waitFor("id:search-symbol-0");
    expect(app.texts().join(" ")).toContain("verifyToken");
    expect(app.texts().join(" ")).toContain("src/auth/token.ts");

    // Pressing Enter opens Files at `src/auth/token.ts` and dismisses Search Everywhere.
    await app.keyboard.press("enter");
    await app.waitFor("id:files-view");
    await app.waitFor("id:files-editor");
    expect(app.shows("id:breadcrumb-dir-0 >> text:src")).toBe(true);
    expect(app.shows("id:breadcrumb-dir-1 >> text:auth")).toBe(true);
    expect(app.shows("id:breadcrumb-file >> text:token.ts")).toBe(true);
    expect(app.shows("id:search-panel")).toBe(false);
  } finally {
    app.dispose();
  }
});

test("Search Everywhere All tab promotes high-scoring symbols as Best match and filters by query", async () => {
  const app = await open("./fixtures/SearchSymbolsApp.tsx", options);
  try {
    await app.press("id:search-files");
    await app.waitFor("id:search-panel");
    await app.type("id:search-files-query", "SymbolEngine");
    await app.waitFor("id:search-symbol-0");
    expect(app.texts().join(" ")).toContain("Best match");
    expect(app.texts().join(" ")).toContain("SymbolEngine");
  } finally {
    app.dispose();
  }
});
