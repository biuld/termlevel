import { expect, test } from "nsh/test";
import { buildFileTree, hasTreeItem, isMarker, rememberExpanded } from "../../ui/files/tree";
import type { DirectoryListing } from "../../ui/files/types";
import { buildBranchTree } from "../../ui/git/branch-tree";
import { buildPathTree } from "../../ui/git/changes-tree";
import {
  clampHorizontalScrollOffset,
  clampOffsetAfterShrink,
  computeHorizontalRevealOffset,
  estimateTreeLabelWidth,
  flattenTree,
} from "../../ui/shared/VirtualTree";

const root: DirectoryListing = {
  entries: [
    { name: "src", kind: "directory", hidden: false },
    { name: ".env", kind: "file", hidden: true },
    { name: "readme.md", kind: "file", hidden: false },
  ],
  truncated: false,
  unreadable: null,
};

test("a directory keeps a placeholder until it is expanded", () => {
  const closed = buildFileTree({ "": root }, [], false);
  expect(closed.items.map((item) => item.label)).toEqual(["src", "readme.md"]);
  expect(closed.items[0].children?.[0].label).toBe("Loading…");
  const open = buildFileTree({ "": root, src: { entries: [], truncated: false, unreadable: null } }, ["src"], false);
  expect(open.items[0].children?.[0].label).toBe("Empty folder");
});

test("hidden files stay out until the switch is on", () => {
  const shown = buildFileTree({ "": root }, [], true);
  expect(shown.items.map((item) => item.label)).toEqual(["src", ".env", "readme.md"]);
});

test("a watch failure is a marker row on that folder and never collides with a file named watch", () => {
  const open = buildFileTree(
    {
      "": root,
      src: { entries: [{ name: "watch", kind: "file", hidden: false }], truncated: false, unreadable: null },
    },
    ["src"],
    false,
    { src: "This folder cannot be watched." },
  );
  expect(open.items[0].children?.map((item) => item.label)).toEqual([
    "This folder cannot be watched.",
    "watch",
  ]);
  expect(open.items[0].children?.[0].disabled).toBe(true);
  expect(isMarker(open.items[0].children![0].id)).toBe(true);
  expect(isMarker(open.items[0].children![1].id)).toBe(false);
  expect(open.items[0].children![0].id).not.toBe(open.items[0].children![1].id);
});

test("expanded paths keep the newest ones when the cap is reached", () => {
  const current = Array.from({ length: 128 }, (_, index) => `dir-${index}`);
  const next = rememberExpanded(current, [...current, "fresh"]);
  expect(next).toHaveLength(128);
  expect(next[0]).toBe("fresh");
  expect(next.includes("dir-127")).toBe(false);
});

test("hasTreeItem checks loaded non-marker rows including nested and hidden paths", () => {
  const closed = buildFileTree({ "": root }, [], false);
  expect(hasTreeItem(closed.items, "readme.md")).toBe(true);
  expect(hasTreeItem(closed.items, "src/index.ts")).toBe(false);
  expect(hasTreeItem(closed.items, ".env")).toBe(false);
  expect(hasTreeItem(closed.items, "src/\0pending")).toBe(false);

  const open = buildFileTree(
    {
      "": root,
      src: { entries: [{ name: "index.ts", kind: "file", hidden: false }], truncated: false, unreadable: null },
    },
    ["src"],
    true,
    {},
    {
      prefix: "",
      repoRoot: "/proj",
      files: new Map(),
      folders: new Set(),
      folderStatus: new Map(),
    },
  );
  expect(hasTreeItem(open.items, ".env")).toBe(true);
  expect(hasTreeItem(open.items, "src/index.ts")).toBe(true);
  expect(hasTreeItem(open.items, "src/missing.ts")).toBe(false);
});

test("buildPathTree compacts single-child folder chains for deep hierarchies like Java packages", () => {
  const javaTree = buildPathTree([
    { path: "src/main/java/com/example/app/service/UserService.java" },
    { path: "src/main/java/com/example/app/controller/UserController.java" },
    { path: "src/test/java/com/example/app/UserServiceTest.java" },
  ]);
  expect(javaTree.items.map((item) => item.label)).toEqual(["src"]);
  const srcChildren = javaTree.items[0].children!;
  expect(srcChildren.map((item) => item.label)).toEqual([
    "main/java/com/example/app",
    "test/java/com/example/app",
  ]);
  expect(srcChildren[0].id).toBe("dir:src/main/java/com/example/app");
  expect(srcChildren[0].children!.map((item) => item.label)).toEqual(["controller", "service"]);
  expect(srcChildren[0].children![1].children!.map((item) => item.label)).toEqual(["UserService.java"]);
  expect(srcChildren[1].children!.map((item) => item.label)).toEqual(["UserServiceTest.java"]);

  // Single deep path compacts all ancestor folders into one root folder row.
  const single = buildPathTree([
    { path: "src/main/java/com/example/app/Main.java" },
  ]);
  expect(single.items.map((item) => ({ id: item.id, label: item.label }))).toEqual([
    { id: "dir:src/main/java/com/example/app", label: "src/main/java/com/example/app" },
  ]);
  expect(single.items[0].children!.map((item) => item.label)).toEqual(["Main.java"]);

  // A folder with a direct sibling file does not merge with its child directory.
  const mixed = buildPathTree([
    { path: "src/index.ts" },
    { path: "src/a/b/c.ts" },
  ]);
  expect(mixed.items[0].label).toBe("src");
  expect(mixed.items[0].children!.map((item) => item.label)).toEqual(["a/b", "index.ts"]);
});

test("buildBranchTree groups slash-prefixed branches into nested folders with compaction and pins the current branch first", () => {
  const tree = buildBranchTree([
    { name: "feature/auth/login", fullName: "refs/heads/feature/auth/login", kind: "local", current: false, target: "1" },
    { name: "master", fullName: "refs/heads/master", kind: "local", current: true, target: "2" },
    { name: "origin/master", fullName: "refs/remotes/origin/master", kind: "remote", current: false, target: "2" },
    { name: "origin/feature/ui", fullName: "refs/remotes/origin/feature/ui", kind: "remote", current: false, target: "3" },
    { name: "v1.0", fullName: "refs/tags/v1.0", kind: "tag", current: false, target: "2" },
  ]);

  expect(tree.items.map((item) => item.id)).toEqual(["group:local", "group:remote", "group:tags"]);
  // Current branch `master` sits first under Local, followed by compacted folder `feature/auth`.
  expect(tree.items[0].children!.map((item) => ({ id: item.id, label: item.label }))).toEqual([
    { id: "branch:refs/heads/master", label: "master" },
    { id: "folder:local:feature/auth", label: "feature/auth" },
  ]);
  expect(tree.items[0].children![1].children!.map((item) => item.label)).toEqual(["login"]);

  // Remote splits `origin` folder into `feature` folder + `master` leaf.
  expect(tree.items[1].children!.map((item) => ({ id: item.id, label: item.label }))).toEqual([
    { id: "folder:remote:origin", label: "origin" },
  ]);
  expect(tree.items[1].children![0].children!.map((item) => item.label)).toEqual(["feature", "master"]);
  expect(tree.items[1].children![0].children![0].children!.map((item) => item.label)).toEqual(["ui"]);
  expect(tree.folders).toContain("folder:local:feature/auth");
  expect(tree.folders).toContain("folder:remote:origin");
});

test("flattenTree respects expansion and reuses unchanged row objects", () => {
  const items = [
    {
      id: "a",
      label: "a",
      children: [
        { id: "a/1.ts", label: "1.ts" },
        { id: "a/2.ts", label: "2.ts" },
      ],
    },
    { id: "b", label: "b" },
  ];
  const collapsed = flattenTree(items, []);
  expect(collapsed.rows.map((r) => [r.entry.id, r.entry.depth, r.entry.folder, r.expanded])).toEqual([
    ["a", 0, true, false],
    ["b", 0, false, false],
  ]);
  expect(collapsed.ancestorsById.get("a/2.ts")).toEqual(["a"]);

  const prevMap = new Map(collapsed.rows.map((r) => [r.entry.id, r]));
  const expanded = flattenTree(items, ["a"], prevMap);
  expect(expanded.rows.map((r) => [r.entry.id, r.entry.depth, r.parentId])).toEqual([
    ["a", 0, null],
    ["a/1.ts", 1, "a"],
    ["a/2.ts", 1, "a"],
    ["b", 0, null],
  ]);
  // Unchanged leaf row object `b` is reused across flattens.
  expect(expanded.rows[3]).toBe(collapsed.rows[1]);
});

test("clampOffsetAfterShrink prevents negative scroll offsets when rows above the viewport collapse", () => {
  const bigFolder = {
    id: "big",
    label: "big",
    children: Array.from({ length: 30 }, (_, i) => ({ id: `big/f-${i}.ts`, label: `f-${i}.ts` })),
  };
  const rest = Array.from({ length: 30 }, (_, i) => ({ id: `tail-${i}.ts`, label: `tail-${i}.ts` }));
  const items = [bigFolder, ...rest];

  const before = flattenTree(items, ["big"]);
  const after = flattenTree(items, []);

  // Scrolled into `big` (y=360) so `tail-0.ts` sits near the bottom of the 500 pt viewport (fromTop ≈ 388).
  // Collapsing `big` moves `tail-0.ts` to index 1, which would project to 28 - 388 = -360 without clamping.
  const clamped = clampOffsetAfterShrink(before.rows, after.indexById, after.rows.length, 360, 500, 24, 4);
  expect(clamped).toBe(0);

  // When scrolled far below `big` (y=1000), `tail-10.ts` stays well above top so normal anchoring stays untouched.
  const untouched = clampOffsetAfterShrink(before.rows, after.indexById, after.rows.length, 1000, 500, 24, 4);
  expect(untouched).toBeNull();
});

test("horizontal scroll helpers reveal deeply nested files and clamp on collapse", () => {
  expect(estimateTreeLabelWidth("index.ts")).toBeGreaterThan(40);
  expect(estimateTreeLabelWidth("深层目录文件.tsx")).toBeGreaterThan(estimateTreeLabelWidth("file.tsx"));

  // Deep file extending past a 220 pt viewport scrolls horizontally to reveal its label.
  const revealDeep = computeHorizontalRevealOffset({
    rowIndent: 162,
    rowRight: 310,
    scrollX: 0,
    contentWidth: 340,
    viewportWidth: 220,
  });
  expect(revealDeep).toBe(102);

  // Very long deep file aligns to its indent so icon + start of filename stay visible.
  const revealVeryLong = computeHorizontalRevealOffset({
    rowIndent: 218,
    rowRight: 520,
    scrollX: 0,
    contentWidth: 520,
    viewportWidth: 220,
  });
  expect(revealVeryLong).toBe(202);

  // Shallow file already inside the current horizontal viewport does not jump.
  const alreadyVisible = computeHorizontalRevealOffset({
    rowIndent: 22,
    rowRight: 160,
    scrollX: 0,
    contentWidth: 340,
    viewportWidth: 220,
  });
  expect(alreadyVisible).toBeNull();

  // Shallow file off to the left of the current scroll snaps back left.
  const backLeft = computeHorizontalRevealOffset({
    rowIndent: 8,
    rowRight: 120,
    scrollX: 140,
    contentWidth: 340,
    viewportWidth: 220,
  });
  expect(backLeft).toBe(0);

  // Collapsing deep folders clamps scrollX back within the shrunk content width.
  expect(clampHorizontalScrollOffset(140, 220, 220)).toBe(0);
  expect(clampHorizontalScrollOffset(140, 300, 220)).toBe(80);
  expect(clampHorizontalScrollOffset(40, 300, 220)).toBeNull();
});
