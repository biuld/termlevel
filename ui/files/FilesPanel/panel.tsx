import { batch, cleanup, computed, effect, signal, untracked, View, type Signal } from "nsh";
import type { EditorPanelMode } from "../../workspace/workspace-snapshot";
import { IconButton } from "../../shared/controls";
import { createTrailingDebounce } from "../../shared/async";
import { pathDirname } from "../../shared/format";
import type { VirtualTreeRef } from "../../shared/VirtualTree";
import type { AsyncWatchHandle } from "../../shared/watch";
import { watchGitHunks } from "../git";
import { createPanelGitLens } from "../git";
import { createEditorNavigation, OutlineSidebar } from "../navigation";
import { createPendingAnchorTracker, openGroupMarkdownFileLink } from "../preview";
import { isMarker } from "../tree";
import { startOpenFileWatch } from "../watch";
import {
  cloneTabId, createBufferStore, createEditorFind, createEditorLeaveGuard,
  EditorDock, EditorStatusBar, isVirtualTab, jumpEditorToLine, previewTabId,
} from "../editor";
import { createWorkspaceGitBridge } from "../workspace";
import { createDirectoryTreeController } from "./directory-tree";
import { buildFilesEditorTarget } from "./editor-commands";
import { EditorSidebar } from "./EditorSidebar";
import { FilesPanelDialogs } from "./FilesPanelDialogs";
import type { FilesPanelProps } from "./index";
import { createFilesPanelActions } from "./panel-actions";
import { createPanelLayoutHelpers } from "./panel-scroll";
import { createEditorTabOrder } from "./tab-order";
import { createTreeRevealController } from "./tree-reveal";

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
  let dirTree: ReturnType<typeof createDirectoryTreeController> | null = null;
  const buffers = createBufferStore({
    scopeKey,
    openTabs: () => props.openTabs.filter((id) => !isVirtualTab(id)),
    activePath: tabOrder.activeFilePath,
    visible: isVisible,
    reveal: () => props.reveal?.kind === "dir" ? null : props.reveal,
    onRevealed: props.onRevealed,
    notify: props.notify,
    isDeleted: (path) => !!dirTree?.gitMarks().files.get(path)?.deleted,
    initialPreviewMode: (path) => props.previewModes?.[path],
    onPreviewModeChange: props.onPreviewModeChange,
    autoSave: props.workspace ? () => props.workspace!.settings.editorAutoSave() : undefined,
    trimTrailingWhitespace: props.workspace ? () => props.workspace!.settings.editorTrimTrailingWhitespace() : undefined,
    io: () => ({
      read: (path) => props.transport ? props.transport.read(props.root, path) : Promise.reject(new Error("Files are unavailable.")),
      save: (path, value, modifiedMs, bytes) => props.transport
        ? props.transport.save(props.root, path, value, modifiedMs, bytes)
        : Promise.reject(new Error("Files are unavailable.")),
      readRange: props.transport?.readRange
        ? (path, offset, maxBytes) => props.transport!.readRange!(props.root, path, offset, maxBytes)
        : undefined,
      previewUrl: props.transport?.previewUrl
        ? (path) => props.transport!.previewUrl!(props.root, path)
        : undefined,
    }),
  });

  let fileWatch: AsyncWatchHandle | null = null;
  let gitBridge: ReturnType<typeof createWorkspaceGitBridge> | null = null;
  const debouncedWatchGit = createTrailingDebounce(150, () => {
    if (gitBridge && (gitBridge.changesState() || gitBridge.historyCtrl())) gitBridge.notifyFilesChanged();
    else dirTree?.refreshGitStatus();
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
      fileHasGitChange: (path) => !!dirTree?.gitMarks().files.has(path),
      gitRepoPrefix: () => dirTree?.gitMarks().prefix ?? null,
      gitRepoRoot: () => dirTree?.gitMarks().repoRoot ?? null,
    })
    : null;

  const treeCtrl = createDirectoryTreeController({
    scopeKey,
    root: () => props.root,
    expanded: () => props.expanded,
    showHidden: () => props.showHidden,
    openTabs: () => props.openTabs,
    transport: () => props.transport,
    git: () => props.git,
    watchActive: () => isVisible() && (props.treeOpen || props.openTabs.length > 0 || mode() !== "files"),
    gitPaused: () => !isVisible() || (!!gitBridge && (!!gitBridge.changesState() || !!gitBridge.historyCtrl())),
    liveRepoStatus: () => gitBridge?.liveRepoStatus() ?? null,
    onRefreshExternalGit: debouncedWatchGit.trigger,
    onInvalidateDirectories: (directories) => { if (!props.transport?.fileWatchOpen) buffers.invalidateDirectories(directories); },
    onInvalidatePreviewMedia: buffers.bumpPreviewRevision,
    onInvalidateAllBuffers: buffers.invalidateAll,
    onCloseTab: props.onCloseTab,
    onScopeSwitched: () => {},
  });
  dirTree = treeCtrl;

  const treeReveal = createTreeRevealController({
    scopeKey,
    autoFocus: () => props.autoFocus ?? props.workspace?.settings.autoFocusActiveFile() ?? true,
    treeVisible: () => isVisible() && props.treeOpen && mode() === "files" && !!props.transport && !treeCtrl.rootError(),
    activeFilePath: tabOrder.activeFilePath,
    revealNonce: tabOrder.fileRevealNonce,
    expanded: () => props.expanded,
    showHidden: () => props.showHidden,
    tree: treeCtrl.tree,
    hasListing: treeCtrl.hasListing,
    treeRef,
    onShowTree: () => {
      if (!props.treeOpen) props.onTreeOpen(true);
      if (mode() !== "files") props.onPanelMode?.("files");
    },
    onExpanded: props.onExpanded,
    onShowHidden: props.onShowHidden,
    onLoadDirectory: treeCtrl.ensureDirectory,
  });

  let consumedDirReveal = 0;
  effect(() => {
    const req = props.reveal;
    if (!req || req.kind !== "dir" || req.nonce === consumedDirReveal) return;
    consumedDirReveal = req.nonce;
    untracked(() => {
      treeReveal.revealManual(req.path);
      props.onRevealed?.();
    });
  });

  const selectedGit = computed(() => tabOrder.activeFilePath() ? treeCtrl.gitMarks().files.get(tabOrder.activeFilePath()!) : undefined);

  let localLastMode: EditorPanelMode | null = null;
  effect(() => {
    const scope = sessionScope();
    const currentMode = mode();
    untracked(() => {
      const previousMode = session ? session.lastPanelMode(scope) : localLastMode;
      if (currentMode === "history" && previousMode !== "history" && props.git && gitBridge) {
        gitBridge.openHistoryTab();
      }
      if (session) session.setLastPanelMode(scope, currentMode);
      else localLastMode = currentMode;
    });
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
    root: () => props.root,
    entry: activeEntry,
    mark: () => selectedGit(),
    prefix: () => treeCtrl.gitMarks().prefix,
  });

  const gitLens = createPanelGitLens({
    settings: props.workspace?.settings,
    git: () => props.git,
    fileSymbols: () => props.fileSymbols,
    root: () => props.root,
    repoRoot: () => treeCtrl.gitMarks().repoRoot ?? null,
    repoPrefix: () => treeCtrl.gitMarks().prefix,
    activeEntry,
    gitMarkFor: (path) => treeCtrl.gitMarks().files.get(path),
    openVirtualTab: props.workspace ? tabOrder.openVirtualTab : undefined,
    notify: props.notify,
  });

  const nav = createEditorNavigation({
    root: () => props.root,
    fileSymbols: () => props.fileSymbols,
    searchSymbols: () => props.searchSymbols,
    activeEntry,
    onJumpToLocation: (loc) => {
      if (loc.path === tabOrder.activeFilePath()) {
        const entry = activeEntry();
        if (entry) {
          if (entry.previewMode()) entry.previewMode.set(false);
          jumpEditorToLine(entry, loc.line, loc.column);
        }
      } else if (props.workspace && props.groupId) {
        props.workspace.revealFileInGroup(props.groupId, loc.path, loc.line, loc.column);
      } else {
        tabOrder.clearActiveVirtual();
        props.onOpenTab(loc.path);
      }
    },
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
        const hasActiveGitBridge = !!gitBridge && (!!gitBridge.changesState() || !!gitBridge.historyCtrl());
        treeCtrl.refresh({ refreshGit: !hasActiveGitBridge });
        if (hasActiveGitBridge) gitBridge!.refreshAll();
      },
    }));
    cleanup(unregister);
  });

  function choose(id: string) {
    if (!id || isMarker(id)) return;
    const item = treeCtrl.tree().entries.get(id);
    if (!item || item.kind === "directory") return;
    treeReveal.noteChosenInTree(id);
    tabOrder.clearActiveVirtual();
    props.onOpenTab(id);
  }

  const locateActiveFile = () => {
    const path = tabOrder.activeFilePath();
    if (path) treeReveal.revealManual(path);
  };

  const revealInFiles = (path: string) => {
    if (!path || isVirtualTab(path)) return;
    batch(() => {
      tabOrder.clearActiveVirtual();
      if (tabOrder.activeFilePath() !== path) props.onSelectTab(path);
      treeReveal.revealManual(path);
    });
  };

  const {
    isRemote, openWithDefaultApp, revealInFinder, copyPath, copyRelativePath,
    uploadFiles, uploadDropped, downloadPath, fileOps, menu, confirmMoveToTrash,
  } = createFilesPanelActions({
    root: () => props.root,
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
  });

  const defaultNewTargetDir = () => {
    const active = tabOrder.activeFilePath();
    return active ? pathDirname(active) : "";
  };

  return <View testID="files-panel" class="h-full min-h-0 flex-col">
    <View class="min-h-0 flex-1 flex-row">
      <If when={isVisible() && props.treeOpen}>
        <EditorSidebar
          width={layoutHelpers.treeWidth()}
          mode={mode()}
          hasModeSwitcher={!!props.onPanelMode}
          hasTransport={!!props.transport}
          hasGit={!!props.git}
          hasGitBridge={!!gitBridge}
          rootPath={props.root}
          rootError={treeCtrl.rootError()}
          expanded={props.expanded}
          activeFilePath={tabOrder.activeFilePath()}
          tree={treeCtrl.tree}
          gitMarks={treeCtrl.gitMarks()}
          ignoredPaths={treeCtrl.ignoredPaths()}
          hasGitChanges={treeCtrl.gitMarks().files.size > 0 || !!gitBridge?.hasGitChanges()}
          onHide={() => props.onTreeOpen(false)}
          onSelectMode={(next) => { props.onPanelMode?.(next); if (next === "history" && props.git && gitBridge) gitBridge.openHistoryTab(); }}
          onLocateActiveFile={locateActiveFile}
          onCollapseAll={() => {
            treeReveal.cancelPending();
            props.onExpanded([]);
          }}
          onNewFile={props.transport?.createFile ? () => fileOps.open({ kind: "new-file", target: defaultNewTargetDir(), isDir: false }) : undefined}
          onNewFolder={props.transport?.createDir ? () => fileOps.open({ kind: "new-folder", target: defaultNewTargetDir(), isDir: true }) : undefined}
          onUploadFiles={isRemote() ? () => uploadFiles(defaultNewTargetDir()) : undefined}
          onDropUpload={isRemote() ? uploadDropped : undefined}
          onTreeRef={(ref) => treeRef.set(ref)}
          onExpanded={(paths) => {
            treeReveal.cancelPending();
            props.onExpanded(paths);
          }}
          onLoadDirectory={treeCtrl.ensureDirectory}
          onChooseFile={choose}
          onContextMenu={menu}
          renderChanges={() => gitBridge?.renderChangesSidebar()}
          renderHistory={() => gitBridge?.renderHistorySidebar()}
          renderOutline={() => <OutlineSidebar
            activeFilePath={tabOrder.activeFilePath}
            isVirtualTab={() => !!tabOrder.activeTabId() && isVirtualTab(tabOrder.activeTabId()!)}
            currentLine={() => activeEntry()?.cursor().line ?? 0}
            symbols={nav.activeSymbols}
            loading={nav.activeSymbolsLoading}
            onSelect={(sym, anchor) => {
              const path = tabOrder.activeFilePath();
              const entry = activeEntry();
              if (!path) return;
              if (anchor && entry?.previewMode()) {
                pendingAnchors.set(path, anchor);
                return;
              }
              nav.jumpWithHistory({ path, line: sym.line, column: 1 });
            }} />}
          onBeginResize={layoutHelpers.beginResize}
          onMoveResize={layoutHelpers.moveResize}
          onEndResize={layoutHelpers.endResize} />
      </If>

      <View class="h-full min-h-0 min-w-0 flex-1 flex-col">
        <EditorDock
          scopeKey={scopeKey}
          visible={isVisible}
          initialLayout={props.dockLayout}
          onLayoutPersist={props.onDockLayoutChange}
          openTabs={tabOrder.allOpenTabs}
          activePath={tabOrder.activeTabId}
          pinnedTabs={session ? () => session.pinnedTabsFor(sessionScope()) : undefined}
          onTogglePinTab={session ? (id) => session.togglePinnedTab(sessionScope(), id) : undefined}
          buffers={buffers}
          find={find}
          editorPrefs={layoutHelpers.editorPrefs}
          gitLensFor={gitLens.paneAdapter}
          navigationFor={nav.paneAdapter}
          onRevealDirectory={(dirPath) => {
            if (dirPath && props.workspace && props.groupId) props.workspace.revealDirectoryInGroup(props.groupId, dirPath);
            else if (dirPath) treeReveal.revealManual(dirPath);
          }}
          onGoToLine={() => goToLineOpen.set(true)}
          testPrefix="files"
          editorTestID="files-editor"
          emptyText={mode() === "changes"
            ? (props.git ? "Select a changed file to inspect its diff." : "Git is unavailable in preview.")
            : mode() === "history"
              ? (props.git ? "Select a commit to inspect its details." : "Git is unavailable in preview.")
              : (props.transport ? "Select a file to edit it." : "Files are unavailable in preview.")}
          customTab={gitBridge?.customTab}
          leadingButton={() => !props.treeOpen
            ? <IconButton icon="sidebar" label="Show sidebar" testID="files-toggle-tree" expanded={false} tooltipPlacement="bottom" onPress={() => props.onTreeOpen(true)} />
            : null}
          onSelectTab={tabOrder.selectTab}
          onOpenTab={(path) => { tabOrder.clearActiveVirtual(); props.onOpenTab(path); }}
          onOpenSidePreview={(path) => { tabOrder.openVirtualTab(previewTabId(path), false); }}
          onOpenSplitClone={(path) => { tabOrder.openVirtualTab(cloneTabId(path), false); }}
          linkSchemes={props.workspace ? () => props.workspace!.linkSchemes() : undefined}
          pendingAnchors={pendingAnchors}
          onLinkNotice={props.notify}
          onOpenMarkdownFileLink={(request) => openGroupMarkdownFileLink({
            request, root: props.root, transport: props.transport, buffers, anchors: pendingAnchors, notify: props.notify,
            openTab: (path) => { tabOrder.clearActiveVirtual(); props.onOpenTab(path); },
            revealFile: props.workspace && props.groupId
              ? (path, line, col) => props.workspace!.revealFileInGroup(props.groupId!, path, line, col)
              : undefined,
            revealDirectory: (path) => {
              if (path && props.workspace && props.groupId) props.workspace.revealDirectoryInGroup(props.groupId, path);
              else if (path) treeReveal.revealManual(path);
              else if (!props.treeOpen) props.onTreeOpen(true);
            },
            setPreviewMode: props.onPreviewModeChange,
            openStandaloneFile: props.workspace
              ? (path, line, col, preview) => {
                if (preview) props.workspace!.setStandalonePreviewMode(path, true);
                return props.workspace!.openEditorFile(path, line, col);
              }
              : undefined,
          })}
          onReorderTabs={tabOrder.reorderTabs}
          onRequestCloseTab={guard.requestCloseTab}
          onRequestCloseTabs={guard.requestCloseTabs}
          onOpenWithDefaultApp={props.transport && !isRemote() ? openWithDefaultApp : undefined}
          onRevealInFiles={props.transport ? revealInFiles : undefined}
          onRevealInFinder={props.transport && !isRemote() ? revealInFinder : undefined}
          onDownload={props.transport && isRemote() ? (path) => downloadPath(path, false) : undefined}
          onCopyPath={props.transport ? copyPath : undefined}
          onCopyRelativePath={props.transport ? copyRelativePath : undefined}
          getPreviewScroll={layoutHelpers.getPreviewScroll}
          onPreviewScrollChange={layoutHelpers.setPreviewScroll}
          getEditorScroll={layoutHelpers.getEditorScroll}
          onEditorScrollChange={layoutHelpers.setEditorScroll} />
        <EditorStatusBar path={tabOrder.activeFilePath} entry={activeEntry} settings={props.workspace?.settings} git={selectedGit}
          blame={gitLens.statusBlame} onBlamePress={gitLens.onStatusBlamePress}
          onGoToLine={() => goToLineOpen.set(true)}
          custom={() => gitBridge?.statusFor(tabOrder.activeTabId()) ?? null} />
      </View>
    </View>
    <FilesPanelDialogs
      buffers={buffers}
      activeEntry={activeEntry}
      activeFilePath={tabOrder.activeFilePath}
      pendingAnchors={pendingAnchors}
      guard={guard}
      confirmTrash={confirmTrash}
      trashPath={trashPath}
      onConfirmTrash={confirmMoveToTrash}
      fileOps={fileOps}
      goToLineOpen={goToLineOpen}
      nav={nav}
      commitPopover={gitLens.popover}
      onDismissCommitPopover={gitLens.dismissPopover} />
  </View>;
}
