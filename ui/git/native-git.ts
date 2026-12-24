import { Git, GitOps, GitDiscovery, GitQueries } from "termlevel/native";
import type { GitBranch, GitTransport } from "./git-types";

const CLOSED_ERROR = "Git view closed.";

/** Each fork is a read lease scoped to `hostId`. Importing this module starts no work. */
export function createNativeGit(hostId?: string | null): GitTransport {
  const host = hostId && hostId !== "local" ? hostId : null;
  let owner: number | null = null;
  let disposed = false;
  let generation = 0;
  let repository = "";
  let revision = "";
  function selectRoot(root: string) {
    if (root !== repository) { repository = root; revision = ""; }
  }
  const lease = () => {
    if (disposed) throw new Error(CLOSED_ERROR);
    if (!owner) {
      const opened = GitQueries.open(host);
      if (!opened) {
        throw new Error(host ? "Remote host is disconnected." : "Git service is unavailable.");
      }
      owner = opened;
    }
    return owner;
  };
  function recoverStaleLease(id: number) {
    if (disposed) return false;
    if (owner === id) {
      GitQueries.close(id);
      owner = null;
      revision = "";
    }
    return true;
  }
  async function readResult<T extends { error?: string | null }>(run: (id: number) => Promise<T>): Promise<T> {
    const current = generation;
    const id = lease();
    const first = await run(id);
    if (first.error === CLOSED_ERROR && !disposed && current === generation && recoverStaleLease(id)) {
      return run(lease());
    }
    return first;
  }
  async function readValue<T>(run: (id: number) => Promise<T>): Promise<T> {
    const current = generation;
    const id = lease();
    try {
      return await run(id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === CLOSED_ERROR && !disposed && current === generation && recoverStaleLease(id)) {
        return run(lease());
      }
      throw error;
    }
  }
  async function loadBranches(root: string, allowRetry: boolean): Promise<{
    branches: GitBranch[]; revision: string; unchanged: boolean; error: null;
  }> {
    selectRoot(root);
    const current = generation;
    const id = lease();
    const result = await Git.branches(root, revision, id);
    if (allowRetry && result.error === CLOSED_ERROR && !disposed && current === generation && recoverStaleLease(id)) {
      return loadBranches(root, false);
    }
    const branches: GitBranch[] = [];
    let page = result;
    while (true) {
      if (disposed || current !== generation) throw new Error("Git query cancelled.");
      if (page.error) {
        if (allowRetry && page.error === CLOSED_ERROR && recoverStaleLease(id)) {
          return loadBranches(root, false);
        }
        throw new Error(page.error);
      }
      branches.push(...page.branches.map(branch => ({ ...branch, kind: branch.kind as GitBranch["kind"] })));
      if (result.unchanged || branches.length >= result.total) break;
      if (!page.branches.length) throw new Error("Branch snapshot incomplete. Refresh the branch list.");
      page = await Git.branchPage(result.revision, branches.length, id);
    }
    revision = result.revision;
    return { branches, revision: result.revision, unchanged: result.unchanged, error: null };
  }
  return {
    hostId: host ?? "local",
    supportsLogFilter: true,
    fork: () => createNativeGit(host),
    cancel: (channel) => {
      if (channel) { if (owner !== null) GitQueries.cancelRead(owner, channel); return; }
      generation++;
      if (owner !== null) GitQueries.cancel(owner);
    },
    dispose: () => {
      disposed = true;
      generation++;
      if (owner !== null) GitQueries.close(owner);
      owner = null;
      revision = "";
    },
    startDiscovery: (root, contexts = []) => GitDiscovery.start(root, contexts, host),
    pollDiscovery: (id, revision = 0, offset = 0) => GitDiscovery.poll(id, revision, offset),
    watchDiscovery: (id) => GitDiscovery.watchNext(id),
    updateDiscovery: (id, contexts) => GitDiscovery.update(id, contexts),
    refreshDiscovery: (id) => GitDiscovery.refresh(id),
    cancelDiscovery: (id) => GitDiscovery.cancel(id),
    status: (root) => { selectRoot(root); return readResult((id) => Git.status(root, id)); },
    ignored: (root, paths) => readValue((id) => Git.ignored(root, paths, id)),
    diff: (root, path, mode) => readValue((id) => Git.diff(root, path, mode, id)),
    diffContent: (root, path, mode) => readValue((id) => Git.diffContent(root, path, mode, id)),
    branches: (root) => loadBranches(root, true),
    worktrees: (root) => readResult((id) => Git.worktrees(root, id)),
    worktreeOverview: (root) => readResult((id) => Git.worktreeOverview(root, id)),
    worktreeCompare: (root, baseRef) => readResult((id) => Git.worktreeCompare(root, baseRef, id)),
    worktreeWatchOpen: () => Git.worktreeWatchOpen(host),
    worktreeWatchSet: (id, root) => Git.worktreeWatchSet(id, root),
    worktreeWatchNext: (id) => Git.worktreeWatchNext(id),
    worktreeWatchClose: (id) => Git.worktreeWatchClose(id),
    log: (root, scope, limit, skip, filter) => readResult((id) => Git.log(root, scope, limit, skip, filter ?? null, id)),
    resumeHistory: async (root, scope, count, filter) => Git.resumeHistory(root, scope, count, filter ?? null, lease()),
    matchRefs: (query) => readValue((id) => Git.matchRefs(query, id)),
    commit: (root, oid, parentIndex = 0) => readResult((id) => Git.commit(root, oid, parentIndex, id)),
    commitFileDiff: (root, oid, path, parentIndex = 0) => readValue((id) => Git.commitFileDiff(root, oid, path, parentIndex, id)),
    commitFileContent: (root, oid, path, parentIndex = 0) => readValue((id) => Git.commitFileContent(root, oid, path, parentIndex, id)),
    blame: (root, path, ignoreWhitespace = false, revision = null) =>
      readResult((id) => Git.blame(root, path, ignoreWhitespace, revision ?? null, id)),
    compareRevisions: (root, baseRef, headRef) =>
      readResult((id) => Git.compareRevisions(root, baseRef, headRef, id)),
    compareFileContent: (root, baseRef, headRef, path) =>
      readValue((id) => Git.compareFileContent(root, baseRef, headRef, path, id)),
    readRevisionText: (root, revision, path) =>
      readValue((id) => Git.readRevisionText(root, revision, path, id)),
    stashes: (root) => readResult((id) => Git.stashes(root, id)),
    formatPatch: (root, oids) => readValue((id) => Git.formatPatch(root, oids, id)),
    exportPatch: (root, oids, suggestedName) => readValue((id) => Git.exportPatch(root, oids, suggestedName, id)),
    fetch: (root) => GitOps.fetch(root, host),
    pull: (root) => GitOps.pull(root, host),
    push: (root) => GitOps.push(root, host),
    checkout: (root, branch) => GitOps.checkout(root, branch, host),
    smartCheckout: (root, branch) => GitOps.smartCheckout(root, branch, host),
    createBranch: (root, name, start, checkout) => GitOps.createBranch(root, name, start, checkout, host),
    renameBranch: (root, oldName, newName) => GitOps.renameBranch(root, oldName, newName, host),
    deleteBranch: (root, name, force = false) => GitOps.deleteBranch(root, name, force, host),
    addWorktree: (root, path, branch) => GitOps.addWorktree(root, path, branch, host),
    removeWorktree: (root, path) => GitOps.removeWorktree(root, path, host),
    lockWorktree: (root, path) => GitOps.lockWorktree(root, path, host),
    unlockWorktree: (root, path) => GitOps.unlockWorktree(root, path, host),
    pruneWorktrees: (root) => GitOps.pruneWorktrees(root, host),
    stagePaths: (root, paths) => GitOps.stagePaths(root, paths, host),
    unstagePaths: (root, paths) => GitOps.unstagePaths(root, paths, host),
    discardPaths: (root, paths, includeUntracked) => GitOps.discardPaths(root, paths, includeUntracked, host),
    applyPatch: (root, patch, cached, reverse) => GitOps.applyPatch(root, patch, cached, reverse, host),
    commitChanges: (root, message, amend) => GitOps.commitChanges(root, message, amend, host),
    stashPush: (root, message, includeUntracked) => GitOps.stashPush(root, message, includeUntracked, host),
    stashApply: (root, index) => GitOps.stashApply(root, index, host),
    stashPop: (root, index) => GitOps.stashPop(root, index, host),
    stashDrop: (root, index) => GitOps.stashDrop(root, index, host),
    createTag: (root, name, target, message) => GitOps.createTag(root, name, target, message, host),
    deleteTag: (root, name) => GitOps.deleteTag(root, name, host),
    pushTag: (root, name) => GitOps.pushTag(root, name, host),
    cherryPick: (root, oid) => GitOps.cherryPick(root, oid, host),
    revertCommit: (root, oid) => GitOps.revertCommit(root, oid, host),
    abortOperation: (root) => GitOps.abortOperation(root, host),
  };
}
export const nativeGit = createNativeGit();
