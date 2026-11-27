import { cleanup, signal, token, View, type Signal } from "nsh";
import type { DiffLayout } from "nsh/base";
import { IconButton } from "../../shared/controls";
import { gitScopeLabel, gitStatusColor, pathBasename } from "../../shared/format";
import type { NotifyFn } from "../../shared/notify";
import { Type } from "../../shared/type";
import { createChangesState } from "../../git/changes-state";
import type { GitTransport } from "../../git/git-types";
import { openChangeInFiles, openRepoFileInFiles } from "../../git/open-in-files";
import type { RepositorySession } from "../../git/repository-session";
import type { Workspace } from "../../workspace/state";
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

function GitSessionBinder(props: {
  workspace: Workspace;
  git: GitTransport;
  session: RepositorySession;
  preview: boolean;
  notify: NotifyFn;
  refreshTick: () => number;
  rescan: () => void;
  onCommitChosen: (oid: string) => void;
  changesOut: Signal<ChangesState | null>;
  historyOut: Signal<HistoryController | null>;
}) {
  const changesBase = props.git.fork?.() ?? props.git;
  if (changesBase !== props.git) cleanup(() => changesBase.dispose?.());
  const changesGit: GitTransport = {
    ...changesBase,
    fork: undefined,
    status: async (root) => {
      const result = await changesBase.status(root);
      if (result.repo && !result.error) {
        props.workspace.updateRepositorySummary(root, {
          branch: result.branch ?? "detached",
          changes: result.changes.length,
          conflicts: result.changes.filter((change) => change.conflicted).length,
        });
      }
      return result;
    },
  };
  const changes = createChangesState({
    workspace: props.workspace,
    git: changesGit,
    session: props.session,
    preview: props.preview,
    root: () => props.session.root,
    refreshTick: props.refreshTick,
    rescan: props.rescan,
  });
  const history = createHistoryController({
    workspace: props.workspace,
    git: props.session.git,
    session: props.session,
    preview: props.preview,
    root: () => props.session.root,
    refreshTick: props.refreshTick,
    rescan: props.rescan,
    notify: props.notify,
    onCommitChosen: props.onCommitChosen,
  });
  props.changesOut.set(changes);
  props.historyOut.set(history);
  cleanup(() => {
    if (props.changesOut() === changes) props.changesOut.set(null);
    if (props.historyOut() === history) props.historyOut.set(null);
  });
  return <View style={{ display: "none" }} />;
}

/**
 * Coordinates the shared Git repository context, Changes & History controllers,
 * and multi-kind DockArea tab adapters for one group Editor workspace.
 */
export function createWorkspaceGitBridge(input: {
  workspace: Workspace;
  git?: GitTransport;
  preview: boolean;
  notify: NotifyFn;
  openVirtualTab: (id: string) => void;
  replaceTab: (fromId: string, toId: string) => void;
  fileHasGitChange: (relativePath: string) => boolean;
  gitRepoPrefix: () => string | null;
}) {
  const gitCtx: GroupGitContext | null = input.git
    ? createGroupGitContext({ workspace: input.workspace, git: input.git, preview: input.preview })
    : null;
  const changesState = signal<ChangesState | null>(null);
  const historyCtrl = signal<HistoryController | null>(null);
  const inspectorOpen = signal(true);
  const commitDiffLayout = signal<DiffLayout>("unified");

  const openHistoryTab = () => input.openVirtualTab(HISTORY_TAB);
  const openDiffPreview = () => input.openVirtualTab(DIFF_PREVIEW_TAB);
  const openCommitDiffPreview = () => input.openVirtualTab(COMMIT_PREVIEW_TAB);

  function pinTab(id: string) {
    if (id === DIFF_PREVIEW_TAB) {
      const s = changesState();
      const root = s?.status()?.root ?? gitCtx?.selected();
      const path = s?.change()?.path;
      if (root && path) input.replaceTab(id, pinnedDiffTabId(root, path));
      return;
    }
    if (id === COMMIT_PREVIEW_TAB) {
      const h = historyCtrl();
      const root = h?.state.status()?.root ?? gitCtx?.selected();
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
    const root = s?.status()?.root ?? gitCtx?.selected();
    if (root) input.openVirtualTab(pinnedDiffTabId(root, gitPath));
  }

  const customTab: CustomTabAdapter = {
    describe(id) {
      if (id === HISTORY_TAB) {
        const h = historyCtrl();
        const root = h?.state.status()?.root ?? gitCtx?.selected();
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
          preview: false,
        };
      }
      return null;
    },
    onPinTab: pinTab,
    renderFileToolbarExtra(relativePath) {
      if (!input.git || !input.fileHasGitChange(relativePath)) return null;
      return <IconButton icon="diffUnified" label="View Git diff" testID="files-open-diff" tooltipPlacement="bottom"
        onPress={() => openDiffForRelativeFile(relativePath)} />;
    },
    renderToolbar(id) {
      if (id === HISTORY_TAB) {
        return <HistoryTabToolbar
          history={historyCtrl}
          preview={input.preview}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => inspectorOpen.update((v) => !v)} />;
      }
      if (id === DIFF_PREVIEW_TAB) {
        const s = () => changesState();
        return <ChangeDiffToolbar
          layout={() => s()?.diffLayout() ?? "unified"}
          onLayout={(next) => s()?.diffLayout.set(next)}
          canOpenSource={() => !!s()?.openablePath()}
          onOpenSource={() => s()?.openSelected()}
          preview
          onPin={() => pinTab(id)} />;
      }
      const pinnedDiff = parsePinnedDiffTab(id);
      if (pinnedDiff) {
        const s = () => changesState();
        return <ChangeDiffToolbar
          layout={() => s()?.diffLayout() ?? "unified"}
          onLayout={(next) => s()?.diffLayout.set(next)}
          canOpenSource={() => true}
          onOpenSource={() => { openRepoFileInFiles(input.workspace, pinnedDiff.path, pinnedDiff.repoRoot); }} />;
      }
      if (id === COMMIT_PREVIEW_TAB) {
        const h = () => historyCtrl();
        return <CommitDetailToolbar
          layout={commitDiffLayout}
          onLayout={(next) => commitDiffLayout.set(next)}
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
          layout={commitDiffLayout}
          onLayout={(next) => commitDiffLayout.set(next)}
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
          onCloseInspector={() => inspectorOpen.set(false)}
          onInspectFileDiff={() => openCommitDiffPreview()} />;
      }
      if (id === DIFF_PREVIEW_TAB) {
        return <LiveChangeDiffPane changes={changesState} />;
      }
      const pinnedDiff = parsePinnedDiffTab(id);
      if (pinnedDiff) {
        return <PinnedChangeDiffPane git={input.git}
          repoRoot={pinnedDiff.repoRoot} path={pinnedDiff.path}
          layout={() => changesState()?.diffLayout() ?? "unified"}
          refreshTick={() => gitCtx?.refreshTick() ?? 0} />;
      }
      if (id === COMMIT_PREVIEW_TAB) {
        return <LiveCommitDetailPane history={historyCtrl} layout={commitDiffLayout} />;
      }
      const pinnedCommit = parsePinnedCommitTab(id);
      if (pinnedCommit) {
        return <PinnedCommitDetailPane git={input.git}
          repoRoot={pinnedCommit.repoRoot} oid={pinnedCommit.oid} path={pinnedCommit.path}
          layout={commitDiffLayout} />;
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
          meta: `${gitScopeLabel(item)} · ${changesState()?.diffLayout() === "split" ? "Split" : "Unified"}`,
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
          meta: commitDiffLayout() === "split" ? "Split" : "Unified",
        };
      }
      const pinned = parsePinnedCommitTab(activeId);
      return pinned
        ? { label: pinned.path ? `${pinned.oid.slice(0, 7)} · ${pinned.path}` : pinned.oid.slice(0, 7), meta: "Commit · Pinned" }
        : null;
    }
    return null;
  }

  function Host(hostProps: { active: () => boolean }) {
    if (!gitCtx || !input.git) return null;
    return <If when={hostProps.active()}>
      <Each of={gitCtx.session() ? [gitCtx.session()!] : []} key={(entry) => `${entry.group}\0${entry.root}`}>
        {(entry) => <GitSessionBinder
          workspace={input.workspace}
          git={input.git!}
          session={entry()}
          preview={input.preview}
          notify={input.notify}
          refreshTick={gitCtx.refreshTick}
          rescan={gitCtx.rescan}
          onCommitChosen={() => inspectorOpen.set(true)}
          changesOut={changesState}
          historyOut={historyCtrl} />}
      </Each>
    </If>;
  }

  function renderChangesSidebar() {
    if (!gitCtx) {
      return <View class="flex-1 items-center justify-center px-4">
        <Type role="body" tone="muted-foreground" class="text-center">Git is unavailable in preview.</Type>
      </View>;
    }
    return <ChangesSidebar workspace={input.workspace} gitCtx={gitCtx} changes={changesState} preview={input.preview}
      onSelectChange={() => openDiffPreview()}
      onOpenSource={(path) => {
        const root = changesState()?.status()?.root ?? gitCtx.selected();
        if (!openChangeInFiles(input.workspace, path, root) && root) {
          openRepoFileInFiles(input.workspace, path, root);
        }
      }} />;
  }

  function renderHistorySidebar() {
    if (!gitCtx) return null;
    return <HistorySidebar workspace={input.workspace} gitCtx={gitCtx} history={historyCtrl} preview={input.preview}
      onOpenHistoryTab={openHistoryTab} />;
  }

  return {
    gitCtx,
    changesState,
    historyCtrl,
    customTab,
    statusFor,
    Host,
    renderChangesSidebar,
    renderHistorySidebar,
    openHistoryTab,
    openDiffPreview,
    openCommitDiffPreview,
    hasGitChanges: () => (changesState()?.changes().length ?? 0) > 0,
    refreshChanges: () => changesState()?.refresh(),
    refreshHistory: () => historyCtrl()?.data.refresh(),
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
