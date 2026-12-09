import { expect, open, test, type App } from "nsh/test";
import { matchSearchActions, parseActionPrefix, type SearchActionItem } from "../../ui/search/actions";
import {
  createHistoryCursor, createSearchHistoryStore, MAX_SEARCH_HISTORY,
  parseSearchHistory, serializeSearchHistory,
} from "../../ui/search/history";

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

test("action matcher scores exact, prefix, acronym, multi-word and > prefix cleanly", () => {
  const sample: SearchActionItem[] = [
    { id: "split-right", title: "Split terminal right", category: "Pane", keywords: ["tile", "vertical"], run: () => {} },
    { id: "settings-hosts", title: "Manage Remote Hosts", category: "Settings", keywords: ["ssh", "p2p"], run: () => {} },
    { id: "toggle-sidebar", title: "Collapse sidebar", category: "View", keywords: ["toggle", "panel"], run: () => {} },
    { id: "git-history", title: "Open Git History", category: "Git", keywords: ["commits", "log"], run: () => {} },
  ];

  expect(parseActionPrefix("  > split")).toEqual({ active: true, term: "split" });
  expect(parseActionPrefix(">")).toEqual({ active: true, term: "" });
  expect(parseActionPrefix("split")).toEqual({ active: false, term: "split" });

  // Exact match wins with top score.
  const exact = matchSearchActions(sample, "Open Git History");
  expect(exact[0]?.action.id).toBe("git-history");
  expect(exact[0]?.score).toBe(1000);

  // Word-initial acronym `str` -> Split terminal right.
  const acronym = matchSearchActions(sample, "str");
  expect(acronym[0]?.action.id).toBe("split-right");
  expect(acronym[0]?.ranges.length).toBeGreaterThan(0);

  // Multi-word category + keyword match.
  const multi = matchSearchActions(sample, "settings p2p");
  expect(multi.map((m) => m.action.id)).toEqual(["settings-hosts"]);
});

test("search history store deduplicates, caps at 30, round-trips JSON, and supports Alt+Up/Down cursor", () => {
  const store = createSearchHistoryStore({ persist: false });
  store.record({ query: "  needle  ", scope: "text", options: { caseSensitive: true, regex: false, wholeWord: true } });
  store.record({ query: "main.ts", scope: "files" });
  // Empty and bare `>` queries are ignored.
  store.record({ query: "   ", scope: "all" });
  store.record({ query: ">", scope: "actions" });
  // Re-recording promotes to the front without duplicating.
  store.record({ query: "needle", scope: "text", options: { caseSensitive: false, regex: true, wholeWord: false } });

  expect(store.entries().map((e) => `${e.scope}:${e.query}`)).toEqual(["text:needle", "files:main.ts"]);
  expect(store.entries()[0]?.regex).toBe(true);
  expect(store.entries()[0]?.caseSensitive).toBeUndefined();

  // Round-trip serialization drops corrupt / invalid entries cleanly.
  const roundTripped = parseSearchHistory(serializeSearchHistory(store.entries()));
  expect(roundTripped.length).toBe(2);
  expect(roundTripped[0]?.query).toBe("needle");
  expect(parseSearchHistory("not-json")).toEqual([]);
  expect(parseSearchHistory(JSON.stringify({ version: 99, entries: [] }))).toEqual([]);

  // Cursor steps older on -1 and returns to unsaved draft on +1.
  let current = "draft";
  const cursor = createHistoryCursor(store.entries, () => current, (next) => { current = next; });
  expect(cursor.step(-1)).toBe(true);
  expect(current).toBe("needle");
  expect(cursor.step(-1)).toBe(true);
  expect(current).toBe("main.ts");
  expect(cursor.step(-1)).toBe(false);
  expect(cursor.step(1)).toBe(true);
  expect(current).toBe("needle");
  expect(cursor.step(1)).toBe(true);
  expect(current).toBe("draft");
  expect(cursor.step(1)).toBe(false);

  // Bounded cap at MAX_SEARCH_HISTORY.
  for (let i = 0; i < MAX_SEARCH_HISTORY + 10; i++) {
    store.record({ query: `query-${i}`, scope: "all" });
  }
  expect(store.entries().length).toBe(MAX_SEARCH_HISTORY);

  store.remove("query-39", "all");
  expect(store.entries().some((e) => e.query === "query-39")).toBe(false);
  store.clear();
  expect(store.entries()).toEqual([]);
});

test("Search Everywhere Actions tab and > prefix find and execute workspace actions", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  try {
    await openSearch(app);
    expect(app.shows("id:search-scope-actions")).toBe(true);

    // Dedicated Actions tab finds and opens Settings -> Hosts cleanly without modal blocking.
    await app.press("id:search-scope-actions");
    await app.type("id:search-files-query", "Manage Remote Hosts");
    await app.waitFor("id:search-action-settings-hosts");
    await app.keyboard.press("enter");
    await app.waitUntil(() => !app.shows("id:search-panel"));
    await app.waitFor("id:settings-dialog");

    // Dismiss Settings and test `>` command palette shorthand directly from `All`.
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:settings-dialog"));

    await openSearch(app);
    await app.type("id:search-files-query", "> Collapse sidebar");
    await app.waitFor("id:search-action-toggle-sidebar");
    await app.keyboard.press("enter");
    await app.waitUntil(() => !app.shows("id:search-panel"));

    // Sidebar is now collapsed; reopening Actions shows "Expand sidebar".
    await openSearch(app);
    await app.press("id:search-scope-actions");
    await app.type("id:search-files-query", "Expand sidebar");
    await app.waitFor("id:search-action-toggle-sidebar");
    expect(app.texts()).toContain("Expand sidebar");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:search-panel"));

    // In `All` tab without `>`, an exact action title promotes to Best match and runs on Enter.
    await openSearch(app);
    await app.type("id:search-files-query", "Manage Remote Hosts");
    await app.waitFor("id:search-action-settings-hosts");
    expect(app.texts()).toContain("Best match");
    await app.keyboard.press("enter");
    await app.waitFor("id:settings-dialog");
  } finally {
    app.dispose();
  }
});

test("Search Everywhere records search history, restores scope/options, cycles with Alt+Up/Down, and clears", async () => {
  const app = await open("./fixtures/SearchApp.tsx", options);
  try {
    // Run a case-sensitive Text search and activate a hit to record it in history.
    await openSearch(app);
    expect(app.shows("id:search-history-button")).toBe(false);
    await app.press("id:search-scope-text");
    await app.press("id:search-case");
    await app.type("id:search-files-query", "needle");
    await app.waitFor("text:1 match in 1 file · termlevel");
    await app.keyboard.press("enter");
    await app.waitFor("id:files-editor");
    expect(app.shows("id:search-panel")).toBe(false);

    // Run a Files search so history has two distinct entries.
    await openSearch(app);
    await app.press("id:search-scope-files");
    await app.type("id:search-files-query", "main");
    await app.waitFor("id:search-path-0");
    await app.keyboard.press("enter");
    await app.waitUntil(() => !app.shows("id:search-panel"));

    // Reopen with empty query: Recent searches lists both entries and history button appears.
    await openSearch(app);
    await app.waitFor("id:search-history-button");
    await app.waitFor("id:search-history-0");
    await app.waitFor("id:search-history-1");
    expect(app.texts()).toContain("Recent searches");

    // Clicking the Text history entry restores query, Text scope, and Match Case (`1 match in 1 file`).
    await app.press("id:search-history-1");
    await app.waitFor("id:search-case");
    await app.waitFor("text:1 match in 1 file · termlevel");

    // Close and reopen, then cycle history via Alt+Up / Alt+Down.
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:search-panel"));
    await openSearch(app);
    await app.keyboard.press("alt+up");
    await app.waitFor("id:search-path-0");
    await app.keyboard.press("alt+down");
    await app.waitFor("id:search-history-0");

    // Remove one entry and then clear the rest.
    await app.press("id:search-history-remove-0");
    await app.waitUntil(() => !app.shows("id:search-history-1"));
    await app.press("id:search-history-clear");
    await app.waitUntil(() => !app.shows("id:search-history-0"));
    expect(app.shows("id:search-history-button")).toBe(false);
  } finally {
    app.dispose();
  }
});
