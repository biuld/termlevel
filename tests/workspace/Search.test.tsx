import { signal } from "nsh";
import { expect, open, test, type App } from "nsh/test";
import { createSearchPreviewTransport } from "../../ui/search/native-search";
import { preferPrefixesForScope } from "../../ui/search/open-files";
import { createPathStreamLane, createQueryLane, createStreamLane } from "../../ui/search/query-lane";

const options = {
  platform: "macos" as const,
  width: 1120,
  height: 760,
  colorScheme: "dark" as const,
  modules: { "termlevel/native": { "Runtime.previewMode": true } },
};

async function openSearch(app: App) {
  await app.press("id:search-files");
  await app.waitFor("id:search-panel");
}

test("search opens from the title bar and a result opens Files at its line", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  try {
    await openSearch(app);
    await app.type("id:search-files-query", "needle");
    await app.waitFor("text:2 matches in 2 files · termlevel");
    await app.waitFor("id:search-result-0");
    expect(app.texts()).toContain("main.ts");
    expect(app.texts().join("")).toContain("const needle = 2;");
    await app.keyboard.press("enter");
    await app.waitFor("id:files-view");
    await app.waitFor("id:files-editor");
    expect(app.shows("id:breadcrumb-dir-0 >> text:src")).toBe(true);
    expect(app.shows("id:breadcrumb-file >> text:main.ts")).toBe(true);
    expect(app.shows("id:search-panel")).toBe(false);
  } finally {
    app.dispose();
  }
});

test("the Text tab exposes case, hidden, and ignored toggles and updates content results", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  try {
    await openSearch(app);
    await app.type("id:search-files-query", "needle");
    await app.waitFor("text:2 matches in 2 files · termlevel");
    // All tab keeps filter toggles uncluttered; Files exposes hidden / ignored icon toggles,
    // and Text additionally exposes inline Aa / ab / .* toggles inside the query field.
    expect(app.shows("id:search-case")).toBe(false);
    expect(app.shows("id:search-hidden")).toBe(false);
    expect(app.shows("id:search-ignored")).toBe(false);
    await app.press("id:search-scope-files");
    await app.waitFor("id:search-hidden");
    expect(app.shows("id:search-ignored")).toBe(true);
    expect(app.shows("id:search-case")).toBe(false);
    await app.press("id:search-scope-text");
    await app.waitFor("id:search-case");
    expect(app.shows("id:search-whole-word")).toBe(true);
    expect(app.shows("id:search-regex")).toBe(true);
    expect(app.shows("id:search-hidden")).toBe(true);
    expect(app.shows("id:search-ignored")).toBe(true);
    await app.press("id:search-hidden");
    await app.press("id:search-ignored");
    await app.press("id:search-case");
    await app.waitFor("text:1 match in 1 file · termlevel");
  } finally {
    app.dispose();
  }
});

test("empty query, single-char text guard, and no-match states behave cleanly", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  try {
    await openSearch(app);
    await app.waitFor("text:Search terminals, files, text. · termlevel");
    // Single-character non-regex query in All skips heavy full-disk text scan.
    await app.type("id:search-files-query", "n");
    await app.waitFor("text:Type 2+ characters or switch to Text to search file contents.");
    await app.type("id:search-files-query", "zzz");
    await app.waitFor("text:No matches. · termlevel");
  } finally {
    app.dispose();
  }
});

test("escape closes the panel", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  try {
    await openSearch(app);
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:search-panel"));
  } finally {
    app.dispose();
  }
});

test("scope tabs separate Terminals, Files, and Text cleanly", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  try {
    await openSearch(app);
    await app.type("id:search-files-query", "needle");
    await app.waitFor("id:search-result-0");
    await app.press("id:search-scope-terminals");
    await app.waitFor("text:No terminals.");
    expect(app.shows("id:search-result-0")).toBe(false);
    await app.press("id:search-scope-files");
    await app.waitFor("text:No matches. · termlevel");
    await app.press("id:search-scope-text");
    await app.waitFor("id:search-result-0");
  } finally {
    app.dispose();
  }
});

test("search finds terminals without a group and opens one", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  try {
    await app.press("id:workspace-ungrouped");
    await openSearch(app);
    await app.type("id:search-files-query", "Terminal");
    await app.waitFor("id:search-terminal-home");
    await app.keyboard.press("enter");
    await app.waitFor("id:terminal-home");
    expect(app.shows("id:search-panel")).toBe(false);
  } finally {
    app.dispose();
  }
});

test("terminals match when file contents are unavailable", async () => {
  const app = await open("./fixtures/PreviewApp.tsx", options);
  try {
    await openSearch(app);
    await app.type("id:search-files-query", "Color");
    await app.waitFor("id:search-terminal-colors");
    await app.keyboard.press("enter");
    await app.waitFor("id:terminal-colors");
  } finally {
    app.dispose();
  }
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
      expect(app.viewStyle(`id:${id} >> id:search-result-icon`)?.backgroundColor).toBe("#1f1f21ff");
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
    expect(app.spanStyle(working).color).toBe("#e29a68ff");
  } finally {
    app.dispose();
  }
});

test("terminal search tooltips only show single-line runtime details without duplicating row fields", async () => {
  const app = await open("./fixtures/MixedSearch.tsx", options);
  try {
    await app.waitFor("id:search-terminal-repro");
    await app.hover("id:search-terminal-repro");
    await app.waitUntil(() => app.texts().filter((text) => text === "Working").length >= 2);
    expect(app.texts()).not.toContain("~/demo");
    expect(app.texts().some((text) => text.includes("\n"))).toBe(false);
  } finally {
    app.dispose();
  }
});

test("Files tab finds files and folders, promotes Best match, and reveals folders in Files tree", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  try {
    await openSearch(app);
    await app.type("id:search-files-query", "main");
    await app.waitFor("id:search-path-0");
    await app.waitFor("text:1 path · termlevel");
    await app.keyboard.press("enter");
    await app.waitFor("id:files-view");
    await app.waitFor("id:files-editor");
    expect(app.shows("id:breadcrumb-dir-0 >> text:src")).toBe(true);
    expect(app.shows("id:breadcrumb-file >> text:main.ts")).toBe(true);
    expect(app.shows("id:search-panel")).toBe(false);

    // Reopen with empty query: recently opened file appears under Recent files.
    await openSearch(app);
    await app.waitFor("id:search-recent-file-0");
    expect(app.texts()).toContain("Recent files · termlevel");

    // Folder search: "src" matches the src/ directory with Folder badge and reveals it in Files.
    await app.type("id:search-files-query", "src");
    await app.waitFor("id:search-path-0");
    expect(app.texts()).toContain("Folder");
    await app.keyboard.press("enter");
    await app.waitFor("id:files-view");
    expect(app.shows("id:search-panel")).toBe(false);
  } finally {
    app.dispose();
  }
});

test("opening Search in Tab anchors to active group with dual-pane live preview and globs", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  try {
    await openSearch(app);
    // Default floating panel width (620pt) stays single-column without preview pane.
    expect(app.shows("id:search-preview-pane")).toBe(false);
    await app.type("id:search-files-query", "needle");
    await app.waitFor("id:search-result-0");

    // Expand floating search into a Group Search Tab.
    await app.press("id:search-open-tab");
    await app.waitUntil(() => !app.shows("id:search-panel"));
    await app.waitFor("id:search-tab-view");
    await app.waitFor("id:search-tab-termlevel");
    // Search tab aligns with workspace canvas surfaces instead of floating popover chrome.
    expect(app.viewStyle("id:search-tab-view")?.backgroundColor).toBe("#1a1a1bff");
    // Wide canvas (> 860pt) automatically shows the live preview pane with matched line.
    await app.waitFor("id:search-preview-pane");
    await app.waitFor("text:const one = 1;");
    expect(app.texts().join("")).toContain("const needle = 2;");

    // Switching to Text tab in Tab mode reveals Include / Exclude glob inputs.
    await app.press("id:search-scope-text");
    await app.waitFor("id:search-include-globs");
    await app.waitFor("id:search-exclude-globs");

    // Closing the Group Search Tab removes it from the sidebar and restores the canvas.
    await app.press("id:close-search-termlevel");
    await app.waitUntil(() => !app.shows("id:search-tab-view"));
    expect(app.shows("id:search-tab-termlevel")).toBe(false);
  } finally {
    app.dispose();
  }
});

test("widening floating panel past 860pt shows preview and remembers size in session", async () => {
  const app = await open("./fixtures/SearchApp.tsx", {
    ...options,
    width: 1200,
    height: 760,
  });
  try {
    await openSearch(app);
    expect(app.shows("id:search-preview-pane")).toBe(false);
    // Drag right edge outward by 180px (symmetric 2x -> 680 + 360 = 1040pt > 860pt).
    await app.drag("id:search-resize-e", { x: 180, y: 0 });
    await app.waitFor("id:search-preview-pane");
    // Closing and reopening during the same app session preserves the resized width.
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:search-panel"));
    await openSearch(app);
    await app.waitFor("id:search-preview-pane");
  } finally {
    app.dispose();
  }
});

test("truncated Files path scan surfaces partial status and still finds open editor files", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  try {
    // Open src/main.ts in Editor first so it is in openTabs.
    await openSearch(app);
    await app.type("id:search-files-query", "main");
    await app.waitFor("id:search-path-0");
    await app.keyboard.press("enter");
    await app.waitFor("id:files-editor");

    // Switch to Files tab and trigger a truncated path scan with no hits.
    await openSearch(app);
    await app.press("id:search-scope-files");
    await app.type("id:search-files-query", "truncated-case");
    await app.waitFor("text:0 · partial scan");
    await app.waitFor("text:Path scan limited · termlevel");
    expect(app.texts().some((text) => text.includes("100,000 items"))).toBe(true);

    // Even when disk path scan is truncated and returns empty, the already-open
    // editor file `src/main.ts` is still surfaced immediately in Files results.
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:search-panel"));
    await openSearch(app);
    await app.press("id:search-scope-files");
    await app.type("id:search-files-query", "main.ts");
    await app.waitFor("id:search-path-0");
    await app.waitFor("text:1 · partial scan");
    expect(app.texts()).toContain("main.ts");
  } finally {
    app.dispose();
  }
});

test("streaming Files path search delivers early hits and Stop keeps arrived matches", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  try {
    await openSearch(app);
    await app.press("id:search-scope-files");
    await app.type("id:search-files-query", "streaming-stop");
    await app.waitFor("id:search-path-0");
    await app.waitFor("id:search-stop");
    expect(app.texts()).toContain("main.ts");
    await app.press("id:search-stop");
    await app.waitUntil(() => !app.shows("id:search-stop"));
    expect(app.shows("id:search-path-0")).toBe(true);
    await app.waitFor("text:1 · partial scan");
  } finally {
    app.dispose();
  }
});

test("multi-agent OSC 7501 and title updates do not restart search lanes or jump panel top", async () => {
  const app = await open("./fixtures/SearchOscChurn.tsx", options);
  try {
    await openSearch(app);
    const initialTop = app.layout("id:search-panel")?.y;
    expect(typeof initialTop).toBe("number");

    await app.type("id:search-files-query", "needle");
    await app.waitFor("text:2 matches in 2 files · termlevel");
    await app.waitFor("id:search-result-0");

    const settledTop = app.layout("id:search-panel")?.y;
    expect(settledTop).toBe(initialTop);

    const beforeCounts = app.texts().find((t) => t.startsWith("path:"));
    expect(beforeCounts).toBeDefined();

    // Burst OSC 7501 updates on the active terminal and background terminals,
    // plus background terminal title updates.
    for (let i = 0; i < 6; i++) {
      await app.keyboard.press("mod+shift+1");
    }
    await new Promise((resolve) => setTimeout(resolve, 250));

    const afterCounts = app.texts().find((t) => t.startsWith("path:"));
    expect(afterCounts).toBe(beforeCounts);
    expect(app.shows("id:search-result-0")).toBe(true);
    expect(app.layout("id:search-panel")?.y).toBe(initialTop);
  } finally {
    app.dispose();
  }
});

test("visible terminal rows still reflect live OSC 7501 transitions while search stays open", async () => {
  const app = await open("./fixtures/SearchOscChurn.tsx", options);
  try {
    await openSearch(app);
    await app.waitFor("id:search-terminal-preview");
    await app.waitFor("text:Working · 40%");

    await app.keyboard.press("mod+shift+2");
    await app.waitFor("text:Needs approval");
    await app.waitFor("text:codex · Apply patch? · +1 pending");

    await app.keyboard.press("mod+shift+3");
    await app.waitFor("text:Done");
  } finally {
    app.dispose();
  }
});

test("floating search defaults to 680pt inline header and stacks scope controls below 600pt", async () => {
  const wide = await open("./fixtures/SearchApp.tsx", options);
  try {
    await openSearch(wide);
    await wide.press("id:search-scope-text");
    await wide.waitFor("id:search-hidden");
    const panel = wide.layout("id:search-panel");
    const tab = wide.layout("id:search-scope-text");
    const dirScope = wide.layout("id:search-dir-scope");
    const hidden = wide.layout("id:search-hidden");
    expect(panel?.width).toBe(680);
    expect(tab).toBeDefined();
    expect(dirScope).toBeDefined();
    expect(hidden).toBeDefined();
    expect(Math.abs(dirScope!.y - tab!.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(hidden!.y - tab!.y)).toBeLessThanOrEqual(2);
    expect(dirScope!.x).toBeGreaterThan(tab!.x + tab!.width);
  } finally {
    wide.dispose();
  }

  const narrow = await open("./fixtures/SearchApp.tsx", { ...options, width: 560 });
  try {
    await openSearch(narrow);
    await narrow.press("id:search-scope-text");
    await narrow.waitFor("id:search-hidden");
    const panel = narrow.layout("id:search-panel");
    const tab = narrow.layout("id:search-scope-text");
    const dirScope = narrow.layout("id:search-dir-scope");
    const hidden = narrow.layout("id:search-hidden");
    expect(panel?.width).toBe(544);
    expect(dirScope!.y).toBeGreaterThanOrEqual(tab!.y + tab!.height);
    expect(Math.abs(hidden!.y - dirScope!.y)).toBeLessThanOrEqual(2);
    expect(hidden!.x).toBeGreaterThan(dirScope!.x + dirScope!.width);
  } finally {
    narrow.dispose();
  }
});

test("stop during debounce prevents stream and snapshot lanes from starting", async () => {
  let textStarts = 0;
  let pathStarts = 0;
  const query = signal("needle");
  const textLane = createStreamLane(() => query() ? { start: () => { textStarts += 1; return { cancel: () => {} }; } } : undefined, { debounceMs: () => 80 });
  const pathLane = createPathStreamLane(() => query() ? { start: () => { pathStarts += 1; return { cancel: () => {} }; } } : undefined, { debounceMs: () => 80 });
  textLane.stop();
  pathLane.stop();
  expect(textLane.pending()).toBe(false);
  expect(pathLane.pending()).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 140));
  expect(textStarts).toBe(0);
  expect(pathStarts).toBe(0);
});

test("createQueryLane cancels the previous host and skips pre-debounce cancels", async () => {
  const host = signal("host-a");
  const query = signal("a");
  const cancelled: string[] = [];
  createQueryLane(() => {
    const h = host();
    return query() ? () => ({ promise: new Promise<string>(() => {}), cancel: () => { cancelled.push(h); } }) : undefined;
  }, { debounceMs: () => 50 });
  query.set("ab");
  expect(cancelled).toEqual([]);
  await new Promise((resolve) => setTimeout(resolve, 80));
  host.set("host-b");
  expect(cancelled).toEqual(["host-a"]);
});

test("readSnippet falls back to full read when readRange stops before target line and root / prefixes work", async () => {
  let fullReadCalls = 0;
  const lines = Array.from({ length: 60 }, (_, i) => `line-${i + 1}-${"x".repeat(600)}`);
  const transport = createSearchPreviewTransport({
    list: async () => ({ entries: [] }),
    read: async () => {
      fullReadCalls += 1;
      return { text: lines.join("\n"), binary: false, truncated: false, lossy: false, bytes: 36_000, modifiedMs: 0 };
    },
    readRange: async () => ({
      text: lines.slice(0, 30).join("\n"), binary: false, eof: false, bytes: 18_000, totalBytes: 36_000, modifiedMs: 0,
    }),
    save: async () => { throw new Error("unused"); },
  });
  const snippet = await transport.readSnippet("/repo", "big.txt", 50);
  expect(fullReadCalls).toBe(1);
  expect(snippet.startLine).toBe(36);
  expect(snippet.lines[14]).toContain("line-50-");
  expect(preferPrefixesForScope(
    { id: "g", kind: "group", label: "Root", root: "/", groupId: "g1" },
    [
      { id: "g", kind: "group", label: "Root", root: "/", groupId: "g1" },
      { id: "c", kind: "terminal-cwd", label: "Sub", root: "/Users/dev/app", groupId: "g1" },
    ],
  )).toEqual(["Users/dev/app"]);
});
