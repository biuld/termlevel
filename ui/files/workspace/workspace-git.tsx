import { cleanup, computed, effect, signal, untracked, View } from "nsh";
import { hostHomeDir } from "../../hosts";
import { pathBasename } from "../../shared/format";
import type { NotifyFn } from "../../shared/notify";
import { createChangesState } from "../../git/changes-state";
import type { GitRepository, GitTransport } from "../../git/git-types";
import { openRepoFileInFiles } from "../../git/open-in-files";
import { repositorySession } from "../../git/repository-session";
import { isGroupOwnWorktree, sameWorktreePath, type GroupWorktreeOverview } from "../../git/worktrees";
import type { Workspace } from "../../workspace/state";
import type { EditorPanelMode } from "../../workspace/workspace-snapshot";
import {
  commitTabId,
  diffTabId,
  isCommitTab,
  isCompareTab,
  isDiffTab,
  isHistoryTab,
} from "../editor";
import { ChangesSidebar, type ChangesState } from "./ChangesSidebar";
import { createGroupGitContext, type GroupGitContext } from "./git-context";
import { createGitDockAdapter } from "./git-tabs";
import { createHistoryController, HistorySidebar, type HistoryController } from "./history";
import { createWorkspaceGitNavigation } from "./workspace-navigation";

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
  onClearWorktree?: () => void;
  worktreeOverview?: () => GroupWorktreeOverview;
  openWorktreeFile?: (wtRoot: string, path: string, line?: number) => void;
  onGitMutated?: (repoRoot: string | null, repoPaths?: readonly string[]) => void;
}) {
  const session = input.workspace.session;
  const isVisible = () => input.visible ? input.visible() : true;
  const homeDir = () => hostHomeDir(input.git?.hostId) ?? "";
  const isOwnWorktree = (repoRoot: string | null | undefined) =>
    isGroupOwnWorktree(repoRoot, input.groupRoot?.(), input.worktreeOverview?.(), homeDir());
  const gitCtx = signal<GroupGitContext | null>(null);
  const changesState = signal<ChangesState | null>(null);
  const historyCtrl = signal<HistoryController | null>(null);
  const inspectorOpen = () => session.historyInspectorOpen(input.scope());
  const setInspectorOpen = (open: boolean) => session.setHistoryInspectorOpen(input.scope(), open);
  const inspectorWidth = () => session.historyInspectorWidth(input.scope());
  const setInspectorWidth = (width: number) => session.setHistoryInspectorWidth(input.scope(), width);

  const nav = createWorkspaceGitNavigation({
    git: input.git,
    gitCtx,
    changesState,
    historyCtrl,
    activeWorktreeRoot: input.activeWorktreeRoot,
    gitRepoRoot: input.gitRepoRoot,
    gitRepoPrefix: input.gitRepoPrefix,
    openVirtualTab: input.openVirtualTab,
    setInspectorOpen,
  });

  const historyBusy = computed(() => !!(historyCtrl()?.state.busy() || historyCtrl()?.state.exporting()));
  const changesVisible = computed(() =>
    isVisible() && (
      input.mode() === "changes"
      || isDiffTab(input.activeTabId() ?? "")
      || isCompareTab(input.activeTabId() ?? "")
    ),
  );
  const historyVisible = computed(() =>
    isVisible() && (
      input.mode() === "history"
      || isHistoryTab(input.activeTabId() ?? "")
      || isCommitTab(input.activeTabId() ?? "")
    ),
  );
  const shouldPoll = computed(() => changesVisible() || historyVisible());
  const changesNeeded = computed(() =>
    isVisible() && (input.mode() === "changes" || input.virtualTabs().some((id) => isDiffTab(id) || isCompareTab(id))),
  );
  const historyNeeded = computed(() =>
    (isVisible() || historyBusy())
    && (input.mode() === "history" || input.virtualTabs().some((id) => isHistoryTab(id) || isCommitTab(id))),
  );
  const gitNeeded = computed(() => (isVisible() || historyBusy()) && !!input.git && (changesNeeded() || historyNeeded()));

  const activeSession = computed(() => {
    const wtRoot = input.activeWorktreeRoot?.();
    if (wtRoot && input.git) {
      const overview = input.worktreeOverview?.();
      const entry = overview?.worktrees.find((w) => sameWorktreePath(w.path, wtRoot, homeDir()));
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

  effect(() => {
    if (!gitNeeded() || !input.git) {
      gitCtx.set(null);
      return;
    }
    const git = input.git;
    untracked(() => {
      const ctx = createGroupGitContext({
        workspace: input.workspace,
        git,
        preview: input.preview,
        scope: input.scope,
        shouldPoll,
        activeSession,
        onClearWorktree: input.onClearWorktree,
      });
      gitCtx.set(ctx);
      cleanup(() => {
        if (untracked(gitCtx) === ctx) gitCtx.set(null);
      });
    });
  });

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

  effect(() => {
    const key = changesSessionKey();
    const ctx = gitCtx();
    if (!key || !ctx || !input.git) {
      changesState.set(null);
      return;
    }
    const git = input.git;
    untracked(() => {
      const target = activeSession();
      if (!target) return;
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
        session: target,
        preview: input.preview,
        root: () => target.root,
        refreshTick: ctx.refreshTick,
        active: changesVisible,
        rescan: ctx.rescan,
      });
      changesState.set(changes);
      cleanup(() => {
        if (untracked(changesState) === changes) changesState.set(null);
      });
    });
  });

  effect(() => {
    const key = historySessionKey();
    const ctx = gitCtx();
    if (!key || !ctx || !input.git) {
      historyCtrl.set(null);
      return;
    }
    untracked(() => {
      const target = activeSession();
      if (!target) return;
      const history = createHistoryController({
        workspace: input.workspace,
        git: target.git,
        session: target,
        preview: input.preview,
        root: () => target.root,
        refreshTick: ctx.refreshTick,
        active: historyVisible,
        rescan: ctx.rescan,
        notify: input.notify,
        onCommitChosen: () => setInspectorOpen(true),
        onOpenHistoryTab: nav.openHistoryTab,
        onMutated: () => handleRepoMutated(target.root, undefined, "history"),
      });
      historyCtrl.set(history);
      cleanup(() => {
        if (untracked(historyCtrl) === history) historyCtrl.set(null);
      });
    });
  });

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
    if (mainWt && sameWorktreePath(mainWt.path, repoRoot, homeDir())) return null;
    return base;
  }

  function handleRepoMutated(
    repoRoot: string | null,
    repoPaths?: readonly string[],
    source?: "changes" | "history",
  ) {
    if (source !== "changes") changesState()?.refresh({ rescan: false });
    if (source !== "history") historyCtrl()?.data.refresh({ rescan: false });
    gitCtx()?.bumpRefreshTick();
    input.onGitMutated?.(repoRoot, repoPaths);
  }

  const { customTab, statusFor } = createGitDockAdapter({
    workspace: input.workspace,
    session,
    scope: input.scope,
    git: input.git,
    preview: input.preview,
    notify: input.notify,
    onGitMutated: (repoRoot, paths) => handleRepoMutated(repoRoot, paths),
    homeDir,
    groupRoot: input.groupRoot,
    worktreeOverview: input.worktreeOverview,
    gitCtx,
    changesState,
    historyCtrl,
    activeTabId: input.activeTabId,
    fileHasGitChange: input.fileHasGitChange,
    openDiffForRelativeFile: nav.openDiffForRelativeFile,
    diffRevealFor: nav.diffRevealFor,
    consumeDiffReveal: nav.consumeDiffReveal,
    openVirtualTab: input.openVirtualTab,
    openCommitDiffTab: nav.openCommitDiffTab,
    openCompareTab: nav.openCompareTab,
    openHistoryForPath: (path) => nav.openHistoryForPath(path),
    openWorktreeFile: input.openWorktreeFile,
    compareBaseForRoot,
    inspectorOpen,
    setInspectorOpen,
    inspectorWidth,
    setInspectorWidth,
  });

  function renderChangesSidebar() {
    const hasWorktreeBar = () => (input.worktreeOverview?.().worktrees.length ?? 0) > 1 || !!input.activeWorktreeRoot?.();
    return <View class="min-h-0 flex-1 flex-col">
      <If when={gitCtx()}>{(ctx) =>
        <ChangesSidebar workspace={input.workspace} gitCtx={ctx()} git={input.git} changes={changesState} preview={input.preview}
          notify={input.notify}
          activeWorktreeRoot={input.activeWorktreeRoot}
          hideBranchHeader={hasWorktreeBar}
          compareBase={() => compareBaseForRoot(changesState()?.status()?.root ?? input.activeWorktreeRoot?.() ?? ctx().selected())}
          onMutated={(paths) => handleRepoMutated(
            changesState()?.status()?.root ?? input.activeWorktreeRoot?.() ?? ctx().selected(),
            paths,
            "changes",
          )}
          onSelectChange={(path) => nav.openDiffTab(path, changesState()?.status()?.root ?? input.activeWorktreeRoot?.() ?? ctx().selected())}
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
            if (groupRoot && !isOwnWorktree(root) && input.openWorktreeFile) {
              input.openWorktreeFile(root, path);
            } else {
              openRepoFileInFiles(input.workspace, path, root, undefined, input.scope());
            }
          }}
          onShowFileHistory={(path) => nav.openHistoryForPath(path)}
          onCompareWithBranch={input.git?.compareFileContent
            ? (path) => {
              const root = changesState()?.status()?.root ?? input.activeWorktreeRoot?.() ?? ctx().selected();
              if (root) nav.openBranchCompareDialog(root, path);
            }
            : undefined} />
      }</If>
    </View>;
  }

  function renderHistorySidebar() {
    return <View class="min-h-0 flex-1 flex-col">
      <If when={gitCtx()}>{(ctx) =>
        <HistorySidebar workspace={input.workspace} gitCtx={ctx()} history={historyCtrl} preview={input.preview}
          activeWorktreeRoot={input.activeWorktreeRoot}
          onOpenHistoryTab={nav.openHistoryTab} />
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
    ...nav,
    ownsLiveStatus: () => isVisible() && (
      (!!changesState() && changesVisible())
      || (!!historyCtrl() && historyVisible())
    ),
    hasGitChanges: () => (changesState()?.changes().length ?? 0) > 0,
    liveRepoStatus: () => historyVisible()
      ? (historyCtrl()?.state.status() ?? changesState()?.status() ?? null)
      : (changesState()?.status() ?? historyCtrl()?.state.status() ?? null),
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
      nav.openHistoryTab();
      h.state.searchOpen.set(true);
    },
    toggleHistorySearch: () => {
      const h = historyCtrl();
      if (!h) return;
      nav.openHistoryTab();
      if (h.state.searchOpen()) {
        h.state.searchOpen.set(false);
        h.state.query.set("");
      } else {
        h.state.searchOpen.set(true);
      }
    },
  };
}
