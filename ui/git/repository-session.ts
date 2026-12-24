import type { Workspace } from "../workspace/state";
import type { GraphRow } from "./commit-graph";
import type { GitBranch, GitCommit, GitCommitDetail, GitDiffMode, GitRepoStatus, GitRepository, GitTransport, GitWorktree } from "./git-types";
import { gitOperation } from "./operation-gate";

export interface HistoryPreferences {
  scope: string; query: string; searchOpen: boolean; selectedOid: string | null; selectedFile: string | null;
  selectedBranch: string | null; expanded: string[]; scrollOffset: number;
}
export interface HistoryCache extends HistoryPreferences {
  version: number; status: GitRepoStatus | null; branches: GitBranch[]; worktrees: GitWorktree[];
  commits: GitCommit[]; graphRows: GraphRow[] | null; graphMaxLanes: number; graphClipped: boolean;
  hasMore: boolean; logTruncated: boolean; detail: GitCommitDetail | null;
  refsKey: string; branchVersion: string; treeVersion: string;
}
export interface ChangesPreferences {
  selected: string | null; expanded: string[]; folders: string[]; scope: GitDiffMode; layout: "unified" | "split";
}
export interface RepositorySession {
  root: string; group: string; resourceKey: string; version: number;
  git: GitTransport; history?: HistoryCache; historyPreferences?: HistoryPreferences; changesPreferences?: ChangesPreferences;
  saveHistory(value: HistoryCache): void;
}
interface Entry extends RepositorySession {
  source: GitTransport;
  base: GitTransport | null;
  used: number;
  mounts: number;
  destroyed: boolean;
}
const stores = new WeakMap<Workspace, ReturnType<typeof createStore>>();

function createStore(workspace: Workspace) {
  const entries = new Map<string, Entry>();
  let clock = 0;
  function releaseBase(entry: Entry) {
    entry.base?.dispose?.(); entry.base = null; entry.history = undefined; entry.version++;
  }
  function destroyEntry(entry: Entry) {
    entry.destroyed = true; releaseBase(entry);
  }
  function ensureBase(entry: Entry): GitTransport {
    if (entry.destroyed) throw new Error("Git view closed.");
    if (!entry.base) {
      entry.version++;
      entry.base = entry.source.fork?.() ?? entry.source;
    }
    entry.used = ++clock;
    return entry.base;
  }
  function buildSessionGit(entry: Entry): GitTransport {
    const source = entry.source;
    const mutate = <T>(run: () => Promise<T>) => gitOperation(entry.resourceKey, run);
    const ops = () => entry.base ?? entry.source;
    const git: GitTransport = {
      hostId: source.hostId,
      supportsLogFilter: source.supportsLogFilter,
      cancel: (channel) => entry.base?.cancel?.(channel),
      ...(source.startDiscovery ? { startDiscovery: (root, contexts) => entry.source.startDiscovery!(root, contexts) } : {}),
      ...(source.pollDiscovery ? { pollDiscovery: (id, revision, offset) => entry.source.pollDiscovery!(id, revision, offset) } : {}),
      ...(source.watchDiscovery ? { watchDiscovery: (id) => entry.source.watchDiscovery!(id) } : {}),
      ...(source.updateDiscovery ? { updateDiscovery: (id, contexts) => entry.source.updateDiscovery!(id, contexts) } : {}),
      ...(source.refreshDiscovery ? { refreshDiscovery: (id) => entry.source.refreshDiscovery!(id) } : {}),
      ...(source.cancelDiscovery ? { cancelDiscovery: (id) => entry.source.cancelDiscovery!(id) } : {}),
      ...(source.discover ? { discover: (root) => entry.source.discover!(root) } : {}),
      status: async root => {
        const status = await ensureBase(entry).status(root);
        if (status.repo && !status.error) workspace.updateRepositorySummary(root, {
          branch: status.branch ?? "detached", changes: status.changes.length,
          conflicts: status.changes.filter(change => change.conflicted).length,
        });
        return status;
      },
      ...(source.ignored ? { ignored: (root, paths) => ensureBase(entry).ignored!(root, paths) } : {}),
      diff: (root, path, mode) => ensureBase(entry).diff(root, path, mode),
      ...(source.diffContent ? { diffContent: (root, path, mode) => ensureBase(entry).diffContent!(root, path, mode) } : {}),
      branches: (root) => ensureBase(entry).branches(root),
      worktrees: (root) => ensureBase(entry).worktrees(root),
      log: (root, scope, limit, skip, filter) => ensureBase(entry).log(root, scope, limit, skip, filter),
      ...(source.resumeHistory ? { resumeHistory: (root, scope, count, filter) => ensureBase(entry).resumeHistory!(root, scope, count, filter) } : {}),
      ...(source.matchRefs ? { matchRefs: (query) => ensureBase(entry).matchRefs!(query) } : {}),
      commit: (root, oid, parentIndex) => ensureBase(entry).commit(root, oid, parentIndex),
      ...(source.commitFileDiff ? { commitFileDiff: (root, oid, path, parentIndex) => ensureBase(entry).commitFileDiff!(root, oid, path, parentIndex) } : {}),
      ...(source.commitFileContent ? { commitFileContent: (root, oid, path, parentIndex) => ensureBase(entry).commitFileContent!(root, oid, path, parentIndex) } : {}),
      ...(source.blame ? { blame: (root, path, ignoreWhitespace, revision) => ensureBase(entry).blame!(root, path, ignoreWhitespace, revision) } : {}),
      ...(source.compareRevisions ? { compareRevisions: (root, baseRef, headRef) => ensureBase(entry).compareRevisions!(root, baseRef, headRef) } : {}),
      ...(source.compareFileContent ? { compareFileContent: (root, baseRef, headRef, path) => ensureBase(entry).compareFileContent!(root, baseRef, headRef, path) } : {}),
      ...(source.readRevisionText ? { readRevisionText: (root, revision, path) => ensureBase(entry).readRevisionText!(root, revision, path) } : {}),
      ...(source.stashes ? { stashes: (root) => ensureBase(entry).stashes!(root) } : {}),
      ...(source.formatPatch ? { formatPatch: (root, oids) => ensureBase(entry).formatPatch!(root, oids) } : {}),
      ...(source.exportPatch ? { exportPatch: (root, oids, suggestedName) => ensureBase(entry).exportPatch!(root, oids, suggestedName) } : {}),
      fetch: root => mutate(() => ops().fetch(root)),
      pull: root => mutate(() => ops().pull(root)),
      push: root => mutate(() => ops().push(root)),
      checkout: (root, branch) => mutate(() => ops().checkout(root, branch)),
      ...(source.smartCheckout ? { smartCheckout: (root, branch) => mutate(() => ops().smartCheckout!(root, branch)) } : {}),
      createBranch: (root, name, start, checkout) => mutate(() => ops().createBranch(root, name, start, checkout)),
      ...(source.renameBranch ? { renameBranch: (root, oldName, newName) => mutate(() => ops().renameBranch!(root, oldName, newName)) } : {}),
      deleteBranch: (root, name, force) => mutate(() => ops().deleteBranch(root, name, force)),
      addWorktree: (root, path, branch) => mutate(() => ops().addWorktree(root, path, branch)),
      removeWorktree: (root, path) => mutate(() => ops().removeWorktree(root, path)),
      lockWorktree: (root, path) => mutate(() => ops().lockWorktree(root, path)),
      unlockWorktree: (root, path) => mutate(() => ops().unlockWorktree(root, path)),
      pruneWorktrees: root => mutate(() => ops().pruneWorktrees(root)),
      ...(source.stagePaths ? { stagePaths: (root, paths) => mutate(() => ops().stagePaths!(root, paths)) } : {}),
      ...(source.unstagePaths ? { unstagePaths: (root, paths) => mutate(() => ops().unstagePaths!(root, paths)) } : {}),
      ...(source.discardPaths ? { discardPaths: (root, paths, includeUntracked) => mutate(() => ops().discardPaths!(root, paths, includeUntracked)) } : {}),
      ...(source.applyPatch ? { applyPatch: (root, patch, cached, reverse) => mutate(() => ops().applyPatch!(root, patch, cached, reverse)) } : {}),
      ...(source.commitChanges ? { commitChanges: (root, message, amend) => mutate(() => ops().commitChanges!(root, message, amend)) } : {}),
      ...(source.stashPush ? { stashPush: (root, message, includeUntracked) => mutate(() => ops().stashPush!(root, message, includeUntracked)) } : {}),
      ...(source.stashApply ? { stashApply: (root, index) => mutate(() => ops().stashApply!(root, index)) } : {}),
      ...(source.stashPop ? { stashPop: (root, index) => mutate(() => ops().stashPop!(root, index)) } : {}),
      ...(source.stashDrop ? { stashDrop: (root, index) => mutate(() => ops().stashDrop!(root, index)) } : {}),
      ...(source.createTag ? { createTag: (root, name, target, message) => mutate(() => ops().createTag!(root, name, target, message)) } : {}),
      ...(source.deleteTag ? { deleteTag: (root, name) => mutate(() => ops().deleteTag!(root, name)) } : {}),
      ...(source.pushTag ? { pushTag: (root, name) => mutate(() => ops().pushTag!(root, name)) } : {}),
      ...(source.cherryPick ? { cherryPick: (root, oid) => mutate(() => ops().cherryPick!(root, oid)) } : {}),
      ...(source.revertCommit ? { revertCommit: (root, oid) => mutate(() => ops().revertCommit!(root, oid)) } : {}),
      ...(source.abortOperation ? { abortOperation: (root) => mutate(() => ops().abortOperation!(root)) } : {}),
    };
    // A view's disposal cancels reads; the group cache retains the Rust traversal lease.
    git.fork = () => {
      ensureBase(entry);
      entry.mounts++;
      let released = false;
      return {
        ...git,
        fork: undefined,
        dispose: () => {
          if (released) return;
          released = true;
          entry.mounts = Math.max(0, entry.mounts - 1);
          entry.base?.cancel?.();
        },
      };
    };
    return git;
  }
  workspace.registerRepositoryResources(() => {
    for (const entry of entries.values()) destroyEntry(entry);
    entries.clear();
  }, groups => {
    for (const [key, entry] of entries) if (!groups.has(entry.group)) { destroyEntry(entry); entries.delete(key); }
  });
  return (group: string, repository: GitRepository, source: GitTransport): RepositorySession => {
    const key = `${group}\0${repository.root}`;
    let entry = entries.get(key);
    if (!entry) {
      entry = {
        root: repository.root, group, resourceKey: repository.commonDir || repository.root, version: 0,
        source, git: source, base: null, used: 0, mounts: 0, destroyed: false,
        saveHistory(value) {
          const { scope, query, searchOpen, selectedOid, selectedFile, selectedBranch, expanded, scrollOffset } = value;
          this.historyPreferences = { scope, query, searchOpen, selectedOid, selectedFile, selectedBranch, expanded, scrollOffset };
          if (value.version === this.version && this.base && value.commits.length <= 5000 && value.branches.length <= 32000) this.history = value;
          else {
            this.history = undefined;
            if (value.version === this.version && this.base && this.mounts <= 1) releaseBase(this);
          }
        },
      };
      entry.git = buildSessionGit(entry);
      entries.set(key, entry);
    }
    entry.resourceKey = repository.commonDir || repository.root;
    if (entry.source !== source) {
      releaseBase(entry);
      entry.source = source;
      entry.git = buildSessionGit(entry);
    }
    ensureBase(entry);
    const retained = [...entries.values()]
      .filter(item => item.base && item !== entry && item.mounts === 0)
      .sort((a, b) => b.used - a.used);
    for (const older of retained.slice(2)) releaseBase(older);
    // Keep a bounded number of lightweight preferences as well.
    if (entries.size > 128) {
      for (const [oldKey, old] of entries) if (!old.base && old.mounts === 0 && entries.size > 128) entries.delete(oldKey);
    }
    return entry;
  };
}
export function repositorySession(workspace: Workspace, group: string, repository: GitRepository, source: GitTransport) {
  let store = stores.get(workspace);
  if (!store) { store = createStore(workspace); stores.set(workspace, store); }
  return store(group, repository, source);
}
