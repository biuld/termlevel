import { mount } from "nsh";
import { WorkspaceApp } from "../../../ui/app/WorkspaceApp";
import { createWorkspace } from "../../../ui/workspace/state";
import type { DirectoryListing, FilesTransport, FileText } from "../../../ui/files/types";
import type { GitBranch, GitCommit, GitCommitDetail, GitRepoStatus, GitTransport, GitWorktree } from "../../../ui/git/git-types";
import { PreviewTerminal } from "../../workspace/fixtures/preview/Terminal";

const root = "/Users/demo/Projects/termlevel";

const textFiles = new Map<string, string>([
  ["README.md", "# Termlevel\n\nUnified editor workspace.\n"],
  ["src/app.ts", "export const version = 1;\n"],
  ["src/util.ts", "export const ok = true;\n"],
]);

const commits: GitCommit[] = [
  {
    oid: "aaaaaaa111111111111111111111111111111111",
    short: "aaaaaaa",
    parents: ["bbbbbbb222222222222222222222222222222222"],
    author: "Avery",
    email: "avery@example.com",
    timestamp: 1_763_500_800,
    refs: ["HEAD -> main"],
    subject: "Unify editor workspace",
  },
  {
    oid: "bbbbbbb222222222222222222222222222222222",
    short: "bbbbbbb",
    parents: [],
    author: "Sam",
    email: "sam@example.com",
    timestamp: 1_763_499_800,
    refs: ["origin/main"],
    subject: "Initial commit",
  },
];

const branches: GitBranch[] = [
  { name: "main", fullName: "refs/heads/main", kind: "local", current: true, upstream: "origin/main", target: commits[0].oid },
  { name: "origin/main", fullName: "refs/remotes/origin/main", kind: "remote", current: false, upstream: null, target: commits[1].oid },
];

const worktrees: GitWorktree[] = [
  { path: root, branch: "main", head: commits[0].oid, bare: false, detached: false, main: true, current: true },
];

const status: GitRepoStatus = {
  repo: true,
  root,
  branch: "main",
  detached: false,
  upstream: "origin/main",
  ahead: 1,
  behind: 0,
  operation: null,
  changes: [
    { path: "README.md", status: "M", staged: false, unstaged: true, untracked: false, conflicted: false, kind: "ordinary" },
    { path: "src/app.ts", status: "M", staged: true, unstaged: false, untracked: false, conflicted: false, kind: "ordinary" },
  ],
  truncated: false,
  error: null,
};

function makeDetail(oid: string): GitCommitDetail {
  const commit = commits.find((c) => c.oid === oid) ?? commits[0];
  const filePath = oid === commits[0].oid ? "src/util.ts" : "README.md";
  return {
    commit,
    body: `Details for ${commit.short}`,
    files: [{ path: filePath, status: "M" }],
    patch: `--- a/${filePath}\n+++ b/${filePath}\n@@ -1 +1 @@\n-old\n+new from ${commit.short}\n`,
    truncated: false,
    error: null,
  };
}

function createLeaseGit(): GitTransport {
  const active = new Map<string, () => void>();
  const runCancellable = <T,>(channel: string, produce: () => T): Promise<T> => {
    active.get(channel)?.();
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const cancel = () => {
        if (settled) return;
        settled = true;
        active.delete(channel);
        reject(new Error("Git query cancelled."));
      };
      active.set(channel, cancel);
      setTimeout(() => {
        if (settled) return;
        settled = true;
        active.delete(channel);
        resolve(produce());
      }, 10);
    });
  };
  return {
    fork: createLeaseGit,
    cancel: (channel) => {
      if (channel) { active.get(channel)?.(); return; }
      for (const cancel of [...active.values()]) cancel();
    },
    dispose: () => {
      for (const cancel of [...active.values()]) cancel();
    },
    status: () => runCancellable("status", () => status),
    diff: (_repoRoot, path, mode) =>
      runCancellable("diff", () => `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before ${path}\n+after ${path} (${mode})\n`),
    branches: () => runCancellable("branches", () => ({ branches, error: null })),
    worktrees: () => runCancellable("worktrees", () => ({ worktrees, error: null })),
    log: (_repoRoot, _scope, _limit, _skip, filter) =>
      runCancellable("log", () => {
        const path = filter?.path?.trim();
        const list = path
          ? commits.filter((c) => makeDetail(c.oid).files.some((f) => f.path === path || f.path.startsWith(`${path}/`)))
          : commits;
        return { commits: list, hasMore: false, truncated: false, error: null };
      }),
    commit: (_repoRoot, oid) => runCancellable("commit", () => makeDetail(oid)),
    compareRevisions: (_repoRoot, baseRef, headRef) =>
      runCancellable("compare-revisions", () => ({
        baseOid: baseRef,
        headOid: headRef,
        files: [
          { path: "README.md", status: "M", additions: 2, deletions: 1 },
          { path: "src/util.ts", status: "M", additions: 1, deletions: 0 },
        ],
        additions: 3,
        deletions: 1,
        truncated: false,
        error: null,
      })),
    compareFileContent: (_repoRoot, baseRef, headRef, path) =>
      runCancellable("compare-diff", () => ({
        patch: `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-from ${baseRef.slice(0, 7)}\n+to ${(headRef || "working").slice(0, 7)}\n`,
        oldText: `from ${baseRef}\n`,
        newText: `to ${headRef || "working"}\n`,
      })),
    fetch: async () => "Fetched",
    pull: async () => "Pulled",
    push: async () => "Pushed",
    checkout: async () => "Checked out",
    createBranch: async () => "Created",
    deleteBranch: async () => "Deleted",
    addWorktree: async () => "Added",
    removeWorktree: async () => "Removed",
    lockWorktree: async () => "Locked",
    unlockWorktree: async () => "Unlocked",
    pruneWorktrees: async () => "Pruned",
  };
}

const git: GitTransport = createLeaseGit();

const toFileText = (text: string): FileText => ({
  text,
  binary: false,
  truncated: false,
  lossy: false,
  bytes: text.length,
  modifiedMs: 1_700_000_000_000,
});

const listings: Record<string, DirectoryListing> = {
  "": {
    entries: [
      { name: "src", kind: "directory", hidden: false },
      { name: ".env", kind: "file", hidden: true },
      { name: "README.md", kind: "file", hidden: false },
    ],
    truncated: false,
  },
  src: {
    entries: [
      { name: "app.ts", kind: "file", hidden: false },
      { name: "util.ts", kind: "file", hidden: false },
    ],
    truncated: false,
  },
};

const files: FilesTransport = {
  list: async (_root, directory) => listings[directory] ?? { entries: [], truncated: false },
  read: async (_root, path) => toFileText(textFiles.get(path) ?? ""),
  save: async (_root, path, text) => {
    textFiles.set(path, text);
    return toFileText(text);
  },
  absolute: async (_root, path) => (path ? `${root}/${path}` : root),
  terminalDirectory: async (_root, path) => (path.includes("/") ? `${root}/${path.slice(0, path.lastIndexOf("/"))}` : root),
  reveal: async () => {},
  openWithDefaultApp: async () => {},
  trash: async () => {},
};

mount(() => {
  const workspace = createWorkspace(undefined, {
    snapshot: {
      version: 1,
      groups: [{ id: "termlevel", title: "Termlevel", cwd: root, color: "purple", collapsed: false }],
      tabs: [],
      layouts: {},
      activeTabId: null,
      workspaceKey: "termlevel",
      dashboards: [],
      files: {
        termlevel: {
          open: false,
          showing: false,
          treeOpen: true,
          panelMode: "files",
          expanded: [],
          // Stale directory path from a legacy snapshot must auto-close once listings arrive.
          openTabs: ["src"],
          selected: "src",
        },
      },
      expanded: true,
      sidebarWidth: null,
      fontSize: null,
      scrollback: null,
      terminalIdentity: "termlevel",
      appearance: "dark",
      interfaceFont: null,
      monoFont: null,
      workingIndicator: "bars",
      tabDropAction: "group",
      systemNotifications: false,
    },
  });
  return <WorkspaceApp workspace={workspace} files={files} git={git} previewSurface={PreviewTerminal} />;
});
