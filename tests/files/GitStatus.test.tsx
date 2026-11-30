import { signal } from "nsh";
import { expect, test } from "nsh/test";
import { fileGitTone, gitOverlay, gitScope, groupFilePath, isPathIgnored, parentDirectories } from "../../ui/files/git-status";
import { createDirectoryTreeController } from "../../ui/files/FilesPanel/directory-tree";
import { buildFileTree, rowTitle } from "../../ui/files/tree";
import type { GitChange, GitTransport } from "../../ui/git/git-types";
import type { DirectoryListing, FilesTransport } from "../../ui/files/types";

function change(path: string, status: string, staged = false): GitChange {
  return {
    path, status, staged, unstaged: !staged, untracked: status === "?", conflicted: status === "U", kind: "ordinary",
  };
}

const listing: DirectoryListing = {
  entries: [
    { name: "src", kind: "directory", hidden: false },
    { name: "readme.md", kind: "file", hidden: false },
  ],
  truncated: false,
  unreadable: null,
};

test("git paths inside the group become file marks", () => {
  const overlay = gitOverlay(
    [change("app/src/main.ts", "M", true), change("app/src/gone.ts", "D"), change("other/skip.ts", "?")],
    "/repo",
    "/repo/app",
  );
  expect(overlay.files.get("src/main.ts")).toEqual({
    status: "M", staged: true, unstaged: false, untracked: false, conflicted: false, deleted: false,
  });
  expect(overlay.files.get("src/gone.ts")?.deleted).toBe(true);
  expect(overlay.files.has("other/skip.ts")).toBe(false);
  expect(overlay.prefix).toBe("app");
  expect([...overlay.folders]).toEqual(["src"]);
});

test("the open file uses the same scope words as Changes", () => {
  const overlay = gitOverlay([
    change("a.ts", "M", true),
    { ...change("b.ts", "M"), staged: true, unstaged: true },
    change("c.ts", "?"),
    change("d.ts", "U"),
  ], "/repo", "/repo");
  expect(gitScope(overlay.files.get("a.ts")!)).toBe("Staged");
  expect(gitScope(overlay.files.get("b.ts")!)).toBe("Staged + Unstaged");
  expect(gitScope(overlay.files.get("c.ts")!)).toBe("Untracked");
  expect(gitScope(overlay.files.get("d.ts")!)).toBe("Conflict");
});

test("a change path maps onto the group directory", () => {
  expect(groupFilePath("/repo", "/repo", "src/app.rs")).toBe("src/app.rs");
  expect(groupFilePath("/Users/test/repo", "~/repo", "src/app.rs", "/Users/test")).toBe("src/app.rs");
  expect(groupFilePath("/repo", "/repo/app", "app/src/main.ts")).toBe("src/main.ts");
  expect(groupFilePath("/repo/app", "/repo", "src/main.ts")).toBe("app/src/main.ts");
  expect(groupFilePath("/private/tmp/repo", "/tmp/repo", "note.txt")).toBe("note.txt");
  expect(groupFilePath("/repo", "/repo", "other/skip.ts")).toBe("other/skip.ts");
  expect(groupFilePath("/repo", "/elsewhere", "src/app.rs")).toBe(null);
  expect(groupFilePath("/repo", "/repo/app", "other/skip.ts")).toBe(null);
  expect(parentDirectories("src/files/tree.ts")).toEqual(["src", "src/files"]);
});

test("a canonical tmp path matches the private prefix", () => {
  const overlay = gitOverlay([change("note.txt", "A")], "/private/tmp/repo", "/tmp/repo");
  expect(overlay.files.get("note.txt")?.status).toBe("A");
});

test("a deleted file is omitted from the file tree while its parent folder keeps modified status", () => {
  const overlay = gitOverlay([change("src/gone.ts", "D"), change("readme.md", "?")], "/repo", "/repo");
  const tree = buildFileTree(
    { "": listing, src: { entries: [], truncated: false, unreadable: null } },
    ["src"],
    false,
    {},
    overlay,
  );
  expect(tree.items.map((item) => rowTitle(item.label))).toEqual(["src", "readme.md"]);
  expect(tree.items[0].label.endsWith("\u200b+m")).toBe(true);
  expect(tree.items[1].label.includes("?")).toBe(true);
  expect(tree.items[0].children?.map((item) => rowTitle(item.label))).toEqual(["Empty folder"]);
});

test("folder Git status propagates by priority (conflicted > modified > added) and maps file tones", () => {
  const overlay = gitOverlay([
    change("added-only/new.ts", "?"),
    change("mixed/new.ts", "A", true),
    change("mixed/edit.ts", "M"),
    change("conflict/edit.ts", "M"),
    change("conflict/clash.ts", "U"),
    change("deleted-only/old.ts", "D"),
  ], "/repo", "/repo");
  expect(overlay.folderStatus.get("added-only")).toBe("added");
  expect(overlay.folderStatus.get("mixed")).toBe("modified");
  expect(overlay.folderStatus.get("conflict")).toBe("conflicted");
  expect(overlay.folderStatus.get("deleted-only")).toBe("modified");

  expect(fileGitTone(overlay.files.get("added-only/new.ts")!)).toBe("added");
  expect(fileGitTone(overlay.files.get("mixed/new.ts")!)).toBe("added");
  expect(fileGitTone(overlay.files.get("mixed/edit.ts")!)).toBe("modified");
  expect(fileGitTone(overlay.files.get("conflict/clash.ts")!)).toBe("conflicted");
  expect(fileGitTone(overlay.files.get("deleted-only/old.ts")!)).toBe("deleted");
});

test("gitignore matching propagates to descendants without prefix collisions and invalidates tree labels", () => {
  const ignored = new Set(["target", "docs/generated.md"]);
  expect(isPathIgnored("target", ignored)).toBe(true);
  expect(isPathIgnored("target/debug/app", ignored)).toBe(true);
  expect(isPathIgnored("targets/app", ignored)).toBe(false);
  expect(isPathIgnored("docs/generated.md", ignored)).toBe(true);
  expect(isPathIgnored("docs/guide.md", ignored)).toBe(false);

  const rootWithTarget: DirectoryListing = {
    entries: [
      { name: "src", kind: "directory", hidden: false },
      { name: "target", kind: "directory", hidden: false },
      { name: "readme.md", kind: "file", hidden: false },
    ],
    truncated: false,
    unreadable: null,
  };
  const targetListing: DirectoryListing = {
    entries: [{ name: "debug", kind: "directory", hidden: false }],
    truncated: false,
    unreadable: null,
  };
  const tree = buildFileTree(
    { "": rootWithTarget, target: targetListing },
    ["target"],
    false,
    {},
    gitOverlay([], "/repo", "/repo"),
    ignored,
  );
  expect(tree.items.map((item) => rowTitle(item.label))).toEqual(["src", "target", "readme.md"]);
  expect(tree.items[0].label).toBe("src");
  expect(tree.items[1].label).toBe("target\u200b!");
  expect(tree.items[1].children?.[0].label).toBe("debug\u200b!");
  expect(tree.items[2].label).toBe("readme.md");
});

test("directory tree queries git check-ignore incrementally per newly loaded directory", async () => {
  const ignoredBatches: string[][] = [];
  const expanded = signal<string[]>([]);
  const files: FilesTransport = {
    list: async (_root, directory) => {
      if (directory === "") {
        return {
          entries: [
            { name: "src", kind: "directory", hidden: false },
            { name: "target", kind: "directory", hidden: false },
          ],
          truncated: false,
          unreadable: null,
        };
      }
      if (directory === "src") {
        return {
          entries: [{ name: "main.ts", kind: "file", hidden: false }],
          truncated: false,
          unreadable: null,
        };
      }
      return { entries: [], truncated: false, unreadable: null };
    },
    read: async () => ({ text: "", binary: false, truncated: false, lossy: false, bytes: 0, modifiedMs: 0 }),
    save: async (_r, _p, text) => ({ text, binary: false, truncated: false, lossy: false, bytes: text.length, modifiedMs: 1 }),
    absolute: async (root, path) => path ? `${root}/${path}` : root,
    terminalDirectory: async (root) => root,
    reveal: async () => {},
    openWithDefaultApp: async () => {},
    trash: async () => {},
  };
  const git = {
    status: async () => ({ repo: true, root: "/repo", branch: "main", detached: false, ahead: 0, behind: 0, changes: [], truncated: false }),
    ignored: async (_root: string, paths: string[]) => {
      ignoredBatches.push([...paths]);
      return paths.filter((p) => p === "target/");
    },
  } as unknown as GitTransport;

  const ctrl = createDirectoryTreeController({
    scopeKey: () => "g\0/repo",
    root: () => "/repo",
    expanded: () => expanded(),
    showHidden: () => false,
    openTabs: () => [],
    transport: () => files,
    git: () => git,
    watchActive: () => true,
    gitPaused: () => true,
    liveRepoStatus: () => ({ repo: true, root: "/repo", branch: "main", detached: false, ahead: 0, behind: 0, changes: [], truncated: false }),
    onRefreshExternalGit: () => {},
    onInvalidateDirectories: () => {},
    onInvalidateAllBuffers: () => {},
    onCloseTab: () => {},
    onScopeSwitched: () => {},
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  await settle();
  expect(ignoredBatches).toEqual([["src/", "target/"]]);
  expect(ctrl.ignoredPaths().has("target")).toBe(true);

  // Expanding `src` only queries `src/main.ts` without re-sending root entries.
  expanded.set(["src"]);
  await settle();
  expect(ignoredBatches).toEqual([["src/", "target/"], ["src/main.ts"]]);
  expect(ctrl.ignoredPaths().has("target")).toBe(true);
});
