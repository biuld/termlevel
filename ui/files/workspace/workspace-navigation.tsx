import { effect, signal, untracked } from "nsh";
import type { GitTransport } from "../../git/git-types";
import {
  commitTabId,
  compareTabId,
  diffTabId,
  HISTORY_TAB,
  parseWorktreeFileTab,
  type CompareTabTarget,
} from "../editor";
import { repoPath } from "../git";
import { BranchCompareDialog } from "./BranchCompareDialog";
import type { ChangesState } from "./ChangesSidebar";
import type { GroupGitContext } from "./git-context";
import type { HistoryController } from "./history";

export interface DiffRevealRequest {
  /** 0-based line on the working-tree (`new`) side. */
  line: number;
  nonce: number;
}

/**
 * Coordinates virtual-tab jumps (`History` path/selection/commit reveals,
 * `Diff`, `Commit`, `Compare`, and `Compare with Branch or Tag…` dialog)
 * for `createWorkspaceGitBridge`.
 */
export function createWorkspaceGitNavigation(input: {
  git?: GitTransport;
  gitCtx: () => GroupGitContext | null;
  changesState: () => ChangesState | null;
  historyCtrl: () => HistoryController | null;
  activeWorktreeRoot?: () => string | null;
  gitRepoRoot: () => string | null;
  gitRepoPrefix: () => string | null;
  openVirtualTab: (id: string) => void;
  setInspectorOpen: (open: boolean) => void;
}) {
  const pendingHistoryJump = signal<
    | { kind: "path"; path: string; lineStart?: number; lineEnd?: number }
    | { kind: "commit"; oid: string }
    | null
  >(null);
  const branchCompareTarget = signal<{ repoRoot: string; gitPath: string } | null>(null);
  const pendingDiffReveal = signal<{ tabId: string; line: number; nonce: number } | null>(null);
  let diffRevealNonce = 0;

  const openHistoryTab = () => input.openVirtualTab(HISTORY_TAB);

  effect(() => {
    const h = input.historyCtrl();
    const jump = pendingHistoryJump();
    if (!h || !jump) return;
    untracked(() => {
      pendingHistoryJump.set(null);
      if (jump.kind === "path") {
        h.actions.filterByPath(jump.path, jump.lineStart, jump.lineEnd);
      } else {
        input.setInspectorOpen(true);
        h.actions.revealCommit(jump.oid);
      }
    });
  });

  function currentRepoRoot(): string | null {
    return input.changesState()?.status()?.root
      ?? input.historyCtrl()?.state.status()?.root
      ?? input.activeWorktreeRoot?.()
      ?? input.gitCtx()?.selected()
      ?? input.gitRepoRoot();
  }

  function openHistoryForPath(gitPath: string, lineStart?: number, lineEnd?: number) {
    const clean = gitPath.trim().replace(/^\/+/, "");
    if (!clean || !input.git) return;
    pendingHistoryJump.set({ kind: "path", path: clean, lineStart, lineEnd });
    openHistoryTab();
  }

  function openHistoryForRelativePath(relativePath: string, lineStart?: number, lineEnd?: number) {
    if (!input.git) return;
    const wt = parseWorktreeFileTab(relativePath);
    if (wt) {
      openHistoryForPath(wt.path, lineStart, lineEnd);
      return;
    }
    const resolved = repoPath(input.gitRepoPrefix(), relativePath);
    if (resolved) openHistoryForPath(resolved, lineStart, lineEnd);
  }

  function revealCommitInHistory(oid: string) {
    const clean = oid.trim();
    if (!clean || !input.git) return;
    pendingHistoryJump.set({ kind: "commit", oid: clean });
    openHistoryTab();
  }

  function openDiffTab(path: string, explicitRoot?: string | null, line?: number) {
    const root = explicitRoot ?? currentRepoRoot();
    if (!root) return;
    const tabId = diffTabId(root, path);
    if (typeof line === "number" && Number.isInteger(line) && line >= 0) {
      pendingDiffReveal.set({ tabId, line, nonce: ++diffRevealNonce });
    }
    input.openVirtualTab(tabId);
  }

  function diffRevealFor(tabId: string): DiffRevealRequest | null {
    const current = pendingDiffReveal();
    return current && current.tabId === tabId ? { line: current.line, nonce: current.nonce } : null;
  }

  function consumeDiffReveal(tabId: string, nonce: number) {
    const current = untracked(pendingDiffReveal);
    if (current && current.tabId === tabId && current.nonce === nonce) {
      pendingDiffReveal.set(null);
    }
  }

  function openCommitDiffTab(path?: string, parentIndex?: number) {
    const h = input.historyCtrl();
    const root = h?.state.status()?.root ?? input.activeWorktreeRoot?.() ?? input.gitCtx()?.selected();
    const oid = h?.state.selectedOid();
    const targetPath = path ?? h?.state.selectedFile() ?? undefined;
    const parent = parentIndex ?? h?.state.mergeParentIndex() ?? 0;
    if (root && oid) input.openVirtualTab(commitTabId(root, oid, targetPath, parent));
  }

  function openCompareTab(target: CompareTabTarget) {
    input.openVirtualTab(compareTabId(target));
  }

  function openBranchCompareDialog(repoRoot: string, gitPath: string) {
    const cleanPath = gitPath.trim().replace(/^\/+/, "");
    if (!repoRoot || !cleanPath || !input.git?.compareFileContent) return;
    branchCompareTarget.set({ repoRoot, gitPath: cleanPath });
  }

  function openBranchCompareForRelativePath(relativePath: string) {
    if (!input.git?.compareFileContent) return;
    const wt = parseWorktreeFileTab(relativePath);
    if (wt) {
      openBranchCompareDialog(wt.wtRoot, wt.path);
      return;
    }
    const root = currentRepoRoot();
    const resolved = repoPath(input.gitRepoPrefix(), relativePath);
    if (root && resolved) openBranchCompareDialog(root, resolved);
  }

  function openDiffForRelativeFile(relativePath: string, line?: number) {
    const wtFile = parseWorktreeFileTab(relativePath);
    if (wtFile) {
      openDiffTab(wtFile.path, wtFile.wtRoot, line);
      return;
    }
    const s = input.changesState();
    const prefix = input.gitRepoPrefix();
    const gitPath = prefix ? `${prefix}/${relativePath}` : relativePath;
    const entryKey = `file:${gitPath}`;
    if (s && s.tree().changes.has(entryKey)) s.select(entryKey);
    openDiffTab(gitPath, undefined, line);
  }

  function renderDialogs() {
    return <BranchCompareDialog
      open={() => branchCompareTarget() !== null}
      git={input.git}
      repoRoot={() => branchCompareTarget()?.repoRoot ?? ""}
      gitPath={() => branchCompareTarget()?.gitPath ?? ""}
      onChoose={(branch) => {
        const target = branchCompareTarget();
        branchCompareTarget.set(null);
        if (!target) return;
        openCompareTab({
          repoRoot: target.repoRoot,
          baseRef: branch.fullName,
          headRef: "",
          baseLabel: branch.name,
          headLabel: "Working Tree",
          path: target.gitPath,
        });
      }}
      onClose={() => branchCompareTarget.set(null)} />;
  }

  return {
    openHistoryTab,
    openHistoryForPath,
    openHistoryForRelativePath,
    revealCommitInHistory,
    openDiffTab,
    diffRevealFor,
    consumeDiffReveal,
    openCommitDiffTab,
    openCompareTab,
    openBranchCompareDialog,
    openBranchCompareForRelativePath,
    openDiffForRelativeFile,
    renderDialogs,
  };
}
