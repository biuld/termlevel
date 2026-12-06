import { expect, test } from "nsh/test";
import {
  createJumpHistory,
  enclosingSymbolAtLine,
  extractWordAtRange,
  filterFileSymbols,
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
