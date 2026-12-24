import { signal } from "nsh";
import { expect, test } from "nsh/test";
import { createBufferStore } from "../../ui/files/editor";
import { diffHunks, findHunkAtLine, nextHunk, parsePatchHunks, watchGitHunks } from "../../ui/files/git";
import { repoPath, type PathGit } from "../../ui/files/git";

test("a replacement, an insertion, and a trailing deletion keep working-tree lines", () => {
  const patch = [
    "diff --git a/a.ts b/a.ts",
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -1,5 +1,5 @@",
    " same",
    "-old",
    "+new",
    "+extra",
    " same2",
    "-tail",
    "",
  ].join("\n");
  expect(diffHunks(patch)).toEqual({
    spans: [{ kind: "edit", start: 1, end: 3 }],
    deletions: [
      { line: 1, column: 0 },
      { line: 3, column: 1 },
    ],
  });
});

test("an insertion and a deletion at the start stay on their boundaries", () => {
  const added = ["@@ -1,2 +1,3 @@", " same", "+added", " same2"].join("\n");
  expect(diffHunks(added).spans).toEqual([{ kind: "add", start: 1, end: 2 }]);
  expect(diffHunks(added).deletions).toEqual([]);

  const removed = ["@@ -1,2 +1,1 @@", "-gone", " keep"].join("\n");
  expect(diffHunks(removed)).toEqual({ spans: [], deletions: [{ line: 0, column: 0 }] });
});

test("a new file is entirely added and a binary diff has no lines", () => {
  const patch = ["--- /dev/null", "+++ b/new.ts", "@@ -0,0 +1,2 @@", "+one", "+two"].join("\n");
  expect(diffHunks(patch).spans).toEqual([{ kind: "add", start: 0, end: 2 }]);
  expect(diffHunks("Binary files a/pic and b/pic differ")).toEqual({ spans: [], deletions: [] });
});

test("a group file path joins the repository prefix", () => {
  expect(repoPath("app", "src/main.ts")).toBe("app/src/main.ts");
  expect(repoPath("", "main.ts")).toBe("main.ts");
  expect(repoPath(null, "main.ts")).toBeNull();
});

test("watchGitHunks caches marks per buffer across tab switches and clears marks when dirty", async () => {
  const diffCalls: string[] = [];
  const active = signal<string | null>("a.ts");
  const openTabs = signal(["a.ts", "b.ts"]);
  const buffers = createBufferStore({
    scopeKey: () => "g",
    openTabs,
    activePath: active,
    reveal: () => null,
    notify: () => {},
    io: () => ({
      read: async (path) => ({ text: `one\n${path}\n`, binary: false, truncated: false, lossy: false, bytes: 10, modifiedMs: 1 }),
      save: async (_path, value) => ({ text: value, binary: false, truncated: false, lossy: false, bytes: value.length, modifiedMs: 2 }),
    }),
  });
  const mark: PathGit = { status: "M", staged: false, unstaged: true, untracked: false, conflicted: false, deleted: false };
  watchGitHunks({
    diff: async (_root, path) => {
      diffCalls.push(path);
      return `@@ -1,1 +1,2 @@\n one\n+${path}\n`;
    },
    root: () => "/proj",
    entry: () => buffers.entry(active()),
    mark: () => (active() ? mark : undefined),
    prefix: () => "",
  });

  await new Promise((resolve) => setTimeout(resolve, 15));
  expect(diffCalls).toEqual(["a.ts"]);
  expect(buffers.entry("a.ts")!.lineMarks().length).toBeGreaterThan(0);

  // Switch to b.ts, then back to a.ts: a.ts keeps its cached marks without spawning a second diff.
  active.set("b.ts");
  await new Promise((resolve) => setTimeout(resolve, 15));
  expect(diffCalls).toEqual(["a.ts", "b.ts"]);
  expect(buffers.entry("a.ts")!.lineMarks().length).toBeGreaterThan(0);
  expect(buffers.entry("b.ts")!.lineMarks().length).toBeGreaterThan(0);

  active.set("a.ts");
  await new Promise((resolve) => setTimeout(resolve, 15));
  expect(diffCalls).toEqual(["a.ts", "b.ts"]);
  expect(buffers.entry("a.ts")!.lineMarks().length).toBeGreaterThan(0);

  // Editing a.ts clears its lineMarks without affecting b.ts.
  buffers.entry("a.ts")!.text.set("dirty");
  await new Promise((resolve) => setTimeout(resolve, 15));
  expect(buffers.entry("a.ts")!.lineMarks()).toEqual([]);
  expect(buffers.entry("b.ts")!.lineMarks().length).toBeGreaterThan(0);

  // Saving a.ts bumps diskVersion and re-fetches line marks cleanly.
  await buffers.entry("a.ts")!.save();
  await new Promise((resolve) => setTimeout(resolve, 15));
  expect(diffCalls).toEqual(["a.ts", "b.ts", "a.ts"]);
  expect(buffers.entry("a.ts")!.lineMarks().length).toBeGreaterThan(0);
  expect(buffers.entry("a.ts")!.hunks().length).toBe(1);
});

test("parsePatchHunks extracts navigable working-tree change blocks with standalone patches", () => {
  const patch = [
    "diff --git a/src/app.ts b/src/app.ts",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1,6 +1,7 @@",
    " keep1",
    "-oldA",
    "+newA",
    "+newB",
    " keep2",
    " keep3",
    "-removedTail",
    " keep4",
    "",
  ].join("\n");
  const hunks = parsePatchHunks("src/app.ts", patch);
  expect(hunks.length).toBe(2);
  expect(hunks[0].kind).toBe("edit");
  expect(hunks[0].startLine).toBe(1);
  expect(hunks[0].endLine).toBe(2);
  expect(hunks[0].removedLines).toEqual(["oldA"]);
  expect(hunks[0].addedLines).toEqual(["newA", "newB"]);
  expect(hunks[0].patch).toContain("-oldA\n+newA\n+newB");

  expect(hunks[1].kind).toBe("delete");
  expect(hunks[1].removedLines).toEqual(["removedTail"]);

  expect(findHunkAtLine(hunks, 2)?.index).toBe(0);
  expect(findHunkAtLine(hunks, 0)).toBe(null);

  expect(nextHunk(hunks, 0, 1)?.index).toBe(0);
  expect(nextHunk(hunks, 1, 1)?.index).toBe(1);
  expect(nextHunk(hunks, 10, 1)?.index).toBe(0);
  expect(nextHunk(hunks, 1, -1)?.index).toBe(1);
});

test("watchGitHunks computes live in-memory gutter marks while editing dirty buffers when HEAD baseline is known", async () => {
  const active = signal<string | null>("clean.ts");
  const openTabs = signal(["clean.ts"]);
  const buffers = createBufferStore({
    scopeKey: () => "g",
    openTabs,
    activePath: active,
    reveal: () => null,
    notify: () => {},
    io: () => ({
      read: async () => ({
        text: "line1\nline2\nline3\n",
        binary: false,
        truncated: false,
        lossy: false,
        bytes: 18,
        modifiedMs: 1,
      }),
      save: async (_path, value) => ({
        text: value,
        binary: false,
        truncated: false,
        lossy: false,
        bytes: value.length,
        modifiedMs: 2,
      }),
    }),
  });
  watchGitHunks({
    diffContent: async () => ({ patch: "", oldText: "line1\nline2\nline3\n", newText: "line1\nline2\nline3\n" }),
    inRepo: () => true,
    root: () => "/proj",
    entry: () => buffers.entry(active()),
    mark: () => undefined,
    prefix: () => "",
  });

  await new Promise((r) => setTimeout(r, 20));
  const entry = buffers.entry("clean.ts")!;
  expect(entry.lineMarks()).toEqual([]);

  // Editing an initially clean tracked file computes live gutter marks before saving to disk.
  entry.text.set("line1\nmodified2\nextra\nline3\n");
  await new Promise((r) => setTimeout(r, 120));
  expect(entry.dirty()).toBe(true);
  expect(entry.lineMarks().length).toBeGreaterThan(0);
  expect(entry.hunks().length).toBe(1);
  expect(entry.hunks()[0]!.addedLines).toEqual(["modified2", "extra"]);
});
