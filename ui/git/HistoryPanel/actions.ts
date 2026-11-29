import { batch, Clipboard, type Modifiers } from "nsh";

import { pathBasename } from "../../shared/format";
import type { GitCommit } from "../git-types";
import { openRepoFileInFiles } from "../open-in-files";
import { errorMessage, suggestedPatchFileName } from "./common";
import type { HistoryState } from "./state";
import type { HistoryData } from "./data";

export function createHistoryActions(state: HistoryState, data: HistoryData) {
  const {
    props, store, groupId, cwd, status, branches, worktrees, commits, commitsByOid, visibleGraph,
    selectedOid, selectedOids, selectionAnchor, selectedOidsOrdered, exporting, detail, detailLoading,
    scope, query, authorFilter, dateFilter, noMerges, railTab, selectedBranch,
    selectedWorktree, opError, networkAction, busy, branchDialog, deleteDialog, worktreeDialog,
    removeDialog, newBranchName, newBranchCheckout, branchStart, newWorktreePath,
    newWorktreeBranch, removeTarget, deleteTarget, repo, selectedBranchInfo, canCheckout,
    canDeleteBranch, selectedWorktreeInfo,
  } = state;
  const { reloadLog, load, loadDetail } = data;
  async function updateRemote(action: "fetch" | "pull" | "push") {
    if (busy() || props.preview || !repo()) return;
    const path = cwd();
    const owner = groupId();
    const ownerTitle = store.groupTitle(owner);
    const repoLabel = pathBasename(status()?.root || path) || ownerTitle;
    const branch = status()?.branch || undefined;
    busy.set(true);
    networkAction.set(action);
    opError.set("");
    let failure = "";
    try {
      await props.git[action](path);
    } catch (next) {
      failure = errorMessage(next);
    } finally {
      const verb = action === "fetch" ? "Fetch" : action === "pull" ? "Pull" : "Push";
      props.notify(
        failure ? "error" : "success",
        `${verb} ${failure ? "failed" : "complete"}`,
        failure,
        { git: { action, groupId: owner, repo: repoLabel, branch } },
      );
      // Refresh status after remote operations, including failures.
      if (groupId() === owner && cwd() === path) {
        await load();
      }
      networkAction.set(null);
      busy.set(false);
    }
  }

  /** Selects a branch/tag row in the left sidebar for branch operations without altering History filters. */
  function selectBranchItem(id: string) {
    if (!id.startsWith("branch:")) return;
    selectedBranch.set(id.slice("branch:".length));
  }

  /** Sets the History tab's branch/ref filter scope (`""` = all branches) and reloads the commit log. */
  function setHistoryScope(nextScope: string) {
    if (scope() === nextScope) return;
    scope.set(nextScope);
    void reloadLog(nextScope);
  }

  /** Clears all active History tab filters (branch scope, author, date, no-merges, and search text). */
  function clearHistoryFilters() {
    const scopeChanged = scope() !== "";
    batch(() => {
      authorFilter.set("");
      dateFilter.set("all");
      noMerges.set(false);
      query.set("");
      if (scopeChanged) scope.set("");
    });
    if (scopeChanged) void reloadLog("");
  }

  function checkoutBranch(fullName: string) {
    const branch = branches().find((item) => item.fullName === fullName);
    if (!branch || branch.current || branch.kind === "tag" || props.preview) return;
    const holder = worktrees().find((worktree) => worktree.branch === branch.name);
    if (holder && !holder.current) return;
    void runOp(async () => {
      await props.git.checkout(cwd(), branch.name);
      await load();
    });
  }

  function checkoutSelected() {
    const branch = selectedBranchInfo();
    if (branch && canCheckout()) checkoutBranch(branch.fullName);
  }

  function openBranchDialog(start = "") {
    if (props.preview) return;
    branchStart.set(start);
    newBranchName.set("");
    newBranchCheckout.set(true);
    opError.set("");
    branchDialog.set(true);
  }

  function openDeleteDialog() {
    const branch = selectedBranchInfo();
    if (!branch || !canDeleteBranch() || props.preview) return;
    deleteTarget.set(branch.name);
    opError.set("");
    deleteDialog.set(true);
  }

  function deleteBranch() {
    const branch = branches().find((item) => item.kind === "local" && item.name === deleteTarget());
    if (!branch) return;
    void runOp(async () => {
      await props.git.deleteBranch(cwd(), branch.name);
      deleteDialog.set(false);
      if (scope() === branch.fullName) {
        batch(() => {
          scope.set("");
          selectedBranch.set(null);
        });
      }
      await load();
    });
  }

  function openWorktreeDialog() {
    if (props.preview) return;
    const selected = selectedBranchInfo();
    const checkedOut = (name: string) => worktrees().some((worktree) => worktree.branch === name);
    let branch = selected?.kind === "local" && !checkedOut(selected.name) ? selected : undefined;
    if (!branch) {
      branch = branches().find((item) => item.kind === "local" && !checkedOut(item.name));
    }
    if (!branch) {
      opError.set(selected?.kind === "local" && checkedOut(selected.name)
        ? `${selected.name} is already checked out in a worktree.`
        : "Every local branch is checked out. Create a branch without checkout first.");
      return;
    }
    const root = status()?.root ?? cwd();
    newWorktreeBranch.set(branch.name);
    newWorktreePath.set(`${root.replace(/[\\/]+$/, "")}-wt/${branch.name.replace(/[\\/]+/g, "-")}`);
    opError.set("");
    worktreeDialog.set(true);
  }

  function openRemoveDialog() {
    const worktree = selectedWorktreeInfo();
    if (!worktree || props.preview) return;
    removeTarget.set(worktree.path);
    opError.set("");
    removeDialog.set(true);
  }

  function openWorktree(path: string) {
    if (props.preview) return;
    store.addGroup(path, store.group(groupId())?.hostId);
  }

  function toggleWorktreeLock() {
    const worktree = selectedWorktreeInfo();
    if (!worktree || worktree.main || props.preview) return;
    void runOp(async () => {
      if (worktree.locked) await props.git.unlockWorktree(cwd(), worktree.path);
      else await props.git.lockWorktree(cwd(), worktree.path);
      await load();
    });
  }

  async function runOp(action: () => Promise<void>) {
    if (busy()) return;
    busy.set(true);
    opError.set("");
    try {
      await action();
    } catch (next) {
      opError.set(errorMessage(next));
    } finally {
      busy.set(false);
    }
  }

  function createBranch() {
    const name = newBranchName().trim();
    if (!name) {
      opError.set("Enter a branch name.");
      return;
    }
    void runOp(async () => {
      await props.git.createBranch(cwd(), name, branchStart() || scope() || "HEAD", newBranchCheckout());
      branchDialog.set(false);
      batch(() => {
        scope.set(`refs/heads/${name}`);
        selectedBranch.set(`refs/heads/${name}`);
      });
      await load();
    });
  }

  function createWorktree() {
    const path = newWorktreePath().trim();
    if (!path) {
      opError.set("Enter a folder for the worktree.");
      return;
    }
    void runOp(async () => {
      const created = await props.git.addWorktree(cwd(), path, newWorktreeBranch());
      worktreeDialog.set(false);
      batch(() => {
        railTab.set("worktrees");
        selectedWorktree.set(created);
      });
      await load();
      selectedWorktree.set(created);
    });
  }

  function removeWorktree() {
    void runOp(async () => {
      await props.git.removeWorktree(cwd(), removeTarget());
      removeDialog.set(false);
      selectedWorktree.set(null);
      await load();
    });
  }

  function selectCommit(oid: string, modifiers?: Partial<Modifiers>) {
    const toggle = !!(modifiers?.platform || modifiers?.control);
    if (modifiers?.shift) {
      const rows = visibleGraph().rows;
      const anchor = selectionAnchor() ?? selectedOid() ?? oid;
      const from = rows.findIndex((row) => row.commit.oid === anchor);
      const to = rows.findIndex((row) => row.commit.oid === oid);
      if (from >= 0 && to >= 0) {
        const start = Math.min(from, to);
        const end = Math.max(from, to);
        const range = rows.slice(start, end + 1).map((row) => row.commit.oid);
        batch(() => {
          selectedOids.set(range);
          selectedOid.set(oid);
        });
        return;
      }
    }
    if (toggle) {
      toggleCommitSelection(oid);
      return;
    }
    const same = selectedOid() === oid;
    batch(() => {
      selectedOid.set(oid);
      selectedOids.set([oid]);
      selectionAnchor.set(oid);
    });
    if (same && !detailLoading() && (!detail() || detail()?.commit.oid !== oid || !!detail()?.error)) {
      void loadDetail();
    }
    props.onCommitChosen?.(oid);
  }

  function toggleCommitSelection(oid: string) {
    const current = selectedOids();
    if (current.includes(oid)) {
      if (current.length <= 1) return;
      const next = current.filter((item) => item !== oid);
      batch(() => {
        selectedOids.set(next);
        if (selectedOid() === oid) selectedOid.set(next[next.length - 1] ?? null);
      });
      return;
    }
    batch(() => {
      selectedOids.set([...current, oid]);
      selectedOid.set(oid);
      selectionAnchor.set(oid);
    });
  }

  function clearMultiSelection() {
    const current = selectedOid();
    selectedOids.set(current ? [current] : []);
    selectionAnchor.set(current);
  }

  function orderedOidsFor(explicit?: string[]): string[] {
    if (!explicit) return selectedOidsOrdered();
    const picked = new Set(explicit);
    const inLog = commits().filter((commit) => picked.has(commit.oid)).map((commit) => commit.oid);
    return inLog.length ? inLog.reverse() : explicit;
  }

  function suggestedNameFor(oids: string[]): string {
    const map = commitsByOid();
    const list = oids.map((oid) => map.get(oid)).filter((commit): commit is GitCommit => !!commit);
    return suggestedPatchFileName(list);
  }

  async function exportSelectedPatch(explicit?: string[]) {
    const oids = orderedOidsFor(explicit);
    if (!oids.length || props.preview || exporting() || !props.git.exportPatch) return;
    exporting.set(true);
    opError.set("");
    try {
      const saved = await props.git.exportPatch(cwd(), oids, suggestedNameFor(oids));
      if (saved) {
        props.notify(
          "success",
          oids.length === 1 ? "Patch exported" : `Exported ${oids.length} commits`,
          saved,
        );
      }
    } catch (next) {
      const message = errorMessage(next);
      opError.set(message);
      props.notify("error", "Export patch failed", message);
    } finally {
      exporting.set(false);
    }
  }

  async function copySelectedPatch(explicit?: string[]) {
    const oids = orderedOidsFor(explicit);
    if (!oids.length || props.preview || exporting() || !props.git.formatPatch) return;
    exporting.set(true);
    opError.set("");
    try {
      const patch = await props.git.formatPatch(cwd(), oids);
      await Clipboard.writeText(patch);
      props.notify(
        "success",
        "Patch copied",
        oids.length === 1 ? "1 commit patch copied to clipboard." : `${oids.length} commit patches copied to clipboard.`,
      );
    } catch (next) {
      const message = errorMessage(next);
      opError.set(message);
      props.notify("error", "Copy patch failed", message);
    } finally {
      exporting.set(false);
    }
  }

  function openHistoryFile(path: string) {
    if (!path) return;
    openRepoFileInFiles(store, path, status()?.root ?? cwd());
  }

  return {
    updateRemote, selectBranchItem, setHistoryScope, clearHistoryFilters, checkoutBranch, checkoutSelected, openBranchDialog,
    openDeleteDialog, deleteBranch, openWorktreeDialog, openRemoveDialog, openWorktree,
    toggleWorktreeLock, runOp, createBranch, createWorktree, removeWorktree,
    selectCommit, toggleCommitSelection, clearMultiSelection,
    exportSelectedPatch, copySelectedPatch, openHistoryFile,
  };
}

export type HistoryActions = ReturnType<typeof createHistoryActions>;
