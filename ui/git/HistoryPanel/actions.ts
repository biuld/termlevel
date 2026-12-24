import { batch, Clipboard, type Modifiers } from "nsh";

import { pathBasename } from "../../shared/format";
import type { GitCommit } from "../git-types";
import { openRepoFileInFiles } from "../open-in-files";
import { errorMessage, suggestedPatchFileName } from "./common";
import { createHistoryPowerActions } from "./power-actions";
import type { HistoryState } from "./state";
import type { HistoryData } from "./data";

export function createHistoryActions(state: HistoryState, data: HistoryData) {
  const {
    props, store, groupId, cwd, status, branches, worktrees, commits, commitsByOid, visibleGraph,
    selectedOid, selectedOids, selectionAnchor, selectedOidsOrdered, exporting, detail, mergeParentIndex, detailLoading,
    scope, query, debouncedServerQuery, pickaxeMode, pathFilter, lineRangeFilter,
    authorFilter, dateFilter, noMerges, pendingRevealOid, searchOpen, loading, selectedBranch,
    opError, networkAction, busy, branchDialog, deleteDialog, deleteForce, smartCheckoutTarget, worktreeDialog,
    newBranchName, newBranchCheckout, branchStart, newWorktreePath,
    newWorktreeBranch, deleteTarget, repo, selectedBranchInfo, canCheckout,
    canDeleteBranch,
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
        props.onMutated?.();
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

  /** Clears all active History tab filters (branch scope, path/selection, author, date, no-merges, and search text). */
  function clearHistoryFilters() {
    const scopeChanged = scope() !== "";
    batch(() => {
      authorFilter.set("");
      dateFilter.set("all");
      noMerges.set(false);
      pickaxeMode.set(false);
      pathFilter.set("");
      lineRangeFilter.set(null);
      query.set("");
      debouncedServerQuery.set("");
      if (scopeChanged) scope.set("");
    });
    if (scopeChanged) void reloadLog("");
  }

  /** Filters History to one repository-relative file or folder, optionally scoped to 1-based lines (`git log -L`). */
  function filterByPath(gitPath: string, lineStart?: number, lineEnd?: number) {
    const clean = gitPath.trim().replace(/^\/+/, "");
    const range = clean && lineStart && lineStart > 0
      ? { start: Math.max(1, Math.floor(lineStart)), end: Math.max(Math.floor(lineStart), Math.floor(lineEnd ?? lineStart)) }
      : null;
    batch(() => {
      if (range) pickaxeMode.set(false);
      pathFilter.set(clean);
      lineRangeFilter.set(range);
    });
  }

  function clearPathFilter() {
    batch(() => {
      pathFilter.set("");
      lineRangeFilter.set(null);
    });
  }

  /** Focuses and loads `oid` inside the History graph + Commit Detail inspector (resolving deep SHAs via server search when needed). */
  function revealCommit(oid: string) {
    const target = oid.trim();
    if (!target) return;
    const hit = commits().find((c) => c.oid === target || c.oid.startsWith(target));
    if (hit) {
      batch(() => {
        pendingRevealOid.set(null);
        mergeParentIndex.set(0);
        selectedOid.set(hit.oid);
        selectedOids.set([hit.oid]);
        selectionAnchor.set(hit.oid);
      });
      props.onCommitChosen?.(hit.oid);
      return;
    }
    batch(() => {
      pendingRevealOid.set(target);
      pathFilter.set("");
      lineRangeFilter.set(null);
      authorFilter.set("");
      dateFilter.set("all");
      noMerges.set(false);
      pickaxeMode.set(false);
      if (props.git.supportsLogFilter && !loading()) {
        const shaNeedle = target.slice(0, 12);
        searchOpen.set(true);
        query.set(shaNeedle);
        debouncedServerQuery.set(shaNeedle);
      }
    });
  }

  function checkoutBranch(fullName: string) {
    const branch = branches().find((item) => item.fullName === fullName);
    if (!branch || branch.current || branch.kind === "tag" || props.preview || busy()) return;
    const holder = branch.kind === "local"
      ? worktrees().find((worktree) => worktree.branch === branch.name)
      : undefined;
    if (holder && !holder.current) return;
    busy.set(true);
    opError.set("");
    void props.git.checkout(cwd(), branch.name).then(async () => {
      await load();
      props.onMutated?.();
    }).catch((next) => {
      const msg = errorMessage(next);
      const lower = msg.toLowerCase();
      if (
        props.git.smartCheckout
        && (lower.includes("overwritten by checkout") || lower.includes("commit your changes or stash"))
      ) {
        smartCheckoutTarget.set(branch.name);
        return;
      }
      opError.set(msg);
    }).finally(() => {
      busy.set(false);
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
    deleteForce.set(false);
    opError.set("");
    deleteDialog.set(true);
  }

  function deleteBranch() {
    const branch = branches().find((item) => item.kind === "local" && item.name === deleteTarget());
    if (!branch) return;
    void runOp(async () => {
      await props.git.deleteBranch(cwd(), branch.name, deleteForce());
      deleteDialog.set(false);
      deleteForce.set(false);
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

  async function runOp(action: () => Promise<void>) {
    if (busy()) return;
    busy.set(true);
    opError.set("");
    try {
      await action();
      props.onMutated?.();
    } catch (next) {
      opError.set(errorMessage(next));
      await load();
      props.onMutated?.();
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
      await props.git.addWorktree(cwd(), path, newWorktreeBranch());
      worktreeDialog.set(false);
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
          if (selectedOid() !== oid) mergeParentIndex.set(0);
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
      if (!same) mergeParentIndex.set(0);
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
        if (selectedOid() === oid) {
          mergeParentIndex.set(0);
          selectedOid.set(next[next.length - 1] ?? null);
        }
      });
      return;
    }
    batch(() => {
      if (selectedOid() !== oid) mergeParentIndex.set(0);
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
    openRepoFileInFiles(store, path, status()?.root ?? cwd(), undefined, groupId());
  }

  const power = createHistoryPowerActions(state, data, runOp);

  return {
    updateRemote, selectBranchItem, setHistoryScope, clearHistoryFilters, filterByPath, clearPathFilter, revealCommit,
    checkoutBranch, checkoutSelected, openBranchDialog,
    openDeleteDialog, deleteBranch, openWorktreeDialog,
    runOp, createBranch, createWorktree,
    selectCommit, toggleCommitSelection, clearMultiSelection,
    exportSelectedPatch, copySelectedPatch, openHistoryFile,
    ...power,
  };
}

export type HistoryActions = ReturnType<typeof createHistoryActions>;
