import { cleanup, computed, effect, signal, token, untracked, View } from "nsh";
import { IconButton } from "../../shared/controls";
import { pathBasename, slugifyId } from "../../shared/format";
import type { NotifyFn } from "../../shared/notify";
import { createChangesState } from "../../git/changes-state";
import type { GitRepository, GitTransport } from "../../git/git-types";
import { openRepoFileInFiles } from "../../git/open-in-files";
import { repositorySession } from "../../git/repository-session";
import { sameWorktreePath, type GroupWorktreeOverview } from "../../git/worktrees";
import type { Workspace } from "../../workspace/state";
import type { EditorPanelMode } from "../../workspace/workspace-snapshot";
import {
  commitTabId,
  diffTabId,
  HISTORY_TAB,
  isCommitTab,
  isDiffTab,
  isHistoryTab,
  parseCommitTab,
  parseDiffTab,
  parseWorktreeFileTab,
  type CustomStatusInfo,
  type CustomTabAdapter,
} from "../editor";
import { ChangeDiffPane } from "./ChangeDiffPane";
import { ChangesSidebar, type ChangesState } from "./ChangesSidebar";
import { CommitDetailPane } from "./CommitDetailPane";
import { createGroupGitContext, type GroupGitContext } from "./git-context";
import { createHistoryController, HistorySidebar, type HistoryController } from "./history";
import { HistoryTabPane } from "./history";

/**
 * Coordinates the shared Git repository context, lazily-mounted Changes &
 * History controllers, and multi-kind DockArea tab adapters for one group
 * Editor workspace without hidden DOM binder nodes.
 */
export function createWorkspaceGitBridge(input: {
  workspace: Workspace;
  scope: () => string;
  visible?: () => boolean;
  git?: GitTransport;
  preview: boolean;
  notify: NotifyFn;
  mode: () => EditorPanelMode;
  virtualTabs: () => readonly string[];
  activeTabId: () => string | null;
  openVirtualTab: (id: string) => void;
  fileHasGitChange: (relativePath: string) => boolean;
  gitRepoPrefix: () => string | null;
  gitRepoRoot: () => string | null;
  groupRoot?: () => string;
  activeWorktreeRoot?: () => string | null;
  worktreeOverview?: () => GroupWorktreeOverview;
  openWorktreeFile?: (wtRoot: string, path: string, line?: number) => void;
}) {
  const session = input.workspace.session;
  const isVisible = () => input.visible ? input.visible() : true;
  const gitCtx = signal<GroupGitContext | null>(null);
  const changesState = signal<ChangesState | null>(null);
  const historyCtrl = signal<HistoryController | null>(null);
  const diffLayout = () => input.workspace.settings.diffLayout();
  const diffIgnoreWhitespace = () => input.workspace.settings.diffIgnoreWhitespace();
  const toggleDiffIgnoreWhitespace = () => input.workspace.settings.diffIgnoreWhitespace.update((v) => !v);
  const inspectorOpen = () => session.historyInspectorOpen(input.scope());
  const setInspectorOpen = (open: boolean) => session.setHistoryInspectorOpen(input.scope(), open);
  const inspectorWidth = () => session.historyInspectorWidth(input.scope());
  const setInspectorWidth = (width: number) => session.setHistoryInspectorWidth(input.scope(), width);

  const historyBusy = computed(() => !!(historyCtrl()?.state.busy() || historyCtrl()?.state.exporting()));
  const changesNeeded = computed(() =>
    isVisible() && (input.mode() === "changes" || input.virtualTabs().some(isDiffTab)),
  );
  const historyNeeded = computed(() =>
    (isVisible() || historyBusy())
    && (input.mode() === "history" || input.virtualTabs().some((id) => isHistoryTab(id) || isCommitTab(id))),
  );
  const gitNeeded = computed(() => (isVisible() || historyBusy()) && !!input.git && (changesNeeded() || historyNeeded()));

  // Lazily own the repository catalog and background scheduler only while Git UI
  // or Git virtual tabs are actually open, so pure Files mode runs zero discovery/fetch polls.
  effect(() => {
    if (!gitNeeded() || !input.git) {
      gitCtx.set(null);
      return;
    }
    const git = input.git;
    untracked(() => {
      const ctx = createGroupGitContext({ workspace: input.workspace, git, preview: input.preview });
      gitCtx.set(ctx);
      cleanup(() => {
        if (untracked(gitCtx) === ctx) gitCtx.set(null);
      });
    });
  });

  const activeSession = computed(() => {
    const wtRoot = input.activeWorktreeRoot?.();
    if (wtRoot && input.git) {
      const overview = input.worktreeOverview?.();
      const entry = overview?.worktrees.find((w) => sameWorktreePath(w.path, wtRoot));
      const record: GitRepository = {
        id: 0,
        root: entry?.path ?? wtRoot,
        gitDir: entry?.path ?? wtRoot,
        commonDir: overview?.commonDir ?? overview?.repoRoot ?? wtRoot,
        label: pathBasename(entry?.path ?? wtRoot, wtRoot),
        kind: entry?.main ? "main" : "linked",
      };
      return repositorySession(input.workspace, input.scope(), record, input.git);
    }
    return gitCtx()?.session() ?? null;
  });

  // Bump diff refresh ticks when live worktree overview detects changes.
  effect(() => {
    const overview = input.worktreeOverview?.();
    if (!overview || overview.worktrees.length === 0) return;
    untracked(() => {
      gitCtx()?.bumpRefreshTick();
    });
  });
  const changesSessionKey = computed(() => {
    if (!changesNeeded()) return "";
    const s = activeSession();
    return s ? `${s.group}\0${s.root}` : "";
  });
  const historySessionKey = computed(() => {
    if (!historyNeeded()) return "";
    const s = activeSession();
    return s ? `${s.group}\0${s.root}` : "";
  });

  // Changes controller boots only when Changes sidebar or a Diff tab is active.
  effect(() => {
    const key = changesSessionKey();
    if (!key || !input.git) {
      changesState.set(null);
      return;
    }
    const git = input.git;
    untracked(() => {
      const ctx = gitCtx();
      const session = activeSession();
      if (!ctx || !session) return;
      const changesBase = git.fork?.() ?? git;
      if (changesBase !== git) cleanup(() => changesBase.dispose?.());
      const changesGit: GitTransport = {
        ...changesBase,
        fork: undefined,
        status: async (root) => {
          const result = await changesBase.status(root);
          if (result.repo && !result.error) {
            input.workspace.updateRepositorySummary(root, {
              branch: result.branch ?? "detached",
              changes: result.changes.length,
              conflicts: result.changes.filter((change) => change.conflicted).length,
            });
          }
          return result;
        },
      };
      const changes = createChangesState({
        workspace: input.workspace,
        git: changesGit,
        session,
        preview: input.preview,
        root: () => session.root,
        refreshTick: ctx.refreshTick,
        rescan: ctx.rescan,
      });
      changesState.set(changes);
      cleanup(() => {
        if (untracked(changesState) === changes) changesState.set(null);
      });
    });
  });

  // History controller boots independently only when History sidebar or a History/Commit tab is active.
  effect(() => {
    const key = historySessionKey();
    if (!key || !input.git) {
      historyCtrl.set(null);
      return;
    }
    untracked(() => {
      const ctx = gitCtx();
      const session = activeSession();
      if (!ctx || !session) return;
      const history = createHistoryController({
        workspace: input.workspace,
        git: session.git,
        session,
        preview: input.preview,
        root: () => session.root,
        refreshTick: ctx.refreshTick,
        rescan: ctx.rescan,
        notify: input.notify,
        onCommitChosen: () => setInspectorOpen(true),
        onOpenHistoryTab: openHistoryTab,
      });
      historyCtrl.set(history);
      cleanup(() => {
        if (untracked(historyCtrl) === history) historyCtrl.set(null);
      });
    });
  });

  const openHistoryTab = () => input.openVirtualTab(HISTORY_TAB);

  function openDiffTab(path: string, explicitRoot?: string | null) {
    const root = explicitRoot ?? changesState()?.status()?.root ?? gitCtx()?.selected() ?? input.gitRepoRoot();
    if (root) input.openVirtualTab(diffTabId(root, path));
  }

  function openCommitDiffTab(path?: string, parentIndex?: number) {
    const h = historyCtrl();
    const root = h?.state.status()?.root ?? gitCtx()?.selected();
    const oid = h?.state.selectedOid();
    const targetPath = path ?? h?.state.selectedFile() ?? undefined;
    const parent = parentIndex ?? h?.state.mergeParentIndex() ?? 0;
    if (root && oid) input.openVirtualTab(commitTabId(root, oid, targetPath, parent));
  }

  function worktreeBadgeFor(repoRoot: string): string | undefined {
    const overview = input.worktreeOverview?.();
    const list = overview?.worktrees ?? [];
    const groupRoot = input.groupRoot?.() ?? "";
    const matched = list.find((w) => sameWorktreePath(w.path, repoRoot));
    // Never tag the main / group's own worktree — only linked worktrees need a disambiguation badge.
    if (matched?.current || matched?.main || (groupRoot && sameWorktreePath(repoRoot, groupRoot))) {
      return undefined;
    }
    return pathBasename(matched?.path ?? repoRoot, repoRoot);
  }

  const mainWorktreeBase = computed<{ ref: string; label: string } | null>(() => {
    const overview = input.worktreeOverview?.();
    const list = overview?.worktrees ?? [];
    const mainWt = list.find((w) => w.main && !w.bare) ?? list.find((w) => !w.bare);
    if (!mainWt?.head) return null;
    return { ref: mainWt.head, label: mainWt.branch ?? "main" };
  });

  function compareBaseForRoot(repoRoot: string | null | undefined): { ref: string; label: string } | null {
    if (!repoRoot) return null;
    const base = mainWorktreeBase();
    if (!base) return null;
    const overview = input.worktreeOverview?.();
    const mainWt = overview?.worktrees.find((w) => w.main && !w.bare);
    if (mainWt && sameWorktreePath(mainWt.path, repoRoot)) return null;
    return base;
  }

  function isWorktreeRemoved(repoRoot: string): boolean {
    const overview = input.worktreeOverview?.();
    const list = overview?.worktrees ?? [];
    if (list.length === 0) return false;
    const groupRoot = input.groupRoot?.() ?? "";
    if (groupRoot && sameWorktreePath(repoRoot, groupRoot)) return false;
    return !list.some((w) => sameWorktreePath(w.path, repoRoot));
  }

  function openDiffForRelativeFile(relativePath: string) {
    const wtFile = parseWorktreeFileTab(relativePath);
    if (wtFile) {
      openDiffTab(wtFile.path, wtFile.wtRoot);
      return;
    }
    const s = changesState();
    const prefix = input.gitRepoPrefix();
    const gitPath = prefix ? `${prefix}/${relativePath}` : relativePath;
    const entryKey = `file:${gitPath}`;
    if (s && s.tree().changes.has(entryKey)) s.select(entryKey);
    openDiffTab(gitPath);
  }

  const customTab: CustomTabAdapter = {
    describe(id) {
      if (id === HISTORY_TAB) {
        const h = historyCtrl();
        const root = h?.state.status()?.root ?? gitCtx()?.selected();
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
      return null;
    },
    renderFileToolbarExtra(relativePath) {
      if (!input.git || !input.fileHasGitChange(relativePath)) return null;
      const isActive = () => input.activeTabId() === relativePath;
      return <IconButton compact icon="diffUnified" label="View Git diff"
        testID={isActive() ? "files-open-diff" : `files-open-diff-${slugifyId(relativePath)}`}
        tooltipPlacement="bottom"
        onPress={() => openDiffForRelativeFile(relativePath)} />;
    },
    renderPanel(id) {
      if (id === HISTORY_TAB) {
        return <HistoryTabPane
          history={historyCtrl}
          preview={input.preview}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => setInspectorOpen(!inspectorOpen())}
          inspectorWidth={inspectorWidth}
          onInspectorWidth={setInspectorWidth}
          onCloseInspector={() => setInspectorOpen(false)}
          onInspectFileDiff={(path, parentIndex) => openCommitDiffTab(path, parentIndex)} />;
      }
      const diff = parseDiffTab(id);
      if (diff) {
        const wtBadge = worktreeBadgeFor(diff.repoRoot);
        const groupRoot = input.groupRoot?.() ?? "";
        const isLinked = !!groupRoot && !sameWorktreePath(diff.repoRoot, groupRoot);
        return <ChangeDiffPane git={input.git}
          repoRoot={diff.repoRoot} path={diff.path}
          worktreeLabel={wtBadge}
          baseOid={() => compareBaseForRoot(diff.repoRoot)?.ref ?? null}
          baseLabel={() => compareBaseForRoot(diff.repoRoot)?.label ?? "main"}
          removed={() => isWorktreeRemoved(diff.repoRoot)}
          layout={diffLayout}
          ignoreWhitespace={diffIgnoreWhitespace}
          onToggleIgnoreWhitespace={toggleDiffIgnoreWhitespace}
          onOpenSource={(line) => {
            if (isLinked && input.openWorktreeFile) {
              input.openWorktreeFile(diff.repoRoot, diff.path, line);
            } else {
              openRepoFileInFiles(input.workspace, diff.path, diff.repoRoot, line);
            }
          }}
          getScrollY={() => session.diffScrollFor(input.scope(), id)}
          onScrollChange={(y) => session.setDiffScroll(input.scope(), id, y)}
          mode={() => session.pinnedDiffMode(input.scope(), id)}
          onMode={(next) => session.setPinnedDiffMode(input.scope(), id, next)}
          isUntracked={() => changesState()?.status()?.changes.some((c) => c.path === diff.path && c.untracked) ?? false}
          refreshTick={() => gitCtx()?.refreshTick() ?? 0}
          active={() => input.activeTabId() === id} />;
      }
      const commit = parseCommitTab(id);
      if (commit) {
        const h = () => historyCtrl();
        return <CommitDetailPane git={input.git}
          repoRoot={commit.repoRoot} oid={commit.oid} path={commit.path}
          parentIndex={commit.parentIndex}
          layout={diffLayout}
          ignoreWhitespace={diffIgnoreWhitespace}
          onToggleIgnoreWhitespace={toggleDiffIgnoreWhitespace}
          onOpenFile={commit.path ? (line) => { openRepoFileInFiles(input.workspace, commit.path!, commit.repoRoot, line); } : undefined}
          canExport={() => !input.preview && !h()?.state.exporting() && !!input.git?.exportPatch}
          onExport={() => { void h()?.actions.exportSelectedPatch([commit.oid]); }}
          getScrollY={() => session.diffScrollFor(input.scope(), id)}
          onScrollChange={(y) => session.setDiffScroll(input.scope(), id, y)} />;
      }
      return null;
    },
  };

  function statusFor(activeId: string | null): CustomStatusInfo | null {
    if (!activeId) return null;
    if (isHistoryTab(activeId)) {
      const h = historyCtrl();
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
    return null;
  }

  function renderChangesSidebar() {
    const hasWorktreeBar = () => (input.worktreeOverview?.().worktrees.length ?? 0) > 1 || !!input.activeWorktreeRoot?.();
    return <View class="min-h-0 flex-1 flex-col">
      <If when={gitCtx()}>{(ctx) =>
        <ChangesSidebar workspace={input.workspace} gitCtx={ctx()} git={input.git} changes={changesState} preview={input.preview}
          hideBranchHeader={hasWorktreeBar}
          compareBase={() => compareBaseForRoot(changesState()?.status()?.root ?? input.activeWorktreeRoot?.() ?? ctx().selected())}
          onSelectChange={(path) => openDiffTab(path, changesState()?.status()?.root ?? input.activeWorktreeRoot?.() ?? ctx().selected())}
          onSelectCompareChange={(path) => {
            const root = changesState()?.status()?.root ?? input.activeWorktreeRoot?.() ?? ctx().selected();
            if (!root) return;
            const id = diffTabId(root, path);
            session.setPinnedDiffMode(input.scope(), id, "base");
            input.openVirtualTab(id);
          }}
          onSelectCompareCommit={(oid) => {
            const root = changesState()?.status()?.root ?? input.activeWorktreeRoot?.() ?? ctx().selected();
            if (root) input.openVirtualTab(commitTabId(root, oid));
          }}
          onOpenSource={(path) => {
            const root = changesState()?.status()?.root ?? input.activeWorktreeRoot?.() ?? ctx().selected();
            if (!root) return;
            const groupRoot = input.groupRoot?.() ?? "";
            if (groupRoot && !sameWorktreePath(root, groupRoot) && input.openWorktreeFile) {
              input.openWorktreeFile(root, path);
            } else {
              openRepoFileInFiles(input.workspace, path, root);
            }
          }} />
      }</If>
    </View>;
  }

  function renderHistorySidebar() {
    return <View class="min-h-0 flex-1 flex-col">
      <If when={gitCtx()}>{(ctx) =>
        <HistorySidebar workspace={input.workspace} gitCtx={ctx()} history={historyCtrl} preview={input.preview}
          onOpenHistoryTab={openHistoryTab} />
      }</If>
    </View>;
  }

  return {
    gitCtx,
    changesState,
    historyCtrl,
    customTab,
    statusFor,
    renderChangesSidebar,
    renderHistorySidebar,
    openHistoryTab,
    openDiffTab,
    openCommitDiffTab,
    hasGitChanges: () => (changesState()?.changes().length ?? 0) > 0,
    liveRepoStatus: () => changesState()?.status() ?? historyCtrl()?.state.status() ?? null,
    notifyFilesChanged: () => {
      changesState()?.refresh({ rescan: false });
      gitCtx()?.bumpRefreshTick();
    },
    refreshAll: () => {
      gitCtx()?.rescanThrottled();
      changesState()?.refresh({ rescan: false });
      historyCtrl()?.data.refresh({ rescan: false });
      gitCtx()?.bumpRefreshTick();
    },
    openHistorySearch: () => {
      const h = historyCtrl();
      if (!h) return;
      openHistoryTab();
      h.state.searchOpen.set(true);
    },
    toggleHistorySearch: () => {
      const h = historyCtrl();
      if (!h) return;
      openHistoryTab();
      if (h.state.searchOpen()) {
        h.state.searchOpen.set(false);
        h.state.query.set("");
      } else {
        h.state.searchOpen.set(true);
      }
    },
  };
}
