import { expect, test } from "nsh/test";
import { buildFileTree, hasTreeItem, isMarker, rememberExpanded } from "../../ui/files/tree";
import type { DirectoryListing } from "../../ui/files/types";
import { buildBranchTree } from "../../ui/git/branch-tree";
import { buildPathTree } from "../../ui/git/changes-tree";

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

test("hasTreeItem checks loaded non-marker rows including nested and git-deleted paths", () => {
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
      deleted: new Map([["src", ["gone.ts"]]]),
    },
  );
  expect(hasTreeItem(open.items, ".env")).toBe(true);
  expect(hasTreeItem(open.items, "src/index.ts")).toBe(true);
  expect(hasTreeItem(open.items, "src/gone.ts")).toBe(true);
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
