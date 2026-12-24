import { mount, View } from "nsh";
import { WorkspaceApp } from "../../../ui/app/WorkspaceApp";
import { buildUnifiedDiff } from "../../../ui/files/editor";
import type { DirectoryListing, FilesTransport, FileText } from "../../../ui/files/types";
import type {
  GitBranch,
  GitChange,
  GitCommit,
  GitCommitDetail,
  GitDiffContent,
  GitRepoStatus,
  GitTransport,
  GitWorktree,
} from "../../../ui/git/git-types";
import { createWorkspace } from "../../../ui/workspace/state";

const root = "/Users/demo/Projects/workflow";

const headFiles = new Map<string, string>([
  ["README.md", "# Workflow\n\nStable intro.\n"],
  ["src/app.ts", "export const version = 1;\nexport const flag = false;\n"],
]);

const indexFiles = new Map<string, string>([
  ["README.md", "# Workflow\n\nStable intro.\n"],
  ["src/app.ts", "export const version = 2;\nexport const flag = false;\n"],
]);

const worktreeFiles = new Map<string, string>([
  ["README.md", "# Workflow\n\nUpdated intro.\n"],
  ["src/app.ts", "export const version = 2;\nexport const flag = false;\n"],
  ["notes.txt", "scratch note\n"],
]);

const appliedPatches: Array<{ patch: string; cached: boolean; reverse: boolean }> = [];

const commits: GitCommit[] = [
  {
    oid: "1111111111111111111111111111111111111111",
    short: "1111111",
    parents: [],
    author: "Avery",
    email: "avery@example.com",
    timestamp: 1_763_600_000,
    refs: ["HEAD -> main"],
    subject: "Initial workflow commit",
  },
];

const commitBodies = new Map<string, string>([
  [commits[0]!.oid, "Detailed body line."],
]);

function computeChanges(): GitChange[] {
  const paths = new Set<string>([
    ...headFiles.keys(),
    ...indexFiles.keys(),
    ...worktreeFiles.keys(),
  ]);
  const out: GitChange[] = [];
  for (const path of [...paths].sort()) {
    const h = headFiles.get(path);
    const idx = indexFiles.get(path);
    const wt = worktreeFiles.get(path);
    if (h === undefined && idx === undefined && wt !== undefined) {
      out.push({
        path,
        status: "?",
        staged: false,
        unstaged: false,
        untracked: true,
        conflicted: false,
        kind: "untracked",
      });
      continue;
    }
    const staged = h !== idx;
    const unstaged = idx !== wt;
    if (!staged && !unstaged) continue;
    const status = h === undefined ? "A" : wt === undefined ? "D" : "M";
    out.push({
      path,
      status,
      staged,
      unstaged,
      untracked: false,
      conflicted: false,
      kind: "ordinary",
    });
  }
  return out;
}

function diffContentFor(path: string, mode: string): GitDiffContent {
  let oldText = "";
  let newText = "";
  if (mode === "staged") {
    oldText = headFiles.get(path) ?? "";
    newText = indexFiles.get(path) ?? "";
  } else if (mode === "unstaged") {
    oldText = indexFiles.get(path) ?? "";
    newText = worktreeFiles.get(path) ?? "";
  } else if (mode === "untracked") {
    oldText = "";
    newText = worktreeFiles.get(path) ?? "";
  } else {
    oldText = headFiles.get(path) ?? "";
    newText = worktreeFiles.get(path) ?? "";
  }
  const patch = buildUnifiedDiff(path, oldText, newText, 3);
  return { patch, oldText, newText };
}

const branches: GitBranch[] = [
  { name: "main", fullName: "refs/heads/main", kind: "local", current: true, upstream: "origin/main", target: commits[0]!.oid },
];

const worktrees: GitWorktree[] = [
  { path: root, branch: "main", head: commits[0]!.oid, bare: false, detached: false, main: true, current: true },
];

function createMockGit(): GitTransport {
  return {
    fork: createMockGit,
    status: async (): Promise<GitRepoStatus> => ({
      repo: true,
      root,
      branch: "main",
      detached: false,
      upstream: "origin/main",
      ahead: 0,
      behind: 0,
      operation: null,
      changes: computeChanges(),
      truncated: false,
      error: null,
    }),
    diff: async (_r, path, mode) => diffContentFor(path, mode).patch,
    diffContent: async (_r, path, mode) => diffContentFor(path, mode),
    branches: async () => ({ branches, error: null }),
    worktrees: async () => ({ worktrees, error: null }),
    log: async () => ({ commits: [...commits], hasMore: false, truncated: false, error: null }),
    commit: async (_r, oid): Promise<GitCommitDetail> => {
      const found = commits.find((c) => c.oid === oid) ?? commits[0]!;
      return {
        commit: found,
        body: commitBodies.get(found.oid) ?? "",
        files: [{ path: "README.md", status: "M" }],
        patch: "",
        truncated: false,
        error: null,
      };
    },
    fetch: async () => "Fetch complete.",
    pull: async () => "Pull complete.",
    push: async () => "Push complete.",
    checkout: async () => "Checked out.",
    createBranch: async () => "Created branch.",
    deleteBranch: async () => "Deleted branch.",
    addWorktree: async () => "Added worktree.",
    removeWorktree: async () => "Removed worktree.",
    lockWorktree: async () => "Locked worktree.",
    unlockWorktree: async () => "Unlocked worktree.",
    pruneWorktrees: async () => "Pruned worktrees.",
    stagePaths: async (_r, paths) => {
      const targets = paths.length > 0 ? paths : [...new Set([...headFiles.keys(), ...worktreeFiles.keys()])];
      for (const p of targets) {
        const wt = worktreeFiles.get(p);
        if (wt === undefined) indexFiles.delete(p);
        else indexFiles.set(p, wt);
      }
      return paths.length === 1 ? `Staged ${paths[0]}.` : "Staged all changes.";
    },
    unstagePaths: async (_r, paths) => {
      const targets = paths.length > 0 ? paths : [...new Set([...headFiles.keys(), ...indexFiles.keys()])];
      for (const p of targets) {
        const h = headFiles.get(p);
        if (h === undefined) indexFiles.delete(p);
        else indexFiles.set(p, h);
      }
      return paths.length === 1 ? `Unstaged ${paths[0]}.` : "Unstaged all changes.";
    },
    discardPaths: async (_r, paths, includeUntracked) => {
      for (const p of paths) {
        const h = headFiles.get(p);
        if (h === undefined) {
          indexFiles.delete(p);
          if (includeUntracked) worktreeFiles.delete(p);
        } else {
          indexFiles.set(p, h);
          worktreeFiles.set(p, h);
        }
      }
      return `Rolled back ${paths.length} path(s).`;
    },
    applyPatch: async (_r, patch, cached, reverse) => {
      appliedPatches.push({ patch, cached, reverse });
      if (cached && !reverse && patch.includes("README.md")) {
        indexFiles.set("README.md", worktreeFiles.get("README.md")!);
      } else if (!cached && reverse && patch.includes("README.md")) {
        worktreeFiles.set("README.md", headFiles.get("README.md")!);
      }
      return cached ? (reverse ? "Unstaged hunk." : "Staged hunk.") : "Rolled back hunk.";
    },
    commitChanges: async (_r, message, amend) => {
      const [subjectLine = "", ...rest] = message.trim().split("\n");
      const body = rest.join("\n").trim();
      for (const p of new Set([...headFiles.keys(), ...indexFiles.keys()])) {
        const idx = indexFiles.get(p);
        if (idx === undefined) headFiles.delete(p);
        else headFiles.set(p, idx);
      }
      if (amend && commits[0]) {
        commits[0] = { ...commits[0], subject: subjectLine };
        commitBodies.set(commits[0].oid, body);
        return `Amended ${commits[0].short} ${subjectLine}`;
      }
      const oid = `${commits.length + 1}`.repeat(40);
      const short = oid.slice(0, 7);
      const next: GitCommit = {
        oid,
        short,
        parents: commits[0] ? [commits[0].oid] : [],
        author: "Avery",
        email: "avery@example.com",
        timestamp: 1_763_601_000,
        refs: ["HEAD -> main"],
        subject: subjectLine,
      };
      if (commits[0]) commits[0] = { ...commits[0], refs: [] };
      commits.unshift(next);
      commitBodies.set(oid, body);
      branches[0] = { ...branches[0]!, target: oid };
      return `Committed ${short} ${subjectLine}`;
    },
  };
}

const toFileText = (text: string): FileText => ({
  text,
  binary: false,
  truncated: false,
  lossy: false,
  bytes: text.length,
  modifiedMs: Date.now(),
});

const files: FilesTransport = {
  list: async (_r, directory): Promise<DirectoryListing> => {
    if (directory === "src") {
      return { entries: [{ name: "app.ts", kind: "file", hidden: false }], truncated: false };
    }
    const rootEntries: DirectoryListing["entries"] = [
      { name: "src", kind: "directory", hidden: false },
      { name: "README.md", kind: "file", hidden: false },
    ];
    if (worktreeFiles.has("notes.txt")) {
      rootEntries.push({ name: "notes.txt", kind: "file", hidden: false });
    }
    return { entries: rootEntries, truncated: false };
  },
  read: async (_r, path) => toFileText(worktreeFiles.get(path) ?? ""),
  save: async (_r, path, text) => {
    worktreeFiles.set(path, text);
    return toFileText(text);
  },
  absolute: async (_r, path) => (path ? `${root}/${path}` : root),
  terminalDirectory: async () => root,
  reveal: async () => {},
  openWithDefaultApp: async () => {},
  trash: async () => {},
};

mount(() => {
  const workspace = createWorkspace(undefined, {
    snapshot: {
      version: 1,
      groups: [{ id: "workflow", title: "Workflow", cwd: root, color: "purple", collapsed: false }],
      tabs: [],
      layouts: {},
      activeTabId: null,
      workspaceKey: "workflow",
      dashboards: [],
      files: {
        workflow: {
          open: true,
          showing: true,
          treeOpen: true,
          panelMode: "changes",
          expanded: [],
          openTabs: ["README.md"],
          selected: "README.md",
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
  return <View class="flex-1"><WorkspaceApp workspace={workspace} files={files} git={createMockGit()} /></View>;
});
