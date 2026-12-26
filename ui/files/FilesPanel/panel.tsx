import { cleanup, computed, effect, signal, View, type Signal } from "nsh";
import type { EditorPanelMode } from "../../workspace/workspace-snapshot";
import { IconButton } from "../../shared/controls";
import { createTrailingDebounce } from "../../shared/async";
import { pathDirname } from "../../shared/format";
import type { VirtualTreeRef } from "../../shared/VirtualTree";
import type { AsyncWatchHandle } from "../../shared/watch";
import { watchGitHunks } from "../git";
import { createPanelGitLens } from "../git";
import { createEditorNavigation } from "../navigation";
import { createPendingAnchorTracker } from "../preview";
import { isMarker } from "../tree";
import { startOpenFileWatch } from "../watch";
import {
  cloneTabId, createBufferStore, createEditorFind, createEditorLeaveGuard,
  EditorDock, EditorStatusBar, isBufferTab, isVirtualTab, jumpEditorToLine,
  parseWorktreeFileTab, previewTabId, wtFileTabId,
} from "../editor";
import { createWorkspaceGitBridge, StatusBranchWidget } from "../workspace";
import { WorktreeContextBar } from "../worktrees";
import { createDirectoryTreeController } from "./directory-tree";
import { buildFilesEditorTarget } from "./editor-commands";
import { EditorSidebar } from "./EditorSidebar";
import { FilesPanelDialogs } from "./FilesPanelDialogs";
import type { FilesPanelProps } from "./index";
import { createFilesPanelActions } from "./panel-actions";
import { createPanelLayoutHelpers, wirePanelRevealAndModeSync } from "./panel-scroll";
import { createEditorTabOrder } from "./tab-order";
import { createTreeRevealController } from "./tree-reveal";
import { createPanelLocationJumper, createPanelMarkdownLinkHandler, createPanelWorktreeWiring } from "./worktree-wiring";

export function FilesPanel(props: FilesPanelProps) {
  const confirmTrash = signal(false);
  const trashPath = signal<string | null>(null);
  const goToLineOpen = signal(false);
  const treeRef = signal<VirtualTreeRef | null>(null);
  const session = props.session ?? props.workspace?.session;
  const sessionScope = () => props.groupId ?? props.root;
  const layoutHelpers = createPanelLayoutHelpers({ session, workspace: props.workspace, scope: sessionScope });

  const isVisible = () => props.visible !== false;
  const mode = (): EditorPanelMode => props.panelMode ?? "files";
  const tabOrder = createEditorTabOrder({
    scopeKey: sessionScope,
    loadScope: session ? (scope) => session.tabOrderFor(scope) : undefined,
    saveScope: session ? (scope, state) => session.setTabOrder(scope, state) : undefined,
    realTabs: () => props.openTabs,
    selectedReal: () => props.selected,
    revealNonce: () => props.reveal?.kind === "dir" ? undefined : props.reveal?.nonce,
    onSelectReal: (path) => props.onSelectTab(path),
    onCloseReal: (path) => {
      session?.pushClosedTab(sessionScope(), path);
      tabOrder.closeTab(previewTabId(path));
      tabOrder.closeTab(cloneTabId(path));
      props.onCloseTab(path);
    },
    onReorderReal: props.onReorderTabs,
  });

  const scopeKey = () => `${props.groupId ?? ""}\0${props.root}`;
  const wt = createPanelWorktreeWiring({
    session,
    scope: sessionScope,
    groupRoot: () => props.root,
    git: () => props.git,
    preview: () => !!props.preview,
    visible: isVisible,
    persistedExpanded: () => props.expanded,
    onPersistedExpanded: props.onExpanded,
  });
  const treeScopeKey = () => `${props.groupId ?? ""}\0${wt.effectiveRoot()}`;
  let treeRevealRef: ReturnType<typeof createTreeRevealController> | null = null;
  let gitBridge: ReturnType<typeof createWorkspaceGitBridge> | null = null;
  const { wtReveal, triggerWorktreeReveal, locateActiveFile, revealInFiles } = wirePanelRevealAndModeSync({
    session,
    scope: sessionScope,
    mode,
    hasGit: () => !!props.git && !!gitBridge,
    onOpenHistoryTab: () => gitBridge?.openHistoryTab(),
    reveal: () => props.reveal,
    onRevealed: props.onRevealed,
    revealManual: (path) => treeRevealRef?.revealManual(path),
    activeTreeFilePath: wt.activeTreeFilePath,
    activeFilePath: tabOrder.activeFilePath,
    setActiveWorktree: wt.setActiveWorktree,
    openVirtualTab: tabOrder.openVirtualTab,
    clearActiveVirtual: tabOrder.clearActiveVirtual,
    onSelectTab: props.onSelectTab,
  });

  let dirTree: ReturnType<typeof createDirectoryTreeController> | null = null;
  const buffers = createBufferStore({
    scopeKey,
    openTabs: () => tabOrder.allOpenTabs().filter(isBufferTab),
    activePath: tabOrder.activeFilePath,
    visible: isVisible,
    reveal: () => wtReveal() ?? (props.reveal?.kind === "dir" ? null : props.reveal),
    onRevealed: () => {
      if (wtReveal()) wtReveal.set(null);
      else props.onRevealed?.();
    },
    notify: props.notify,
    isDeleted: (path) => {
      const parsed = parseWorktreeFileTab(path);
      if (parsed) return false;
      return !!dirTree?.gitMarks().files.get(path)?.deleted;
    },
    initialPreviewMode: (path) => props.previewModes?.[path],
    onPreviewModeChange: props.onPreviewModeChange,
    autoSave: props.workspace ? () => props.workspace!.settings.editorAutoSave() : undefined,
    trimTrailingWhitespace: props.workspace ? () => props.workspace!.settings.editorTrimTrailingWhitespace() : undefined,
    io: () => wt.createBufferIO(() => props.transport),
  });

  let fileWatch: AsyncWatchHandle | null = null;
  const debouncedWatchGit = createTrailingDebounce(150, () => {
    if (gitBridge?.ownsLiveStatus()) {
      gitBridge.notifyFilesChanged();
    } else {
      dirTree?.refreshGitStatus();
      gitBridge?.notifyFilesChanged();
    }
  });
  cleanup(debouncedWatchGit.cancel);

  effect(() => {
    const transport = props.transport;
    if (!transport) return;
    const handle = startOpenFileWatch({
      transport,
      root: () => props.root,
      paths: () => props.openTabs.filter((id) => !isVirtualTab(id)),
      active: isVisible,
      onReady: (paths) => buffers.invalidatePaths(paths),
      onChanged: (paths) => {
        buffers.invalidatePaths(paths);
        debouncedWatchGit.trigger();
      },
    });
    fileWatch = handle;
    cleanup(() => {
      if (fileWatch === handle) fileWatch = null;
      handle.stop();
    });
  });

  const activeEntry = computed(() => buffers.entry(tabOrder.activeFilePath()));
  const find = createEditorFind();
  const pendingAnchors = createPendingAnchorTracker();

  gitBridge = props.workspace
    ? createWorkspaceGitBridge({
      workspace: props.workspace,
      scope: sessionScope,
      visible: isVisible,
      git: props.git,
      preview: !!props.preview,
      notify: props.notify,
      mode,
      virtualTabs: tabOrder.virtualTabs,
      activeTabId: tabOrder.activeTabId,
      openVirtualTab: tabOrder.openVirtualTab,
      fileHasGitChange: (path) => {
        const parsed = parseWorktreeFileTab(path);
        return parsed ? true : !!dirTree?.gitMarks().files.has(path);
      },
      gitRepoPrefix: () => dirTree?.gitMarks().prefix ?? null,
      gitRepoRoot: () => dirTree?.gitMarks().repoRoot ?? null,
      groupRoot: () => props.root,
      activeWorktreeRoot: wt.activeWorktree,
      onClearWorktree: () => wt.setActiveWorktree(null),
      worktreeOverview: wt.overview,
      openWorktreeFile: (wtRoot, relPath, line) => {
        const id = wtFileTabId(wtRoot, relPath);
        tabOrder.openVirtualTab(id, true);
        triggerWorktreeReveal(id, line);
      },
      onGitMutated: (_repoRoot, repoPaths) => {
        if (repoPaths?.length) {
          const prefix = dirTree?.gitMarks().prefix ?? "";
          const mapped = repoPaths
            .filter((p) => !prefix || p === prefix || p.startsWith(`${prefix}/`))
            .map((p) => (prefix && p.startsWith(`${prefix}/`) ? p.slice(prefix.length + 1) : p));
          if (mapped.length) buffers.invalidatePaths(mapped);
        }
        wt.refreshWorktrees();
        dirTree?.refresh({ refreshGit: !gitBridge?.ownsLiveStatus() });
      },
    })
    : null;

  const treeCtrl = createDirectoryTreeController({
    scopeKey: treeScopeKey,
    root: wt.effectiveRoot,
    expanded: wt.treeExpanded,
    showHidden: () => props.showHidden,
    openTabs: () => props.openTabs,
    transport: () => props.transport,
    git: () => props.git,
    watchActive: () => isVisible() && (props.treeOpen || props.openTabs.length > 0 || mode() !== "files"),
    gitPaused: () => !isVisible() || !!gitBridge?.ownsLiveStatus(),
    liveRepoStatus: () => gitBridge?.liveRepoStatus() ?? null,
    onRefreshExternalGit: debouncedWatchGit.trigger,
    onInvalidateDirectories: (directories) =>
      wt.invalidateWatchedDirectories(directories, tabOrder.allOpenTabs(), buffers, !!props.transport?.fileWatchOpen),
    onInvalidatePreviewMedia: buffers.bumpPreviewRevision,
    onInvalidateAllBuffers: buffers.invalidateAll,
    onCloseTab: props.onCloseTab,
    onScopeSwitched: () => {},
  });
  dirTree = treeCtrl;

  const treeReveal = createTreeRevealController({
    scopeKey: treeScopeKey,
    autoFocus: () => props.autoFocus ?? props.workspace?.settings.autoFocusActiveFile() ?? true,
    treeVisible: () => isVisible() && props.treeOpen && mode() === "files" && !!props.transport && !treeCtrl.rootError(),
    activeFilePath: () => wt.activeTreeFilePath(tabOrder.activeFilePath()),
    revealNonce: tabOrder.fileRevealNonce,
    expanded: wt.treeExpanded,
    showHidden: () => props.showHidden,
    tree: treeCtrl.tree,
    hasListing: treeCtrl.hasListing,
    treeRef,
    onShowTree: () => {
      if (!props.treeOpen) props.onTreeOpen(true);
      if (mode() !== "files") props.onPanelMode?.("files");
    },
    onExpanded: wt.setTreeExpanded,
    onShowHidden: props.onShowHidden,
    onLoadDirectory: treeCtrl.ensureDirectory,
  });
  treeRevealRef = treeReveal;

  const selectedGit = computed(() => {
    const active = wt.activeTreeFilePath(tabOrder.activeFilePath());
    return active ? treeCtrl.gitMarks().files.get(active) : undefined;
  });

  const guard = createEditorLeaveGuard({
    buffers,
    groupId: () => props.groupId,
    active: isVisible,
    unsavedSignal: props.filesUnsaved,
    dirtyPathsSignal: props.filesDirtyPaths,
    onDirtyPathsChange: props.groupId && props.workspace
      ? (paths) => props.workspace!.setGroupDirtyPaths(props.groupId!, paths)
      : undefined,
    leaveSignal: props.filesLeave as Signal<{ id?: string; action: "hide" | "close" | "switch" | "quit"; then?: () => void } | null>,
    releaseLeave: props.releaseFiles,
    closeTab: tabOrder.closeTab,
  });

  watchGitHunks({
    diff: props.git ? (root, path, diffMode) => props.git!.diff(root, path, diffMode) : undefined,
    diffContent: props.git?.diffContent ? (root, path, diffMode) => props.git!.diffContent!(root, path, diffMode) : undefined,
    inRepo: () => !!treeCtrl.gitMarks().repoRoot,
    root: wt.effectiveRoot,
    entry: activeEntry,
    mark: () => selectedGit(),
    prefix: () => treeCtrl.gitMarks().prefix,
  });

  const gitLens = createPanelGitLens({
    settings: props.workspace?.settings,
    git: () => props.git,
    fileSymbols: () => props.fileSymbols,
    root: wt.effectiveRoot,
    repoRoot: () => treeCtrl.gitMarks().repoRoot ?? null,
    repoPrefix: () => treeCtrl.gitMarks().prefix,
    activeEntry,
    gitMarkFor: (path) => {
      const rel = wt.activeTreeFilePath(path);
      return rel ? treeCtrl.gitMarks().files.get(rel) : undefined;
    },
    openVirtualTab: props.workspace ? tabOrder.openVirtualTab : undefined,
    onRevealCommitInHistory: gitBridge ? (oid) => gitBridge!.revealCommitInHistory(oid) : undefined,
    onShowFileHistory: gitBridge
      ? (_repoRoot, gitPath, lineStart, lineEnd) => gitBridge!.openHistoryForPath(gitPath, lineStart, lineEnd)
      : undefined,
    onCompareWithBranch: gitBridge && props.git?.compareFileContent
      ? (repoRoot, gitPath) => gitBridge!.openBranchCompareDialog(repoRoot, gitPath)
      : undefined,
    onOpenFullDiff: gitBridge ? (entryPath, line) => gitBridge!.openDiffForRelativeFile(entryPath, line) : undefined,
    onGitMutated: () => { wt.refreshWorktrees(); treeCtrl.refresh({ refreshGit: !gitBridge?.ownsLiveStatus() }); gitBridge?.refreshAll(); },
    preview: () => !!props.preview,
    notify: props.notify,
  });

  const nav = createEditorNavigation({
    root: wt.effectiveRoot,
    fileSymbols: () => props.fileSymbols,
    searchSymbols: () => props.searchSymbols,
    activeEntry,
    onJumpToLocation: createPanelLocationJumper({
      activeFilePath: tabOrder.activeFilePath,
      activeEntry,
      workspace: props.workspace,
      groupId: props.groupId,
      onClearVirtual: tabOrder.clearActiveVirtual,
      onOpenTab: props.onOpenTab,
      jumpToLine: jumpEditorToLine,
    }),
    notify: props.notify,
  });

  effect(() => {
    if (!isVisible() || !props.registerEditorTarget) return;
    const unregister = props.registerEditorTarget(buildFilesEditorTarget({
      scope: sessionScope,
      session,
      buffers,
      find,
      allTabs: tabOrder.allOpenTabs,
      activeTabId: tabOrder.activeTabId,
      activeFilePath: tabOrder.activeFilePath,
      activeEntry,
      selectTab: tabOrder.selectTab,
      openRealTab: (path) => { tabOrder.clearActiveVirtual(); props.onOpenTab(path); },
      closeTabGuarded: guard.requestCloseTab,
      closeFiles: props.onCloseFiles,
      openGoToLine: () => goToLineOpen.set(true),
      openSymbolOutline: nav.openOutline,
      navigateBack: nav.navigateBack,
      navigateForward: nav.navigateForward,
      openHistorySearch: gitBridge?.openHistorySearch,
      toggleTree: () => props.onTreeOpen(!props.treeOpen),
      refresh: () => {
        debouncedWatchGit.cancel();
        fileWatch?.ensureAlive();
        wt.refreshWorktrees();
        const ownsLive = !!gitBridge?.ownsLiveStatus();
        treeCtrl.refresh({ refreshGit: !ownsLive });
        if (gitBridge?.gitCtx()) gitBridge.refreshAll();
      },
    }));
    cleanup(unregister);
  });

  function choose(id: string) {
    if (!id || isMarker(id)) return;
    const item = treeCtrl.tree().entries.get(id);
    if (!item || item.kind === "directory") return;
    treeReveal.noteChosenInTree(id);
    const targetId = wt.tabIdForTreePath(id);
    if (isVirtualTab(targetId)) tabOrder.openVirtualTab(targetId, true);
    else { tabOrder.clearActiveVirtual(); props.onOpenTab(id); }
  }

  const {
    isRemote, openWithDefaultApp, revealInFinder, copyPath, copyRelativePath,
    uploadFiles, uploadDropped, downloadPath, fileOps, menu, confirmMoveToTrash,
  } = createFilesPanelActions({
    root: wt.effectiveRoot,
    transport: () => props.transport,
    openTabs: () => props.openTabs,
    tree: treeCtrl.tree,
    buffers,
    history: nav.history,
    confirmTrash,
    trashPath,
    notify: props.notify,
    onOpenTab: props.onOpenTab,
    onCloseTab: props.onCloseTab,
    onClosePrefix: props.onClosePrefix,
    onRenamePath: props.onRenamePath,
    onOpenTerminal: props.onOpenTerminal,
    clearActiveVirtual: tabOrder.clearActiveVirtual,
    reloadDirectory: treeCtrl.reloadDirectory,
    onShowGitHistory: props.git && gitBridge
      ? (path) => gitBridge!.openHistoryForRelativePath(path)
      : undefined,
    onCompareWithBranch: props.git?.compareFileContent && gitBridge
      ? (path) => gitBridge!.openBranchCompareForRelativePath(path)
      : undefined,
  });

  const defaultNewTargetDir = () => {
    const active = tabOrder.activeFilePath();
    return active ? pathDirname(active) : "";
  };

  const emptyText = () => mode() === "changes"
    ? (props.git ? "Select a changed file to inspect its diff." : "Git is unavailable in preview.")
    : mode() === "history"
      ? (props.git ? "Select a commit to inspect its details." : "Git is unavailable in preview.")
      : (props.transport ? "Select a file to edit it." : "Files are unavailable in preview.");
  const onRevealDirectory = (dirPath: string) => {
    if (dirPath && !wt.activeWorktree() && props.workspace && props.groupId) props.workspace.revealDirectoryInGroup(props.groupId, dirPath);
    else if (dirPath) treeReveal.revealManual(dirPath);
  };
  const leadingButton = () => !props.treeOpen
    ? <IconButton icon="sidebar" label="Show sidebar" testID="files-toggle-tree" expanded={false} tooltipPlacement="bottom" onPress={() => props.onTreeOpen(true)} />
    : null;

  return <View testID="files-panel" class="h-full min-h-0 flex-col">
    <View class="min-h-0 flex-1 flex-row">
      <If when={isVisible() && props.treeOpen}>
        <EditorSidebar
          width={layoutHelpers.treeWidth()} mode={mode()} hasModeSwitcher={!!props.onPanelMode}
          hasTransport={!!props.transport} hasGit={!!props.git} hasGitBridge={!!gitBridge}
          rootPath={wt.effectiveRoot()} rootError={treeCtrl.rootError()} expanded={wt.treeExpanded()}
          activeFilePath={wt.activeTreeFilePath(tabOrder.activeFilePath())}
          tree={treeCtrl.tree} gitMarks={treeCtrl.gitMarks()} ignoredPaths={treeCtrl.ignoredPaths()}
          hasGitChanges={treeCtrl.gitMarks().files.size > 0 || !!gitBridge?.hasGitChanges()}
          onHide={() => props.onTreeOpen(false)}
          onSelectMode={(next) => { props.onPanelMode?.(next); if (next === "history" && props.git && gitBridge) gitBridge.openHistoryTab(); }}
          onLocateActiveFile={locateActiveFile}
          onCollapseAll={() => { treeReveal.cancelPending(); wt.setTreeExpanded([]); }}
          onNewFile={props.transport?.createFile ? () => fileOps.open({ kind: "new-file", target: defaultNewTargetDir(), isDir: false }) : undefined}
          onNewFolder={props.transport?.createDir ? () => fileOps.open({ kind: "new-folder", target: defaultNewTargetDir(), isDir: true }) : undefined}
          onUploadFiles={isRemote() ? () => uploadFiles(defaultNewTargetDir()) : undefined}
          onDropUpload={isRemote() ? uploadDropped : undefined}
          onTreeRef={(ref) => treeRef.set(ref)}
          onExpanded={(paths) => { treeReveal.cancelPending(); wt.setTreeExpanded(paths); }}
          onLoadDirectory={treeCtrl.ensureDirectory} onChooseFile={choose} onContextMenu={menu}
          renderWorktreeBar={() => wt.showWorktreeBar() ? <WorktreeContextBar
            workspace={props.workspace} groupId={props.groupId} groupRoot={props.root}
            activeWorktree={wt.activeWorktree} overview={wt.overview} git={props.git} preview={props.preview}
            onSelectWorktree={wt.setActiveWorktree} onRefresh={wt.refreshWorktrees} onOpenTerminal={props.onOpenTerminal} /> : null}
          renderChanges={() => gitBridge?.renderChangesSidebar()}
          renderHistory={() => gitBridge?.renderHistorySidebar()}
          onBeginResize={layoutHelpers.beginResize} onMoveResize={layoutHelpers.moveResize} onEndResize={layoutHelpers.endResize} />
      </If>

      <View class="h-full min-h-0 min-w-0 flex-1 flex-col">
        <EditorDock
          scopeKey={scopeKey} visible={isVisible} initialLayout={props.dockLayout} onLayoutPersist={props.onDockLayoutChange}
          openTabs={tabOrder.allOpenTabs} activePath={tabOrder.activeTabId}
          pinnedTabs={session ? () => session.pinnedTabsFor(sessionScope()) : undefined}
          onTogglePinTab={session ? (id) => session.togglePinnedTab(sessionScope(), id) : undefined}
          buffers={buffers} find={find} editorPrefs={layoutHelpers.editorPrefs}
          gitLensFor={gitLens.paneAdapter} navigationFor={nav.paneAdapter}
          onRevealDirectory={onRevealDirectory} onGoToLine={() => goToLineOpen.set(true)}
          testPrefix="files" editorTestID="files-editor" emptyText={emptyText()}
          customTab={gitBridge?.customTab} leadingButton={leadingButton}
          onSelectTab={tabOrder.selectTab}
          onOpenTab={(path) => { tabOrder.clearActiveVirtual(); props.onOpenTab(path); }}
          onOpenSidePreview={(path) => { tabOrder.openVirtualTab(previewTabId(path), false); }}
          onOpenSplitClone={(path) => { tabOrder.openVirtualTab(cloneTabId(path), false); }}
          linkSchemes={props.workspace ? () => props.workspace!.linkSchemes() : undefined}
          pendingAnchors={pendingAnchors} onLinkNotice={props.notify}
          onOpenMarkdownFileLink={createPanelMarkdownLinkHandler({
            root: () => props.root, transport: () => props.transport, buffers, anchors: pendingAnchors,
            notify: props.notify, workspace: props.workspace, groupId: props.groupId,
            treeOpen: () => props.treeOpen, onTreeOpen: props.onTreeOpen,
            onOpenTab: props.onOpenTab, onClearVirtual: tabOrder.clearActiveVirtual,
            onRevealDirectory: (path) => treeReveal.revealManual(path),
            onPreviewModeChange: props.onPreviewModeChange,
          })}
          onReorderTabs={tabOrder.reorderTabs}
          onRequestCloseTab={guard.requestCloseTab} onRequestCloseTabs={guard.requestCloseTabs}
          onOpenWithDefaultApp={props.transport && !isRemote() ? openWithDefaultApp : undefined}
          onRevealInFiles={props.transport ? revealInFiles : undefined}
          onRevealInFinder={props.transport && !isRemote() ? revealInFinder : undefined}
          onDownload={props.transport && isRemote() ? (path) => downloadPath(path, false) : undefined}
          onCopyPath={props.transport ? copyPath : undefined}
          onCopyRelativePath={props.transport ? copyRelativePath : undefined}
          onShowGitHistory={props.git && gitBridge
            ? (path) => gitBridge!.openHistoryForRelativePath(path)
            : undefined}
          onCompareWithBranch={props.git?.compareFileContent && gitBridge
            ? (path) => gitBridge!.openBranchCompareForRelativePath(path)
            : undefined}
          getPreviewScroll={layoutHelpers.getPreviewScroll} onPreviewScrollChange={layoutHelpers.setPreviewScroll}
          getEditorScroll={layoutHelpers.getEditorScroll} onEditorScrollChange={layoutHelpers.setEditorScroll} />
        <EditorStatusBar path={tabOrder.activeFilePath} entry={activeEntry} settings={props.workspace?.settings} git={selectedGit}
          branchSlot={props.git ? () => {
            const live = gitBridge?.liveRepoStatus();
            const marks = treeCtrl.gitMarks();
            return <StatusBranchWidget git={props.git} preview={!!props.preview} notify={props.notify}
              repoRoot={() => live?.root ?? marks.repoRoot ?? null}
              branch={() => live ? (live.branch ?? null) : (marks.branch ?? null)}
              detached={() => live ? live.detached : !!marks.detached}
              ahead={() => live ? live.ahead : (marks.ahead ?? 0)}
              behind={() => live ? live.behind : (marks.behind ?? 0)}
              operation={() => live ? (live.operation ?? null) : (marks.operation ?? null)}
              onMutated={() => { wt.refreshWorktrees(); treeCtrl.refresh({ refreshGit: !gitBridge?.ownsLiveStatus() }); gitBridge?.refreshAll(); }}
              onOpenHistory={gitBridge ? () => { props.onPanelMode?.("history"); gitBridge!.openHistoryTab(); } : undefined} />;
          } : undefined}
          blame={gitLens.statusBlame} onBlamePress={gitLens.onStatusBlamePress}
          onGoToLine={() => goToLineOpen.set(true)}
          custom={() => gitBridge?.statusFor(tabOrder.activeTabId()) ?? null} />
      </View>
    </View>
    <FilesPanelDialogs
      buffers={buffers} activeEntry={activeEntry} activeFilePath={tabOrder.activeFilePath}
      pendingAnchors={pendingAnchors} guard={guard} confirmTrash={confirmTrash} trashPath={trashPath}
      onConfirmTrash={confirmMoveToTrash} fileOps={fileOps} goToLineOpen={goToLineOpen}
      nav={nav} commitPopover={gitLens.popover} onDismissCommitPopover={gitLens.dismissPopover}
      extraDialogs={gitBridge ? () => gitBridge!.renderDialogs() : undefined} />
  </View>;
}
