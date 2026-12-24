import { mount } from "nsh";
import { WorkspaceApp } from "../../../ui/app/WorkspaceApp";
import { createWorkspace } from "../../../ui/workspace/state";
import type { DirectoryListing, FilesTransport, FileText } from "../../../ui/files/types";
import type {
  GitBranch,
  GitCommit,
  GitCommitDetail,
  GitRepoStatus,
  GitTransport,
  GitWorktreeOverview,
  GitWorktreeSummary,
} from "../../../ui/git/git-types";
import { PreviewTerminal } from "../../workspace/fixtures/preview/Terminal";

const mainRoot = "/Users/demo/Projects/termlevel";
const wtAuthRoot = "/Users/demo/Projects/termlevel/.claude/worktrees/wt-auth";
const wtUiRoot = "/Users/demo/Projects/termlevel/.claude/worktrees/wt-ui";
const singleRoot = "/Users/demo/Projects/single-repo";

const filesByRoot = new Map<string, Map<string, string>>([
  [mainRoot, new Map([
    ["README.md", "# Termlevel\nMain branch.\n"],
    ["src/auth.ts", "export const auth = 'main';\n"],
  ])],
  [wtAuthRoot, new Map([
    ["README.md", "# Termlevel\nAuth worktree.\n"],
    ["src/auth.ts", "export const auth = 'agent-oauth';\n"],
    ["notes.md", "Subagent implementation notes.\n"],
  ])],
  [wtUiRoot, new Map([
    ["README.md", "# Termlevel\nUI worktree.\n"],
  ])],
  [singleRoot, new Map([
    ["README.md", "# Single Repo\nUpdated line.\n"],
  ])],
]);

const commits: GitCommit[] = [
  {
    oid: "aaaaaaa111111111111111111111111111111111",
    short: "aaaaaaa",
    parents: [],
    author: "Avery",
    email: "avery@example.com",
    timestamp: 1_763_500_800,
    refs: ["HEAD -> main"],
    subject: "Initial commit",
  },
];

const branches: GitBranch[] = [
  { name: "main", fullName: "refs/heads/main", kind: "local", current: true, upstream: null, target: commits[0].oid },
  { name: "agent/auth", fullName: "refs/heads/agent/auth", kind: "local", current: false, upstream: null, target: "ccccccc333333333333333333333333333333333" },
];

const summaries: GitWorktreeSummary[] = [
  {
    path: mainRoot,
    branch: "main",
    head: commits[0].oid,
    bare: false,
    detached: false,
    main: true,
    current: true,
    staged: 0,
    unstaged: 0,
    untracked: 0,
    conflicted: 0,
    operation: null,
    aheadMain: 0,
    behindMain: 0,
    headSubject: "Initial commit",
    headTimestamp: 1_763_500_800,
    summaryOmitted: false,
    summaryError: null,
  },
  {
    path: wtAuthRoot,
    branch: "agent/auth",
    head: "ccccccc333333333333333333333333333333333",
    bare: false,
    detached: false,
    main: false,
    current: false,
    staged: 0,
    unstaged: 1,
    untracked: 1,
    conflicted: 0,
    operation: null,
    aheadMain: 2,
    behindMain: 0,
    headSubject: "Implement OAuth token refresh",
    headTimestamp: 1_763_501_200,
    summaryOmitted: false,
    summaryError: null,
  },
  {
    path: wtUiRoot,
    branch: "agent/ui",
    head: "ddddddd444444444444444444444444444444444",
    bare: false,
    detached: false,
    main: false,
    current: false,
    staged: 0,
    unstaged: 0,
    untracked: 0,
    conflicted: 0,
    operation: null,
    aheadMain: 1,
    behindMain: 0,
    headSubject: "Refine worktree sidebar spacing",
    headTimestamp: 1_763_501_100,
    summaryOmitted: false,
    summaryError: null,
  },
];

function resolveFixtureRoot(raw: string): string {
  return raw.startsWith("~/") ? `/Users/demo/${raw.slice(2)}` : raw;
}

function statusFor(rawRoot: string): GitRepoStatus {
  const repoRoot = resolveFixtureRoot(rawRoot);
  if (repoRoot === singleRoot) {
    return {
      repo: true,
      root: singleRoot,
      branch: "master",
      detached: false,
      upstream: null,
      ahead: 0,
      behind: 0,
      operation: null,
      changes: [
        { path: "README.md", status: "M", staged: false, unstaged: true, untracked: false, conflicted: false, kind: "ordinary" },
      ],
      truncated: false,
      error: null,
    };
  }
  if (repoRoot === wtAuthRoot) {
    return {
      repo: true,
      root: wtAuthRoot,
      branch: "agent/auth",
      detached: false,
      upstream: null,
      ahead: 0,
      behind: 0,
      operation: null,
      changes: [
        { path: "src/auth.ts", status: "M", staged: false, unstaged: true, untracked: false, conflicted: false, kind: "ordinary" },
        { path: "notes.md", status: "?", staged: false, unstaged: false, untracked: true, conflicted: false, kind: "untracked" },
      ],
      truncated: false,
      error: null,
    };
  }
  return {
    repo: true,
    root: repoRoot,
    branch: repoRoot === wtUiRoot ? "agent/ui" : "main",
    detached: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    operation: null,
    changes: [],
    truncated: false,
    error: null,
  };
}

function makeDetail(oid: string): GitCommitDetail {
  return {
    commit: commits[0],
    body: `Commit ${oid}`,
    files: [{ path: "README.md", status: "M" }],
    patch: "--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-a\n+b\n",
    truncated: false,
    error: null,
  };
}

function createGit(): GitTransport {
  const overview: GitWorktreeOverview = {
    repoRoot: mainRoot,
    commonDir: `${mainRoot}/.git`,
    worktrees: summaries,
    error: null,
  };
  const singleOverview: GitWorktreeOverview = {
    repoRoot: singleRoot,
    commonDir: `${singleRoot}/.git`,
    worktrees: [{
      path: singleRoot,
      branch: "master",
      head: commits[0].oid,
      bare: false,
      detached: false,
      main: true,
      current: true,
      staged: 0,
      unstaged: 1,
      untracked: 0,
      conflicted: 0,
      operation: null,
      aheadMain: 0,
      behindMain: 0,
      headSubject: "Initial commit",
      headTimestamp: 1_763_500_800,
      summaryOmitted: false,
      summaryError: null,
    }],
    error: null,
  };
  return {
    fork: createGit,
    discover: async (rawRoot) => ({ paths: [resolveFixtureRoot(rawRoot)] }),
    status: async (repoRoot) => statusFor(repoRoot),
    diff: async (repoRoot, path, mode) =>
      `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new in ${resolveFixtureRoot(repoRoot).split("/").pop()} (${mode})\n`,
    branches: async () => ({ branches, error: null }),
    worktrees: async (rawRoot) => ({
      worktrees: resolveFixtureRoot(rawRoot) === singleRoot ? singleOverview.worktrees : summaries,
      error: null,
    }),
    worktreeOverview: async (rawRoot) =>
      resolveFixtureRoot(rawRoot) === singleRoot ? singleOverview : overview,
    worktreeCompare: async (repoRoot, baseRef) => ({
      baseOid: baseRef,
      commits: repoRoot === wtAuthRoot ? [{
        oid: "ccccccc333333333333333333333333333333333",
        short: "ccccccc",
        parents: [commits[0].oid],
        author: "Agent",
        email: "agent@example.com",
        timestamp: 1_763_501_200,
        refs: [],
        subject: "Implement OAuth token refresh",
      }] : [],
      files: repoRoot === wtAuthRoot ? [
        { path: "src/auth.ts", status: "M", additions: 12, deletions: 2, binary: false },
        { path: "notes.md", status: "?", binary: false },
      ] : [],
      additions: repoRoot === wtAuthRoot ? 12 : 0,
      deletions: repoRoot === wtAuthRoot ? 2 : 0,
      truncated: false,
      error: null,
    }),
    log: async () => ({ commits, hasMore: false, truncated: false, error: null }),
    commit: async (_r, oid) => makeDetail(oid),
    fetch: async () => "Fetched",
    pull: async () => "Pulled",
    push: async () => "Pushed",
    checkout: async () => "Checked out",
    createBranch: async () => "Created",
    deleteBranch: async () => "Deleted",
    addWorktree: async (_r, path) => path,
    removeWorktree: async (_r, path) => path,
    lockWorktree: async (_r, path) => path,
    unlockWorktree: async (_r, path) => path,
    pruneWorktrees: async () => "Pruned",
  };
}

const files: FilesTransport = {
  async list(rootPath: string, directory: string): Promise<DirectoryListing> {
    const map = filesByRoot.get(resolveFixtureRoot(rootPath)) ?? filesByRoot.get(mainRoot)!;
    if (!directory) {
      const top = new Set<string>();
      const dirs = new Set<string>();
      for (const key of map.keys()) {
        const slash = key.indexOf("/");
        if (slash > 0) dirs.add(key.slice(0, slash));
        else top.add(key);
      }
      return {
        entries: [
          ...[...dirs].sort().map((name) => ({ name, kind: "directory" as const, hidden: false })),
          ...[...top].sort().map((name) => ({ name, kind: "file" as const, hidden: false })),
        ],
        truncated: false,
        unreadable: null,
      };
    }
    const prefix = `${directory}/`;
    const entries = [...map.keys()]
      .filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"))
      .sort()
      .map((k) => ({ name: k.slice(prefix.length), kind: "file" as const, hidden: false }));
    return { entries, truncated: false, unreadable: null };
  },
  async read(rootPath: string, path: string): Promise<FileText> {
    const text = filesByRoot.get(resolveFixtureRoot(rootPath))?.get(path);
    if (text === undefined) throw new Error("Missing file");
    return { text, binary: false, truncated: false, lossy: false, bytes: text.length, modifiedMs: 100 };
  },
  async save(rootPath: string, path: string, text: string): Promise<FileText> {
    filesByRoot.get(resolveFixtureRoot(rootPath))?.set(path, text);
    return { text, binary: false, truncated: false, lossy: false, bytes: text.length, modifiedMs: 200 };
  },
  async reveal() {},
  async openWithDefaultApp() {},
  async trash() {},
  async absolute(rootPath: string, path: string) {
    const resolved = resolveFixtureRoot(rootPath);
    return path ? `${resolved}/${path}` : resolved;
  },
  async terminalDirectory(rootPath: string) { return resolveFixtureRoot(rootPath); },
};

mount(() => {
  const workspace = createWorkspace(undefined, {
    snapshot: {
      version: 1,
      groups: [
        { id: "group-1", title: "termlevel", cwd: mainRoot, color: "blue", collapsed: false },
        { id: "group-2", title: "single-repo", cwd: "~/Projects/single-repo", color: "purple", collapsed: false },
      ],
      tabs: [],
      layouts: {},
      activeTabId: null,
      workspaceKey: "group-1",
      dashboards: [],
      files: {},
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
  return (
    <WorkspaceApp
      workspace={workspace}
      files={files}
      git={createGit()}
      previewSurface={PreviewTerminal}
    />
  );
});
