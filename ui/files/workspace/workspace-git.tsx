import { cleanup, computed, effect, signal, token, untracked, View } from "nsh";
import type { DiffLayout } from "nsh/base";
import { IconButton } from "../../shared/controls";
import { gitScopeLabel, gitStatusColor, pathBasename, slugifyId } from "../../shared/format";
import type { NotifyFn } from "../../shared/notify";
import { createChangesState } from "../../git/changes-state";
import type { GitTransport } from "../../git/git-types";
import { openChangeInFiles, openRepoFileInFiles } from "../../git/open-in-files";
import type { Workspace } from "../../workspace/state";
import type { EditorPanelMode } from "../../workspace/workspace-snapshot";
import {
  COMMIT_PREVIEW_TAB,
  DIFF_PREVIEW_TAB,
  HISTORY_TAB,
  isCommitTab,
  isDiffTab,
  isHistoryTab,
  parsePinnedCommitTab,
  parsePinnedDiffTab,
  pinnedCommitTabId,
  pinnedDiffTabId,
  type CustomStatusInfo,
  type CustomTabAdapter,
} from "../editor";
import { ChangeDiffToolbar, LiveChangeDiffPane, PinnedChangeDiffPane } from "./ChangeDiffPane";
import { ChangesSidebar, type ChangesState } from "./ChangesSidebar";
import { CommitDetailToolbar, LiveCommitDetailPane, PinnedCommitDetailPane } from "./CommitDetailPane";
import { createGroupGitContext, type GroupGitContext } from "./git-context";
import { createHistoryController, HistorySidebar, type HistoryController } from "./HistorySidebar";
import { HistoryTabPane, HistoryTabToolbar } from "./HistoryTabPane";

/**
 * Coordinates the shared Git repository context, lazily-mounted Changes &
 * History controllers, and multi-kind DockArea tab adapters for one group
 * Editor workspace without hidden DOM binder nodes.
 */
export function createWorkspaceGitBridge(input: {
  workspace: Workspace;
  scope: () => string;
  git?: GitTransport;
  preview: boolean;
  notify: NotifyFn;
  mode: () => EditorPanelMode;
  virtualTabs: () => readonly string[];
  activeTabId: () => string | null;
  openVirtualTab: (id: string) => void;
  replaceTab: (fromId: string, toId: string) => void;
  fileHasGitChange: (relativePath: string) => boolean;
  gitRepoPrefix: () => string | null;
  gitRepoRoot: () => string | null;
}) {
  const session = input.workspace.session;
  const gitCtx = signal<GroupGitContext | null>(null);
  const changesState = signal<ChangesState | null>(null);
  const historyCtrl = signal<HistoryController | null>(null);
  const diffLayout = () => session.diffLayout(input.scope());
  const setDiffLayout = (next: DiffLayout) => session.setDiffLayout(input.scope(), next);
  const inspectorOpen = () => session.historyInspectorOpen(input.scope());
  const setInspectorOpen = (open: boolean) => session.setHistoryInspectorOpen(input.scope(), open);
  const inspectorWidth = () => session.historyInspectorWidth(input.scope());
  const setInspectorWidth = (width: number) => session.setHistoryInspectorWidth(input.scope(), width);

  const changesNeeded = computed(() =>
    input.mode() === "changes" || input.virtualTabs().some(isDiffTab),
  );
  const historyNeeded = computed(() =>
    input.mode() === "history" || input.virtualTabs().some((id) => isHistoryTab(id) || isCommitTab(id)),
  );
  const gitNeeded = computed(() => !!input.git && (changesNeeded() || historyNeeded()));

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

  const activeSession = computed(() => gitCtx()?.session() ?? null);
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
      const session = ctx?.session();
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
      const session = ctx?.session();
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
      });
      historyCtrl.set(history);
      cleanup(() => {
        if (untracked(historyCtrl) === history) historyCtrl.set(null);
      });
    });
  });

  const openHistoryTab = () => input.openVirtualTab(HISTORY_TAB);
  const openDiffPreview = () => input.openVirtualTab(DIFF_PREVIEW_TAB);
  const openCommitDiffPreview = () => input.openVirtualTab(COMMIT_PREVIEW_TAB);

  function pinTab(id: string) {
    if (id === DIFF_PREVIEW_TAB) {
      const s = changesState();
      const root = s?.status()?.root ?? gitCtx()?.selected();
      const path = s?.change()?.path;
      if (root && path) input.replaceTab(id, pinnedDiffTabId(root, path));
      return;
    }
    if (id === COMMIT_PREVIEW_TAB) {
      const h = historyCtrl();
      const root = h?.state.status()?.root ?? gitCtx()?.selected();
      const oid = h?.state.selectedOid();
      const path = h?.state.selectedFile() ?? undefined;
      if (root && oid) input.replaceTab(id, pinnedCommitTabId(root, oid, path));
    }
  }

  function openDiffForRelativeFile(relativePath: string) {
    const s = changesState();
    const prefix = input.gitRepoPrefix();
    const gitPath = prefix ? `${prefix}/${relativePath}` : relativePath;
    const entryKey = `file:${gitPath}`;
    if (s && s.tree().changes.has(entryKey)) {
      s.select(entryKey);
      openDiffPreview();
      return;
    }
    const root = s?.status()?.root ?? gitCtx()?.selected() ?? input.gitRepoRoot();
    if (root) input.openVirtualTab(pinnedDiffTabId(root, gitPath));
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
          preview: false,
          testID: "editor-tab-history",
        };
      }
      if (id === DIFF_PREVIEW_TAB) {
        const path = changesState()?.change()?.path;
        return {
          title: path ? pathBasename(path, path) : "Changes",
          detail: "Diff",
          tooltip: path ? `Diff · ${path}` : "Working tree diff",
          icon: "diffUnified",
          filePath: path,
          preview: true,
          testID: "editor-tab-diff-preview",
        };
      }
      const pinnedDiff = parsePinnedDiffTab(id);
      if (pinnedDiff) {
        return {
          title: pathBasename(pinnedDiff.path, pinnedDiff.path),
          detail: "Diff",
          tooltip: `Diff · ${pinnedDiff.path}`,
          icon: "diffUnified",
          filePath: pinnedDiff.path,
          preview: false,
        };
      }
      if (id === COMMIT_PREVIEW_TAB) {
        const commit = historyCtrl()?.state.detail()?.commit;
        const oid = historyCtrl()?.state.selectedOid();
        const file = historyCtrl()?.state.selectedFile();
        const short = commit?.short ?? (oid ? oid.slice(0, 7) : "Commit");
        return {
          title: file ? pathBasename(file, file) : short,
          detail: short,
          tooltip: file ? `${short} · ${file}` : commit ? `${commit.short} · ${commit.subject}` : "Commit diff",
          icon: "gitCommit",
          filePath: file ?? undefined,
          preview: true,
          testID: "editor-tab-commit-preview",
        };
      }
      const pinnedCommit = parsePinnedCommitTab(id);
      if (pinnedCommit) {
        const short = pinnedCommit.oid.slice(0, 7);
        return {
          title: pinnedCommit.path ? pathBasename(pinnedCommit.path, pinnedCommit.path) : short,
          detail: short,
          tooltip: pinnedCommit.path ? `${short} · ${pinnedCommit.path}` : `Commit · ${pinnedCommit.oid}`,
          icon: "gitCommit",
          filePath: pinnedCommit.path,
          preview: false,
        };
      }
      return null;
    },
    onPinTab: pinTab,
    renderFileToolbarExtra(relativePath) {
      if (!input.git || !input.fileHasGitChange(relativePath)) return null;
      const isActive = () => input.activeTabId() === relativePath;
      return <IconButton icon="diffUnified" label="View Git diff"
        testID={isActive() ? "files-open-diff" : `files-open-diff-${slugifyId(relativePath)}`}
        tooltipPlacement="bottom"
        onPress={() => openDiffForRelativeFile(relativePath)} />;
    },
    renderToolbar(id) {
      if (id === HISTORY_TAB) {
        return <HistoryTabToolbar
          history={historyCtrl}
          preview={input.preview}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => setInspectorOpen(!inspectorOpen())} />;
      }
      if (id === DIFF_PREVIEW_TAB) {
        const s = () => changesState();
        return <ChangeDiffToolbar
          layout={diffLayout}
          onLayout={setDiffLayout}
          canOpenSource={() => !!s()?.openablePath()}
          onOpenSource={() => s()?.openSelected()}
          preview
          onPin={() => pinTab(id)} />;
      }
      const pinnedDiff = parsePinnedDiffTab(id);
      if (pinnedDiff) {
        return <ChangeDiffToolbar
          layout={diffLayout}
          onLayout={setDiffLayout}
          canOpenSource={() => true}
          onOpenSource={() => { openRepoFileInFiles(input.workspace, pinnedDiff.path, pinnedDiff.repoRoot); }} />;
      }
      if (id === COMMIT_PREVIEW_TAB) {
        const h = () => historyCtrl();
        return <CommitDetailToolbar
          layout={diffLayout}
          onLayout={setDiffLayout}
          canOpenFile={() => !!h()?.state.selectedFileInfo()}
          onOpenFile={() => {
            const path = h()?.state.selectedFileInfo()?.path;
            if (path) h()?.actions.openHistoryFile(path);
          }}
          canExport={() => !input.preview && !h()?.state.exporting() && !!h()?.state.detail() && !!input.git?.exportPatch}
          onExport={() => {
            const oid = h()?.state.detail()?.commit.oid;
            if (oid) void h()?.actions.exportSelectedPatch([oid]);
          }}
          preview
          onPin={() => pinTab(id)} />;
      }
      const pinnedCommit = parsePinnedCommitTab(id);
      if (pinnedCommit) {
        return <CommitDetailToolbar
          layout={diffLayout}
          onLayout={setDiffLayout}
          canOpenFile={() => !!pinnedCommit.path}
          onOpenFile={() => {
            if (pinnedCommit.path) openRepoFileInFiles(input.workspace, pinnedCommit.path, pinnedCommit.repoRoot);
          }} />;
      }
      return null;
    },
    renderPanel(id) {
      if (id === HISTORY_TAB) {
        return <HistoryTabPane
          history={historyCtrl}
          preview={input.preview}
          inspectorOpen={inspectorOpen}
          inspectorWidth={inspectorWidth}
          onInspectorWidth={setInspectorWidth}
          onCloseInspector={() => setInspectorOpen(false)}
          onInspectFileDiff={() => openCommitDiffPreview()} />;
      }
      if (id === DIFF_PREVIEW_TAB) {
        return <LiveChangeDiffPane changes={changesState} layout={diffLayout} />;
      }
      const pinnedDiff = parsePinnedDiffTab(id);
      if (pinnedDiff) {
        return <PinnedChangeDiffPane git={input.git}
          repoRoot={pinnedDiff.repoRoot} path={pinnedDiff.path}
          layout={diffLayout}
          mode={() => session.pinnedDiffMode(input.scope(), id)}
          onMode={(next) => session.setPinnedDiffMode(input.scope(), id, next)}
          refreshTick={() => gitCtx()?.refreshTick() ?? 0}
          active={() => input.activeTabId() === id} />;
      }
      if (id === COMMIT_PREVIEW_TAB) {
        return <LiveCommitDetailPane history={historyCtrl} layout={diffLayout} />;
      }
      const pinnedCommit = parsePinnedCommitTab(id);
      if (pinnedCommit) {
        return <PinnedCommitDetailPane git={input.git}
          repoRoot={pinnedCommit.repoRoot} oid={pinnedCommit.oid} path={pinnedCommit.path}
          layout={diffLayout} />;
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
      if (activeId === DIFF_PREVIEW_TAB) {
        const item = changesState()?.change();
        if (!item) return { label: "Changes", meta: "Diff" };
        return {
          label: item.path,
          badge: item.status,
          badgeColor: gitStatusColor(item.status),
          meta: `${gitScopeLabel(item)} · ${diffLayout() === "split" ? "Split" : "Unified"}`,
        };
      }
      const pinned = parsePinnedDiffTab(activeId);
      return pinned ? { label: pinned.path, badge: "Diff", badgeColor: token("muted-foreground"), meta: "Pinned" } : null;
    }
    if (isCommitTab(activeId)) {
      if (activeId === COMMIT_PREVIEW_TAB) {
        const item = historyCtrl()?.state.detail();
        const file = historyCtrl()?.state.selectedFile();
        if (!item) return { label: "History", meta: "Commit Diff" };
        return {
          label: file ? `${item.commit.short} · ${file}` : `${item.commit.short} · ${item.commit.subject}`,
          meta: diffLayout() === "split" ? "Split" : "Unified",
        };
      }
      const pinned = parsePinnedCommitTab(activeId);
      return pinned
        ? { label: pinned.path ? `${pinned.oid.slice(0, 7)} · ${pinned.path}` : pinned.oid.slice(0, 7), meta: "Commit · Pinned" }
        : null;
    }
    return null;
  }

  function renderChangesSidebar() {
    return <View class="min-h-0 flex-1 flex-col">
      <If when={gitCtx()}>{(ctx) =>
        <ChangesSidebar workspace={input.workspace} gitCtx={ctx()} changes={changesState} preview={input.preview}
          onSelectChange={() => openDiffPreview()}
          onOpenSource={(path) => {
            const root = changesState()?.status()?.root ?? ctx().selected();
            if (!openChangeInFiles(input.workspace, path, root) && root) {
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
    openDiffPreview,
    openCommitDiffPreview,
    hasGitChanges: () => (changesState()?.changes().length ?? 0) > 0,
    liveRepoStatus: () => changesState()?.status() ?? historyCtrl()?.state.status() ?? null,
    refreshChanges: () => changesState()?.refresh(),
    refreshHistory: () => historyCtrl()?.data.refresh(),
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
