import type { GraphGeometry } from "./commit-graph";

/** One changed path from Git, independent of whether it came from the CLI or the demo. */
export interface GitChange {
  path: string;
  oldPath?: string | null;
  /** One status letter: M, A, D, R, C, T, U or ?. */
  status: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
  kind: string;
}

export interface GitRepoStatus {
  repo: boolean;
  root?: string | null;
  branch?: string | null;
  detached: boolean;
  upstream?: string | null;
  ahead: number;
  behind: number;
  operation?: string | null;
  changes: GitChange[];
  truncated: boolean;
  error?: string | null;
}

export type GitDiffMode = "staged" | "unstaged" | "head" | "untracked" | `base:${string}`;

/** Unified patch plus optional bounded full before/after file texts for syntax-accurate diff rendering. */
export interface GitDiffContent {
  patch: string;
  oldText?: string | null;
  newText?: string | null;
}

/** One local branch, remote-tracking branch or tag. */
export interface GitBranch {
  /** The short name: `main`, `origin/main` or a tag name. */
  name: string;
  /** The full ref, and the history scope the log accepts. */
  fullName: string;
  kind: "local" | "remote" | "tag";
  current: boolean;
  upstream?: string | null;
  target: string;
}

export interface GitBranches {
  revision?: string;
  unchanged?: boolean;
  branches: GitBranch[];
  error?: string | null;
}

/** One worktree of the repository. */
export interface GitWorktree {
  path: string;
  branch?: string | null;
  head?: string | null;
  bare: boolean;
  detached: boolean;
  locked?: string | null;
  prunable?: string | null;
  /** The repository's first worktree. */
  main: boolean;
  /** The worktree that holds the group folder. */
  current: boolean;
}

export interface GitWorktrees {
  worktrees: GitWorktree[];
  error?: string | null;
}

/** One worktree enriched with lightweight working-tree counts and main-branch delta. */
export interface GitWorktreeSummary extends GitWorktree {
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
  operation?: string | null;
  aheadMain: number;
  behindMain: number;
  headSubject?: string | null;
  headTimestamp: number;
  summaryOmitted: boolean;
  summaryError?: string | null;
}

export interface GitWorktreeOverview {
  repoRoot?: string | null;
  commonDir?: string | null;
  worktrees: GitWorktreeSummary[];
  error?: string | null;
}

export interface GitWorktreeCompare {
  baseOid: string;
  commits: GitCommit[];
  files: GitCommitFile[];
  additions: number;
  deletions: number;
  truncated: boolean;
  error?: string | null;
}

export interface GitRevisionCompare {
  baseOid: string;
  headOid: string;
  files: GitCommitFile[];
  additions: number;
  deletions: number;
  truncated: boolean;
  error?: string | null;
}

/** One commit in the history list. */
export interface GitCommit {
  oid: string;
  short: string;
  parents: string[];
  author: string;
  email: string;
  /** Author time, seconds since the Unix epoch. */
  timestamp: number;
  /** Decorations such as `HEAD -> main`, `origin/main` or `tag: v1`. */
  refs: string[];
  /** Total decorations when the native query returns a bounded preview. */
  refCount?: number;
  subject: string;
}

export interface GitLogFilter {
  path?: string | null;
  lineStart?: number | null;
  lineEnd?: number | null;
  grep?: string | null;
  pickaxe?: string | null;
  author?: string | null;
  since?: number | null;
  noMerges?: boolean | null;
}

export interface GitLog {
  graph?: GraphGeometry[];
  graphMaxLanes?: number;
  graphClipped?: boolean;
  commits: GitCommit[];
  hasMore: boolean;
  truncated: boolean;
  error?: string | null;
}

export interface GitCommitFile {
  path: string;
  oldPath?: string | null;
  status: string;
  additions?: number | null;
  deletions?: number | null;
  binary?: boolean;
}

export interface GitCommitDetail {
  commit: GitCommit;
  body: string;
  files: GitCommitFile[];
  additions?: number;
  deletions?: number;
  /** A unified patch against the first parent. */
  patch: string;
  truncated: boolean;
  error?: string | null;
}

export interface GitBlameCommit {
  oid: string;
  short: string;
  author: string;
  email: string;
  /** Author time, seconds since the Unix epoch. */
  authorTime: number;
  summary: string;
  uncommitted: boolean;
  previousOid?: string | null;
  previousPath?: string | null;
}

export interface GitBlameSpan {
  /** 1-based inclusive starting line in the current file. */
  startLine: number;
  lineCount: number;
  /** Index into `GitBlame.commits`. */
  commitIndex: number;
  origLine: number;
}

export interface GitBlame {
  commits: GitBlameCommit[];
  spans: GitBlameSpan[];
  oldestTime: number;
  newestTime: number;
  truncated: boolean;
  error?: string | null;
}

export interface GitStash {
  index: number;
  reference: string;
  message: string;
  timestamp: number;
}

export interface GitStashes {
  stashes: GitStash[];
  error?: string | null;
}

export interface GitRepository {
  id: number; root: string; gitDir: string; commonDir: string; label: string;
  kind: string;
}
export interface GitDiscoveryPage {
  paths: string[]; repositories?: GitRepository[]; revision?: number; total?: number;
  contextRoots?: Array<{ path: string; root: string }>;
  reset?: boolean; scanning?: boolean; done: boolean; preferredRoot?: string | null; error?: string | null;
}

/** Git data for group views. The native transport runs the system CLI; the preview transport is deterministic. */
export interface GitTransport {
  /** Owning host ID ("local" or configured SSH host ID) for cross-host cache isolation. */
  hostId?: string;
  /** True when `log` executes `GitLogFilter` queries on the daemon rather than ignoring `filter`. */
  supportsLogFilter?: boolean;
  fork?(): GitTransport;
  cancel?(channel?: string): void;
  dispose?(): void;
  startDiscovery?(root: string, contexts?: string[]): number;
  pollDiscovery?(id: number, revision?: number, offset?: number): GitDiscoveryPage;
  watchDiscovery?(id: number): Promise<GitDiscoveryPage | null>;
  updateDiscovery?(id: number, contexts: string[]): void;
  refreshDiscovery?(id: number): void;
  cancelDiscovery?(id: number): void;
  discover?(root: string): Promise<{ paths: string[]; error?: string | null }>;
  status(root: string): Promise<GitRepoStatus>;
  /** Subset of group-relative paths ignored by Git rules. Directories may end with `/`. */
  ignored?(root: string, paths: string[]): Promise<string[]>;
  diff(root: string, path: string, mode: GitDiffMode): Promise<string>;
  diffContent?(root: string, path: string, mode: GitDiffMode): Promise<GitDiffContent>;
  branches(root: string): Promise<GitBranches>;
  worktrees(root: string): Promise<GitWorktrees>;
  worktreeOverview?(root: string): Promise<GitWorktreeOverview>;
  worktreeCompare?(root: string, baseRef: string): Promise<GitWorktreeCompare>;
  worktreeWatchOpen?(): number;
  worktreeWatchSet?(id: number, root: string): Promise<void>;
  worktreeWatchNext?(id: number): Promise<string[]>;
  worktreeWatchClose?(id: number): void;
  /** `scope` is a full ref, or empty for every ref. */
  log(root: string, scope: string, limit: number, skip: number, filter?: GitLogFilter): Promise<GitLog>;
  resumeHistory?(root: string, scope: string, count: number, filter?: GitLogFilter): Promise<boolean>;
  matchRefs?(query: string): Promise<string[]>;
  /** `parentIndex`: `0`/omitted = default (combined conflict-only for merge commits); `1..=N` = 1-based parent diff. */
  commit(root: string, oid: string, parentIndex?: number): Promise<GitCommitDetail>;
  commitFileDiff?(root: string, oid: string, path: string, parentIndex?: number): Promise<string>;
  commitFileContent?(root: string, oid: string, path: string, parentIndex?: number): Promise<GitDiffContent>;
  blame?(root: string, path: string, ignoreWhitespace?: boolean, revision?: string | null): Promise<GitBlame>;
  compareRevisions?(root: string, baseRef: string, headRef: string): Promise<GitRevisionCompare>;
  compareFileContent?(root: string, baseRef: string, headRef: string, path: string): Promise<GitDiffContent>;
  readRevisionText?(root: string, revision: string, path: string): Promise<string>;
  stashes?(root: string): Promise<GitStashes>;
  formatPatch?(root: string, oids: string[]): Promise<string>;
  exportPatch?(root: string, oids: string[], suggestedName: string): Promise<string | null>;
  fetch(root: string): Promise<string>;
  pull(root: string): Promise<string>;
  push(root: string): Promise<string>;
  checkout(root: string, branch: string): Promise<string>;
  smartCheckout?(root: string, branch: string): Promise<string>;
  createBranch(root: string, name: string, start: string, checkout: boolean): Promise<string>;
  renameBranch?(root: string, oldName: string, newName: string): Promise<string>;
  deleteBranch(root: string, name: string, force?: boolean): Promise<string>;
  addWorktree(root: string, path: string, branch: string): Promise<string>;
  removeWorktree(root: string, path: string): Promise<string>;
  lockWorktree(root: string, path: string): Promise<string>;
  unlockWorktree(root: string, path: string): Promise<string>;
  pruneWorktrees(root: string): Promise<string>;
  stagePaths?(root: string, paths: string[]): Promise<string>;
  unstagePaths?(root: string, paths: string[]): Promise<string>;
  discardPaths?(root: string, paths: string[], includeUntracked: boolean): Promise<string>;
  applyPatch?(root: string, patch: string, cached: boolean, reverse: boolean): Promise<string>;
  commitChanges?(root: string, message: string, amend: boolean): Promise<string>;
  stashPush?(root: string, message: string, includeUntracked: boolean): Promise<string>;
  stashApply?(root: string, index: number): Promise<string>;
  stashPop?(root: string, index: number): Promise<string>;
  stashDrop?(root: string, index: number): Promise<string>;
  createTag?(root: string, name: string, target: string, message: string): Promise<string>;
  deleteTag?(root: string, name: string): Promise<string>;
  pushTag?(root: string, name: string): Promise<string>;
  cherryPick?(root: string, oid: string): Promise<string>;
  revertCommit?(root: string, oid: string): Promise<string>;
  abortOperation?(root: string): Promise<string>;
}
