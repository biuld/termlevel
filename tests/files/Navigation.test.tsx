import { expect, test } from "nsh/test";
import {
  buildSymbolTree,
  createJumpHistory,
  enclosingSymbolAtLine,
  extractMarkdownSymbols,
  extractWordAtRange,
  filterFileSymbols,
  filterSymbolTree,
  findActiveSymbolNodeId,
  flattenSymbolTree,
  resolveDefinitions,
  symbolKindBadge,
} from "../../ui/files/navigation";
import type { FileSymbolSpan, SymbolMatch } from "../../ui/search/types";

const sampleSymbols: FileSymbolSpan[] = [
  { name: "Config", kind: "struct", line: 3, defStartLine: 3, defEndLine: 10, container: "" },
  { name: "load", kind: "method", line: 15, defStartLine: 15, defEndLine: 32, container: "Config" },
  { name: "parseHelper", kind: "function", line: 22, defStartLine: 22, defEndLine: 26, container: "load" },
  { name: "runApp", kind: "function", line: 40, defStartLine: 40, defEndLine: 60, container: "" },
];

test("enclosingSymbolAtLine returns the innermost symbol containing the cursor line", () => {
  expect(enclosingSymbolAtLine(sampleSymbols, 1)).toBe(null);
  expect(enclosingSymbolAtLine(sampleSymbols, 5)?.name).toBe("Config");
  expect(enclosingSymbolAtLine(sampleSymbols, 18)?.name).toBe("load");
  // Nested symbol inside `load` wins over the outer method.
  expect(enclosingSymbolAtLine(sampleSymbols, 24)?.name).toBe("parseHelper");
  expect(enclosingSymbolAtLine(sampleSymbols, 50)?.name).toBe("runApp");
});

test("filterFileSymbols ranks exact, prefix, substring, and fuzzy matches cleanly", () => {
  expect(filterFileSymbols(sampleSymbols, "").map((s) => s.name)).toEqual(["Config", "load", "parseHelper", "runApp"]);
  expect(filterFileSymbols(sampleSymbols, "load").map((s) => s.name)).toEqual(["load", "parseHelper"]);
  expect(filterFileSymbols(sampleSymbols, "pH").map((s) => s.name)).toEqual(["parseHelper"]);
  expect(filterFileSymbols(sampleSymbols, "Config.load").map((s) => s.name)).toEqual(["load"]);
  expect(symbolKindBadge("function").short).toBe("fn");
  expect(symbolKindBadge("struct").short).toBe("S");
});

test("extractWordAtRange and resolveDefinitions prioritize same-file and same-directory symbols", () => {
  const code = "const cfg = load(Config);\nreturn runApp(cfg);\n";
  expect(extractWordAtRange(code, { start: { line: 0, column: 12 }, end: { line: 0, column: 16 } })).toBe("load");
  // Language keywords are skipped.
  expect(extractWordAtRange(code, { start: { line: 0, column: 0 }, end: { line: 0, column: 5 } })).toBe("");

  const wsMatches: SymbolMatch[] = [
    { name: "load", kind: "function", path: "other/deep/mod.ts", line: 9, column: 1, endColumn: 5, container: "", score: 100, ranges: [] },
    { name: "load", kind: "function", path: "src/helper.ts", line: 4, column: 1, endColumn: 5, container: "", score: 100, ranges: [] },
    { name: "load", kind: "method", path: "src/app.ts", line: 15, column: 1, endColumn: 5, container: "Config", score: 100, ranges: [] },
  ];

  // From line 50 of src/app.ts, same-file definition comes first, then same-dir, then other dir.
  const ranked = resolveDefinitions("load", "src/app.ts", 50, sampleSymbols, wsMatches);
  expect(ranked.map((c) => `${c.path}:${c.line}`)).toEqual([
    "src/app.ts:15",
    "src/helper.ts:4",
    "other/deep/mod.ts:9",
  ]);

  // Standing on line 15 itself skips self-definition and keeps external candidates.
  const fromDef = resolveDefinitions("load", "src/app.ts", 15, sampleSymbols, wsMatches);
  expect(fromDef.map((c) => `${c.path}:${c.line}`)).toEqual([
    "src/helper.ts:4",
    "other/deep/mod.ts:9",
  ]);
});

test("JumpHistory tracks back/forward jumps, coalesces nearby moves, and remaps renamed paths", () => {
  const history = createJumpHistory();
  expect(history.canBack()).toBe(false);
  expect(history.canForward()).toBe(false);

  history.recordJump({ path: "src/a.ts", line: 10, column: 1 }, { path: "src/b.ts", line: 42, column: 5 });
  expect(history.canBack()).toBe(true);
  expect(history.canForward()).toBe(false);

  history.recordJump({ path: "src/b.ts", line: 44, column: 2 }, { path: "src/c.ts", line: 8, column: 1 });
  history.renamePrefix("src", "lib");

  expect(history.back({ path: "lib/c.ts", line: 8, column: 1 })).toEqual({ path: "lib/b.ts", line: 44, column: 2 });
  expect(history.canForward()).toBe(true);
  expect(history.back({ path: "lib/b.ts", line: 44, column: 2 })).toEqual({ path: "lib/a.ts", line: 10, column: 1 });
  expect(history.canBack()).toBe(false);

  expect(history.forward()).toEqual({ path: "lib/b.ts", line: 44, column: 2 });
  expect(history.forward()).toEqual({ path: "lib/c.ts", line: 8, column: 1 });
  expect(history.canForward()).toBe(false);
});

test("buildSymbolTree nests span children and Rust impl container methods, and supports filtering and active-line lookup", () => {
  const rustSymbols: FileSymbolSpan[] = [
    { name: "Connection", kind: "struct", line: 10, defStartLine: 10, defEndLine: 15, container: "" },
    { name: "drop", kind: "method", line: 20, defStartLine: 20, defEndLine: 25, container: "Connection" },
    { name: "is_closed", kind: "method", line: 27, defStartLine: 27, defEndLine: 30, container: "Connection" },
    { name: "RECONNECT_BACKOFF", kind: "constant", line: 35, defStartLine: 35, defEndLine: 35, container: "" },
    { name: "external_fn", kind: "method", line: 40, defStartLine: 40, defEndLine: 45, container: "ExternalType" },
  ];
  const tree = buildSymbolTree(rustSymbols);
  expect(tree.map((n) => n.symbol.name)).toEqual(["Connection", "RECONNECT_BACKOFF", "ExternalType"]);
  expect(tree[0].children.map((n) => n.symbol.name)).toEqual(["drop", "is_closed"]);
  expect(tree[2].synthetic).toBe(true);
  expect(tree[2].children.map((n) => n.symbol.name)).toEqual(["external_fn"]);

  // Collapsing Connection hides its methods in flattened output.
  const collapsedRows = flattenSymbolTree(tree, new Set([tree[0].id]));
  expect(collapsedRows.map((r) => `${r.depth}:${r.node.symbol.name}`)).toEqual([
    "0:Connection",
    "0:RECONNECT_BACKOFF",
    "0:ExternalType",
    "1:external_fn",
  ]);

  // Filtering preserves ancestor context for nested matches.
  const filtered = filterSymbolTree(tree, "closed");
  const filteredRows = flattenSymbolTree(filtered.roots, new Set(), {
    forceExpandAll: true,
    matchedIds: filtered.matchedIds,
  });
  expect(filteredRows.map((r) => `${r.depth}:${r.node.symbol.name}:${r.matched}`)).toEqual([
    "0:Connection:false",
    "1:is_closed:true",
  ]);

  // Active symbol lookup resolves innermost matching node.
  expect(findActiveSymbolNodeId(tree, 28)).toBe(tree[0].children[1].id);
  expect(symbolKindBadge("constant").short).toBe("const");
});

test("extractMarkdownSymbols parses heading hierarchy while ignoring fenced code blocks", () => {
  const md = [
    "# Intro",
    "Some text",
    "```md",
    "# Not a heading",
    "```",
    "## Architecture",
    "### Data Path",
    "## Summary",
  ].join("\n");
  const spans = extractMarkdownSymbols(md);
  expect(spans.map((s) => `${s.kind}:${s.name}@${s.line}`)).toEqual([
    "h1:Intro@1",
    "h2:Architecture@6",
    "h3:Data Path@7",
    "h2:Summary@8",
  ]);
  const tree = buildSymbolTree(spans);
  expect(tree.length).toBe(1);
  expect(tree[0].children.map((c) => c.symbol.name)).toEqual(["Architecture", "Summary"]);
  expect(tree[0].children[0].children.map((c) => c.symbol.name)).toEqual(["Data Path"]);
  expect(tree[0].children[0].children[0].anchor).toBe("data-path");
});
