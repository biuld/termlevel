import { token } from "nsh";
import { IconButton } from "../../shared/controls";
import { pathBasename, slugifyId } from "../../shared/format";
import type { NotifyFn } from "../../shared/notify";
import type { GitTransport } from "../../git/git-types";
import { openRepoFileInFiles } from "../../git/open-in-files";
import { isGroupOwnWorktree, sameWorktreePath, type GroupWorktreeOverview } from "../../git/worktrees";
import type { SessionStore } from "../../state";
import type { Workspace } from "../../workspace/state";
import {
  commitTabId,
  diffTabId,
  HISTORY_TAB,
  isCommitTab,
  isCompareTab,
  isDiffTab,
  isHistoryTab,
  parseCommitTab,
  parseCompareTab,
  parseDiffTab,
  type CompareTabTarget,
  type CustomStatusInfo,
  type CustomTabAdapter,
} from "../editor";
import { ChangeDiffPane } from "./ChangeDiffPane";
import type { ChangesState } from "./ChangesSidebar";
import { CommitDetailPane } from "./CommitDetailPane";
import type { GroupGitContext } from "./git-context";
import { HistoryTabPane, type HistoryController } from "./history";
import { RevisionComparePane } from "./RevisionComparePane";
import type { DiffRevealRequest } from "./workspace-navigation";

/** Builds the `CustomTabAdapter` and `EditorStatusBar` info for Git virtual tabs. */
export function createGitDockAdapter(input: {
  workspace: Workspace;
  session: SessionStore;
  scope: () => string;
  git?: GitTransport;
  preview: boolean;
  notify?: NotifyFn;
  onGitMutated?: (repoRoot: string, paths?: readonly string[]) => void;
  homeDir: () => string;
  groupRoot?: () => string;
  worktreeOverview?: () => GroupWorktreeOverview;
  gitCtx: () => GroupGitContext | null;
  changesState: () => ChangesState | null;
  historyCtrl: () => HistoryController | null;
  activeTabId: () => string | null;
  fileHasGitChange: (relativePath: string) => boolean;
  openDiffForRelativeFile: (relativePath: string, line?: number) => void;
  diffRevealFor?: (tabId: string) => DiffRevealRequest | null;
  consumeDiffReveal?: (tabId: string, nonce: number) => void;
  openVirtualTab: (id: string) => void;
  openCommitDiffTab: (path?: string, parentIndex?: number) => void;
  openCompareTab: (target: CompareTabTarget) => void;
  openHistoryForPath?: (gitPath: string) => void;
  openWorktreeFile?: (wtRoot: string, path: string, line?: number) => void;
  compareBaseForRoot: (repoRoot: string | null | undefined) => { ref: string; label: string } | null;
  inspectorOpen: () => boolean;
  setInspectorOpen: (open: boolean) => void;
  inspectorWidth: () => number;
  setInspectorWidth: (width: number) => void;
}) {
  const diffLayout = () => input.workspace.settings.diffLayout();
  const diffIgnoreWhitespace = () => input.workspace.settings.diffIgnoreWhitespace();
  const toggleDiffIgnoreWhitespace = () => input.workspace.settings.diffIgnoreWhitespace.update((v) => !v);
  const isOwnWorktree = (repoRoot: string) =>
    isGroupOwnWorktree(repoRoot, input.groupRoot?.(), input.worktreeOverview?.(), input.homeDir());

  function worktreeBadgeFor(repoRoot: string): string | undefined {
    const overview = input.worktreeOverview?.();
    const list = overview?.worktrees ?? [];
    const matched = list.find((w) => sameWorktreePath(w.path, repoRoot, input.homeDir()));
    // Never tag the main / group's own worktree — only linked worktrees need a disambiguation badge.
    if (matched?.current || matched?.main || isOwnWorktree(repoRoot)) {
      return undefined;
    }
    return pathBasename(matched?.path ?? repoRoot, repoRoot);
  }

  function isWorktreeRemoved(repoRoot: string): boolean {
    const overview = input.worktreeOverview?.();
    const list = overview?.worktrees ?? [];
    if (list.length === 0 || isOwnWorktree(repoRoot)) return false;
    return !list.some((w) => sameWorktreePath(w.path, repoRoot, input.homeDir()));
  }

  const customTab: CustomTabAdapter = {
    describe(id) {
      if (id === HISTORY_TAB) {
        const h = input.historyCtrl();
        const root = h?.state.status()?.root ?? input.gitCtx()?.selected();
        const repoTitle = root ? pathBasename(root, "History") : "History";
        const scope = h?.state.scope() ? h.state.scopeLabel() : "History";
        return {
          title: repoTitle,
          detail: scope,
          tooltip: root ? `Git History · ${root}` : "Git History",
          icon: "gitBranch",
          testID: "editor-tab-history",
        };
      }
      const diff = parseDiffTab(id);
      if (diff) {
        const wtBadge = worktreeBadgeFor(diff.repoRoot);
        return {
          title: pathBasename(diff.path, diff.path),
          detail: wtBadge ? `${wtBadge} · Diff` : "Diff",
          tooltip: wtBadge ? `${wtBadge} · Diff · ${diff.path}` : `Diff · ${diff.path}`,
          icon: "diffUnified",
          filePath: diff.path,
          testID: `editor-tab-diff-${slugifyId(diff.path)}`,
        };
      }
      const commit = parseCommitTab(id);
      if (commit) {
        const short = commit.oid.slice(0, 7);
        const parentSuffix = commit.parentIndex ? ` · vs P${commit.parentIndex}` : "";
        return {
          title: commit.path ? pathBasename(commit.path, commit.path) : short,
          detail: `${short}${parentSuffix}`,
          tooltip: commit.path ? `${short}${parentSuffix} · ${commit.path}` : `Commit · ${commit.oid}${parentSuffix}`,
          icon: "gitCommit",
          filePath: commit.path,
          testID: `editor-tab-commit-${short}-${slugifyId(commit.path ?? "all")}`,
        };
      }
      const cmp = parseCompareTab(id);
      if (cmp) {
        return {
          title: pathBasename(cmp.path, cmp.path),
          detail: `${cmp.baseLabel} → ${cmp.headLabel}`,
          tooltip: `Compare ${cmp.baseLabel} → ${cmp.headLabel} · ${cmp.path}`,
          icon: "diffUnified",
          filePath: cmp.path,
          testID: `editor-tab-compare-${slugifyId(cmp.baseLabel)}-${slugifyId(cmp.path)}`,
        };
      }
      return null;
    },
    renderFileToolbarExtra(relativePath) {
      if (!input.git || !input.fileHasGitChange(relativePath)) return null;
      const isActive = () => input.activeTabId() === relativePath;
      return <IconButton compact icon="diffUnified" label="View Git diff"
        testID={isActive() ? "files-open-diff" : `files-open-diff-${slugifyId(relativePath)}`}
        tooltipPlacement="bottom"
        onPress={() => input.openDiffForRelativeFile(relativePath)} />;
    },
    renderPanel(id) {
      if (id === HISTORY_TAB) {
        return <HistoryTabPane
          history={input.historyCtrl}
          preview={input.preview}
          inspectorOpen={input.inspectorOpen}
          onToggleInspector={() => input.setInspectorOpen(!input.inspectorOpen())}
          inspectorWidth={input.inspectorWidth}
          onInspectorWidth={input.setInspectorWidth}
          onCloseInspector={() => input.setInspectorOpen(false)}
          onInspectFileDiff={(path, parentIndex) => input.openCommitDiffTab(path, parentIndex)}
          onInspectCompareDiff={(baseOid, headOid, path) => {
            const root = input.historyCtrl()?.state.status()?.root ?? input.gitCtx()?.selected();
            if (!root) return;
            input.openCompareTab({
              repoRoot: root,
              baseRef: baseOid,
              headRef: headOid,
              baseLabel: baseOid.slice(0, 7),
              headLabel: headOid.slice(0, 7),
              path,
            });
          }}
          onOpenSourceFile={(path) => {
            const root = input.historyCtrl()?.state.status()?.root ?? input.gitCtx()?.selected();
            if (!root) return;
            const groupRoot = input.groupRoot?.() ?? "";
            if (groupRoot && !isOwnWorktree(root) && input.openWorktreeFile) {
              input.openWorktreeFile(root, path);
            } else {
              openRepoFileInFiles(input.workspace, path, root, undefined, input.scope());
            }
          }}
          onShowFileHistory={input.openHistoryForPath ? (path) => input.openHistoryForPath!(path) : undefined} />;
      }
      const diff = parseDiffTab(id);
      if (diff) {
        const wtBadge = worktreeBadgeFor(diff.repoRoot);
        const groupRoot = input.groupRoot?.() ?? "";
        const isLinked = !!groupRoot && !isOwnWorktree(diff.repoRoot);
        const siblingFiles = () => input.changesState()?.changes().map((c) => c.path) ?? [];
        const fileIndex = () => siblingFiles().indexOf(diff.path);
        const stepDiffFile = (delta: -1 | 1) => {
          const list = siblingFiles();
          const idx = list.indexOf(diff.path);
          if (idx < 0 || list.length <= 1) return;
          const nextPath = list[(idx + delta + list.length) % list.length];
          if (nextPath) {
            input.changesState()?.select(`file:${nextPath}`);
            input.openVirtualTab(diffTabId(diff.repoRoot, nextPath));
          }
        };
        return <ChangeDiffPane git={input.git}
          repoRoot={diff.repoRoot} path={diff.path}
          worktreeLabel={wtBadge}
          baseOid={() => input.compareBaseForRoot(diff.repoRoot)?.ref ?? null}
          baseLabel={() => input.compareBaseForRoot(diff.repoRoot)?.label ?? "main"}
          removed={() => isWorktreeRemoved(diff.repoRoot)}
          layout={diffLayout}
          ignoreWhitespace={diffIgnoreWhitespace}
          onToggleIgnoreWhitespace={toggleDiffIgnoreWhitespace}
          onPrevFile={siblingFiles().length > 1 && fileIndex() >= 0 ? () => stepDiffFile(-1) : undefined}
          onNextFile={siblingFiles().length > 1 && fileIndex() >= 0 ? () => stepDiffFile(1) : undefined}
          onOpenSource={(line) => {
            if (isLinked && input.openWorktreeFile) {
              input.openWorktreeFile(diff.repoRoot, diff.path, line);
            } else {
              openRepoFileInFiles(input.workspace, diff.path, diff.repoRoot, line, input.scope());
            }
          }}
          getScrollY={() => input.session.diffScrollFor(input.scope(), id)}
          onScrollChange={(y) => input.session.setDiffScroll(input.scope(), id, y)}
          revealLine={input.diffRevealFor ? () => input.diffRevealFor!(id) : undefined}
          onConsumeRevealLine={input.consumeDiffReveal ? (nonce) => input.consumeDiffReveal!(id, nonce) : undefined}
          mode={() => input.session.pinnedDiffMode(input.scope(), id)}
          onMode={(next) => input.session.setPinnedDiffMode(input.scope(), id, next)}
          isUntracked={() => input.changesState()?.status()?.changes.some((c) => c.path === diff.path && c.untracked) ?? false}
          isStaged={() => input.changesState()?.status()?.changes.some((c) => c.path === diff.path && c.staged) ?? false}
          isUnstaged={() => input.changesState()?.status()?.changes.some((c) => c.path === diff.path && c.unstaged) ?? false}
          canMutate={() => !input.preview && !!input.git?.applyPatch}
          onMutated={(mutatedPath) => input.onGitMutated?.(diff.repoRoot, [mutatedPath])}
          notify={input.notify}
          refreshTick={() => input.gitCtx()?.refreshTick() ?? 0}
          active={() => input.activeTabId() === id} />;
      }
      const commit = parseCommitTab(id);
      if (commit) {
        const h = () => input.historyCtrl();
        const commitFiles = () => {
          const d = h()?.state.detail();
          return d && d.commit.oid === commit.oid ? d.files.map((f) => f.path) : [];
        };
        const hasMultipleCommitFiles = () => !!commit.path && commitFiles().length > 1 && commitFiles().includes(commit.path);
        const stepCommitFile = (delta: -1 | 1) => {
          if (!commit.path) return;
          const list = commitFiles();
          const idx = list.indexOf(commit.path);
          if (idx < 0 || list.length <= 1) return;
          const nextPath = list[(idx + delta + list.length) % list.length];
          if (nextPath) {
            h()?.state.selectedFile.set(nextPath);
            input.openVirtualTab(commitTabId(commit.repoRoot, commit.oid, nextPath, commit.parentIndex));
          }
        };
        return <CommitDetailPane git={input.git}
          repoRoot={commit.repoRoot} oid={commit.oid} path={commit.path}
          parentIndex={commit.parentIndex}
          layout={diffLayout}
          ignoreWhitespace={diffIgnoreWhitespace}
          onToggleIgnoreWhitespace={toggleDiffIgnoreWhitespace}
          onPrevFile={hasMultipleCommitFiles() ? () => stepCommitFile(-1) : undefined}
          onNextFile={hasMultipleCommitFiles() ? () => stepCommitFile(1) : undefined}
          onOpenFile={commit.path ? (line) => { openRepoFileInFiles(input.workspace, commit.path!, commit.repoRoot, line, input.scope()); } : undefined}
          canExport={() => !input.preview && !h()?.state.exporting() && !!input.git?.exportPatch}
          onExport={() => { void h()?.actions.exportSelectedPatch([commit.oid]); }}
          getScrollY={() => input.session.diffScrollFor(input.scope(), id)}
          onScrollChange={(y) => input.session.setDiffScroll(input.scope(), id, y)} />;
      }
      const cmp = parseCompareTab(id);
      if (cmp) {
        const groupRoot = input.groupRoot?.() ?? "";
        const isLinked = !!groupRoot && !isOwnWorktree(cmp.repoRoot);
        return <RevisionComparePane
          git={input.git}
          repoRoot={cmp.repoRoot}
          baseRef={cmp.baseRef}
          headRef={cmp.headRef}
          baseLabel={cmp.baseLabel}
          headLabel={cmp.headLabel}
          path={cmp.path}
          layout={diffLayout}
          ignoreWhitespace={diffIgnoreWhitespace}
          onToggleIgnoreWhitespace={toggleDiffIgnoreWhitespace}
          onOpenSource={(line) => {
            if (isLinked && input.openWorktreeFile) {
              input.openWorktreeFile(cmp.repoRoot, cmp.path, line);
            } else {
              openRepoFileInFiles(input.workspace, cmp.path, cmp.repoRoot, line, input.scope());
            }
          }}
          getScrollY={() => input.session.diffScrollFor(input.scope(), id)}
          onScrollChange={(y) => input.session.setDiffScroll(input.scope(), id, y)}
          refreshTick={() => input.gitCtx()?.refreshTick() ?? 0}
          active={() => input.activeTabId() === id} />;
      }
      return null;
    },
  };

  function statusFor(activeId: string | null): CustomStatusInfo | null {
    if (!activeId) return null;
    if (isHistoryTab(activeId)) {
      const h = input.historyCtrl();
      if (!h) return { label: "History", meta: "Git" };
      const count = h.state.commits().length;
      const scope = h.state.scope() ? h.state.scopeLabel() : (h.state.status()?.branch ?? "All branches");
      return { label: `History · ${scope}`, meta: `${count} commits loaded` };
    }
    if (isDiffTab(activeId)) {
      const diff = parseDiffTab(activeId);
      return diff
        ? { label: diff.path, badge: "Diff", badgeColor: token("muted-foreground"), meta: diffLayout() === "split" ? "Split" : "Unified" }
        : null;
    }
    if (isCommitTab(activeId)) {
      const commit = parseCommitTab(activeId);
      return commit
        ? { label: commit.path ? `${commit.oid.slice(0, 7)} · ${commit.path}` : commit.oid.slice(0, 7), meta: diffLayout() === "split" ? "Split" : "Unified" }
        : null;
    }
    if (isCompareTab(activeId)) {
      const cmp = parseCompareTab(activeId);
      return cmp
        ? { label: `${cmp.baseLabel} → ${cmp.headLabel} · ${cmp.path}`, meta: diffLayout() === "split" ? "Split" : "Unified" }
        : null;
    }
    return null;
  }

  return { customTab, statusFor };
}
