import { signal, type ViewRef } from "nsh";
import { expect, open, test } from "nsh/test";
import type { GitBlame, GitTransport } from "../../ui/git/git-types";
import type { FileSymbolSpan } from "../../ui/search/types";
import { createBufferStore } from "../../ui/files/editor";
import { diffDecorations } from "../../ui/files/git";
import {
  buildBlameIndex,
  CODE_LENS_BLOCK_HEIGHT,
  computeBlameDecorations,
  computeCodeLenses,
  createEditorGitLens,
  formatCodeLensText,
  formatInlineBlame,
  formatRelativeAge,
  formatStatusBarBlame,
  lineIndentColumns,
  lineLengthAt,
} from "../../ui/files/git";

const sampleBlame: GitBlame = {
  commits: [
    {
      oid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      short: "aaaaaaa",
      author: "Alice",
      email: "alice@example.com",
      authorTime: 1_700_000_000,
      summary: "Initial implementation",
      uncommitted: false,
    },
    {
      oid: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      short: "bbbbbbb",
      author: "Bob",
      email: "bob@example.com",
      authorTime: 1_700_200_000,
      summary: "Handle edge case",
      uncommitted: false,
      previousOid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      previousPath: "src/legacy_main.rs",
    },
    {
      oid: "0000000000000000000000000000000000000000",
      short: "0000000",
      author: "Not Committed Yet",
      email: "",
      authorTime: 0,
      summary: "",
      uncommitted: true,
    },
  ],
  spans: [
    { startLine: 1, lineCount: 3, commitIndex: 0, origLine: 1 },
    { startLine: 4, lineCount: 2, commitIndex: 1, origLine: 4 },
    { startLine: 6, lineCount: 1, commitIndex: 2, origLine: 6 },
    { startLine: 7, lineCount: 2, commitIndex: 0, origLine: 7 },
  ],
  oldestTime: 1_700_000_000,
  newestTime: 1_700_200_000,
  truncated: false,
  error: null,
};

test("buildBlameIndex looks up lines, ranges, commit spans, and heat buckets", () => {
  const index = buildBlameIndex(sampleBlame);
  expect(index).not.toBeNull();
  expect(index!.totalLines).toBe(8);
  expect(index!.commitAtLine(1)?.short).toBe("aaaaaaa");
  expect(index!.commitAtLine(4)?.short).toBe("bbbbbbb");
  expect(index!.commitAtLine(6)?.uncommitted).toBe(true);
  expect(index!.commitAtLine(99)).toBeNull();

  expect(index!.spansForCommit("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").length).toBe(2);
  expect(index!.heatBucket(1_700_000_000)).toBe(1);
  expect(index!.heatBucket(1_700_200_000)).toBe(5);

  const range = index!.rangeSummary(1, 6)!;
  expect(range.latest.short).toBe("bbbbbbb");
  expect(range.authorCount).toBe(2);
  expect(range.commitCount).toBe(2);
  expect(range.uncommittedLines).toBe(1);

  expect(formatRelativeAge(1_700_000_000, 1_700_000_180)).toBe("3m ago");
  expect(formatStatusBarBlame(sampleBlame.commits[2]!)).toBe("Not committed yet");
  expect(formatStatusBarBlame(sampleBlame.commits[0]!, 1_700_086_400)).toBe("Alice, 1d ago · aaaaaaa");
  expect(formatCodeLensText(range, 1_700_286_400)).toBe("Bob, 1d ago · 2 authors · 2 commits");
});

test("computeCodeLenses builds file and structural symbol lenses without line collisions", () => {
  const index = buildBlameIndex(sampleBlame)!;
  const symbols: FileSymbolSpan[] = [
    { name: "CONST_IGNORED", kind: "constant", line: 2, defStartLine: 2, defEndLine: 2, container: "" },
    { name: "helper", kind: "function", line: 4, defStartLine: 4, defEndLine: 6, container: "" },
    { name: "duplicateOnLine4", kind: "method", line: 4, defStartLine: 4, defEndLine: 5, container: "" },
    { name: "tail", kind: "function", line: 7, defStartLine: 7, defEndLine: 8, container: "" },
  ];
  const lenses = computeCodeLenses(index, symbols);
  expect(lenses.map((l) => [l.id, l.line])).toEqual([
    ["gitlens:file", 0],
    ["gitlens:sym:3:helper", 3],
    ["gitlens:sym:6:tail", 6],
  ]);
  expect(lenses[1]!.summary.latest.author).toBe("Bob");
  expect(lenses[2]!.summary.latest.author).toBe("Alice");
});

test("computeBlameDecorations preserves working-tree diff marks over heatmap and highlights same commit", () => {
  const index = buildBlameIndex(sampleBlame)!;
  const diffMarks = diffDecorations("@@ -1,4 +1,4 @@\n line1\n-old2\n+new2\n line3\n line4\n");
  const merged = computeBlameDecorations({
    diffMarks,
    blameIndex: index,
    highlightOid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    heatmapEnabled: true,
    heatmapColors: ["#111", "#222", "#333", "#444", "#555"],
    sameCommitBg: "#0000ff11",
    sameCommitRulerColor: "#0000ff",
  });

  // Diff mark covers 0-based line 1, so heatmap for lines 0..3 splits into [0..1) and [2..3).
  const heatmapMarks = merged.filter((m) => m.gutter && m.gutter.style && (m.gutter.style as { backgroundColor?: string }).backgroundColor === "#111");
  expect(heatmapMarks.map((m) => [m.range.start.line, m.range.end.line])).toEqual([
    [0, 1],
    [2, 3],
    [6, 8],
  ]);

  const sameCommitMarks = merged.filter((m) => !!m.lineStyle);
  expect(sameCommitMarks.map((m) => [m.range.start.line, m.range.end.line])).toEqual([
    [0, 3],
    [6, 8],
  ]);

  // Working-tree diff marks stay appended at the end.
  expect(merged.slice(-diffMarks.length)).toEqual(diffMarks);
});

test("createEditorGitLens caches blame and symbols, tracks cursor status, and opens commit popover cleanly", async () => {
  const blameCalls: string[] = [];
  const symbolCalls: string[] = [];
  const openedCommits: Array<{ root: string; oid: string; path: string }> = [];
  const revealedHistoryOids: string[] = [];
  const fileHistoryCalls: Array<{ root: string; path: string; start?: number; end?: number }> = [];

  const active = signal<string | null>("src/main.rs");
  const openTabs = signal(["src/main.rs"]);
  const heatmap = signal(false);
  const codeLens = signal(true);
  const inlineBlame = signal(true);

  const buffers = createBufferStore({
    scopeKey: () => "g",
    openTabs,
    activePath: active,
    reveal: () => null,
    notify: () => {},
    io: () => ({
      read: async () => ({
        text: "l1\nl2\nl3\nfn helper() {\n  1\n}\nfn tail() {\n}\n",
        binary: false,
        truncated: false,
        lossy: false,
        bytes: 40,
        modifiedMs: 100,
      }),
      save: async (_path, value) => ({
        text: value,
        binary: false,
        truncated: false,
        lossy: false,
        bytes: value.length,
        modifiedMs: 200,
      }),
    }),
  });

  const git = {
    blame: async (_root: string, path: string, _ignoreWs?: boolean, rev?: string | null) => {
      blameCalls.push(rev ? `${path}@${rev.slice(0, 7)}` : path);
      return sampleBlame;
    },
    commit: async (_root: string, oid: string) => ({
      commit: { oid, short: oid.slice(0, 7), parents: [], author: "Bob", email: "bob@example.com", timestamp: 1_700_200_000, refs: [], subject: "Handle edge case" },
      body: "Detailed body",
      files: [],
      additions: 2,
      deletions: 0,
      patch: "@@ -1,1 +1,2 @@\n a\n+b\n",
      truncated: false,
      error: null,
    }),
  } as unknown as GitTransport;

  const lens = createEditorGitLens({
    git: () => git,
    fileSymbols: () => async (_root, path) => {
      symbolCalls.push(path);
      return [{ name: "helper", kind: "function", line: 4, defStartLine: 4, defEndLine: 6, container: "" }];
    },
    root: () => "/repo",
    repoRoot: () => "/repo",
    repoPrefix: () => "",
    activeEntry: () => buffers.entry(active()),
    gitMarkFor: () => undefined,
    prefs: {
      statusBar: () => true,
      heatmap,
      codeLens,
      inlineBlame,
      ignoreWhitespace: () => false,
      diffLayout: () => "unified",
      toggleHeatmap: () => heatmap.update((v) => !v),
      toggleCodeLens: () => codeLens.update((v) => !v),
      toggleInlineBlame: () => inlineBlame.update((v) => !v),
    },
    onOpenCommitTab: (root, oid, path) => openedCommits.push({ root, oid, path }),
    onRevealCommitInHistory: (oid) => revealedHistoryOids.push(oid),
    onShowFileHistory: (root, path, start, end) => fileHistoryCalls.push({ root, path, start, end }),
    notify: () => {},
  });

  await new Promise((r) => setTimeout(r, 25));
  const entry = buffers.entry("src/main.rs")!;
  const adapter = lens.paneAdapter("src/main.rs", entry);

  expect(blameCalls).toEqual(["src/main.rs"]);
  expect(symbolCalls).toEqual(["src/main.rs"]);

  // Status bar reflects cursor line 1 (Alice), then updates to line 4 (Bob).
  expect(lens.statusBlame()?.commit.author).toBe("Alice");
  entry.cursor.set({ line: 4, column: 1 });
  expect(lens.statusBlame()?.commit.author).toBe("Bob");

  // CodeLens blocks exist for file header (line 0) and helper (line 3).
  expect(adapter.blocks()).toEqual([
    { id: "gitlens:file", line: 0, placement: "above", height: CODE_LENS_BLOCK_HEIGHT },
    { id: "gitlens:sym:3:helper", line: 3, placement: "above", height: CODE_LENS_BLOCK_HEIGHT },
  ]);

  // Pressing status bar blame toggles an anchored CommitPopover without injecting inline editor blocks.
  const fakeAnchor = {} as ViewRef;
  expect(lens.popover()).toBeNull();
  lens.onStatusBlamePress(fakeAnchor);
  expect(lens.popover()?.commit.short).toBe("bbbbbbb");
  expect(lens.popover()?.placement).toBe("top");
  expect(adapter.blocks().every((b) => b.placement === "above")).toBe(true);

  // Triggering Open commit diff and Reveal in history from the popover delegates cleanly.
  lens.popover()!.onOpenCommitDiff();
  expect(openedCommits).toEqual([{
    root: "/repo",
    oid: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    path: "src/main.rs",
  }]);
  lens.popover()!.onRevealInHistory?.();
  expect(revealedHistoryOids).toEqual(["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"]);

  // Inline end-of-line blame decoration attaches an empty-range label at the end of line 4 (0-based line 3).
  expect(lineLengthAt(entry.text(), 3)).toBe("fn helper() {".length);
  expect(formatInlineBlame(sampleBlame.commits[1]!, 1_700_286_400)).toContain("Bob, 1d ago · Handle edge case");
  const inlineMarks = adapter.decorations().filter((d) => !!d.label);
  expect(inlineMarks.length).toBe(1);
  expect(inlineMarks[0]!.range.start).toEqual({ line: 3, column: "fn helper() {".length });
  expect(inlineMarks[0]!.label).toContain("Bob");

  // File & selection history callbacks route repo-relative paths and 1-based line ranges.
  adapter.showFileHistory?.();
  adapter.showSelectionHistory?.(4, 6);
  expect(fileHistoryCalls).toEqual([
    { root: "/repo", path: "src/main.rs", start: undefined, end: undefined },
    { root: "/repo", path: "src/main.rs", start: 4, end: 6 },
  ]);

  // Stepping backward via Blame before queries the previous revision & path, then resets cleanly.
  lens.popover()!.onBlameBefore?.();
  await new Promise((r) => setTimeout(r, 25));
  expect(blameCalls).toEqual(["src/main.rs", "src/legacy_main.rs@aaaaaaa"]);
  expect(lens.statusBlame()?.text).toContain("[Blame @ aaaaaaa]");
  adapter.resetBlameRevision();
  await new Promise((r) => setTimeout(r, 25));
  expect(lens.statusBlame()?.text).not.toContain("[Blame @");

  // Clicking the same trigger again toggles the popover closed.
  lens.onStatusBlamePress(fakeAnchor);
  expect(lens.popover()).toBeNull();

  // Editing the buffer dismisses any open popover and hides stale blocks/status blame cleanly.
  lens.onStatusBlamePress(fakeAnchor);
  expect(lens.popover()).not.toBeNull();
  entry.text.set("modified unsaved");
  await new Promise((r) => setTimeout(r, 15));
  expect(lens.popover()).toBeNull();
  expect(adapter.blocks()).toEqual([]);
  expect(lens.statusBlame()).toBeNull();
});

test("lineIndentColumns measures spaces, tabs, and mixed indentation for CodeLens alignment", () => {
  const src = [
    "impl GitDiscovery {",
    "    pub fn start() {",
    "\t\tfn tabbed() {}",
    "  \tfn mixed() {}",
    "        fn deep() {}",
  ].join("\n");
  expect(lineIndentColumns(src, 0, 4)).toBe(0);
  expect(lineIndentColumns(src, 1, 4)).toBe(4);
  expect(lineIndentColumns(src, 2, 4)).toBe(8);
  expect(lineIndentColumns(src, 2, 2)).toBe(4);
  expect(lineIndentColumns(src, 3, 4)).toBe(4);
  expect(lineIndentColumns(src, 4, 4)).toBe(8);
  expect(lineIndentColumns(src, 99, 4)).toBe(0);
});

test("indented CodeLensBlock shifts right to match its symbol's leading indentation in native Editor", async () => {
  const app = await open("./fixtures/CodeLensFixture.tsx", { platform: "macos", width: 800, height: 400 });
  try {
    await app.waitFor("id:gitlens-codelens-pill-0");
    await app.waitFor("id:gitlens-codelens-pill-1");
    const pill0 = app.layout("id:gitlens-codelens-pill-0")!;
    const pill1 = app.layout("id:gitlens-codelens-pill-1")!;
    const dx = pill1.x - pill0.x;
    expect(dx).toBeGreaterThanOrEqual(20);
    expect(dx).toBeLessThanOrEqual(40);
  } finally { app.dispose(); }
});
