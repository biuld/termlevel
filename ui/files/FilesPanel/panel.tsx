import { batch, cleanup, Clipboard, computed, effect, signal, untracked, View, type GestureResponderEvent, type Signal } from "nsh";
import type { EditorPanelMode } from "../../workspace/workspace-snapshot";
import type { EditorScrollOffset } from "../../state/session";
import { IconButton } from "../../shared/controls";
import { createTrailingDebounce } from "../../shared/async";
import { errorMessage, pathDirname } from "../../shared/format";
import type { VirtualTreeRef } from "../../shared/VirtualTree";
import type { AsyncWatchHandle } from "../../shared/watch";
import { watchGitHunks } from "../git-hunks";
import { previewKind } from "../FilePreview";
import { isSearchablePreviewKind } from "../preview-find";
import { createPendingAnchorTracker, openGroupMarkdownFileLink } from "../preview-link-nav";
import { isMarker } from "../tree";
import { startOpenFileWatch } from "../watch";
import {
  createBufferStore, createEditorFind, createEditorLeaveGuard,
  EditorDock, EditorStatusBar, GoToLineDialog, HISTORY_TAB, isVirtualTab, jumpEditorToLine, LeaveDialog,
} from "../editor";
import { matchesPathOrPrefix } from "../editor/buffer-store";
import { createWorkspaceGitBridge } from "../workspace/workspace-git";
import { openFilesTreeContextMenu } from "./context-menu";
import { createDirectoryTreeController } from "./directory-tree";
import { EditorSidebar } from "./EditorSidebar";
import { createFileOpController, FileOpDialogs, TrashConfirmDialog } from "./FileOpDialogs";
import type { FilesPanelProps } from "./index";
import { createEditorTabOrder } from "./tab-order";
import { createTreeRevealController } from "./tree-reveal";

export function FilesPanel(props: FilesPanelProps) {
  const confirmTrash = signal(false);
  const trashPath = signal<string | null>(null);
  const goToLineOpen = signal(false);
  const treeRef = signal<VirtualTreeRef | null>(null);
  const localPreviewScrolls = new Map<string, number>();
  const localEditorScrolls = new Map<string, EditorScrollOffset>();
  const session = props.session ?? props.workspace?.session;
  const sessionScope = () => props.groupId ?? props.root;
  const localTreeWidth = signal(260);
  const treeWidth = () => session ? session.treeWidth(sessionScope()) : localTreeWidth();
  const setTreeWidth = (width: number) => {
    if (session) session.setTreeWidth(sessionScope(), width);
    else localTreeWidth.set(width);
  };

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
    onCloseReal: props.onCloseTab,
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
    // Open-file watch owns clean-buffer reloads when available; avoid double reads.
    onInvalidateDirectories: (directories) => {
      if (!props.transport?.fileWatchOpen) buffers.invalidateDirectories(directories);
    },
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
    active: isVisible,
    unsavedSignal: props.filesUnsaved,
    dirtyPathsSignal: props.filesDirtyPaths,
    leaveSignal: props.filesLeave as Signal<{ action: "hide" | "close" | "switch" | "quit"; then?: () => void } | null>,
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

  effect(() => {
    if (!isVisible() || !props.registerEditorTarget) return;
    const unregister = props.registerEditorTarget({
      save: () => {
        const path = tabOrder.activeFilePath();
        if (path) void buffers.save(path);
      },
      find: () => {
        if (tabOrder.activeTabId() === HISTORY_TAB && gitBridge) {
          gitBridge.openHistorySearch();
          return;
        }
        const current = activeEntry();
        if (current && !current.loading() && !current.fileNote() && !current.readOnly()) {
          if (current.previewMode() && !isSearchablePreviewKind(previewKind(current.path))) {
            current.previewMode.set(false);
          }
          find.openWith();
        }
      },
      closeActiveTab: () => {
        const id = tabOrder.activeTabId();
        if (id) guard.requestCloseTab(id);
        else props.onCloseFiles();
      },
      toggleTree: () => props.onTreeOpen(!props.treeOpen),
      refresh: () => {
        debouncedWatchGit.cancel();
        fileWatch?.ensureAlive();
        const hasActiveGitBridge = !!gitBridge && (!!gitBridge.changesState() || !!gitBridge.historyCtrl());
        treeCtrl.refresh({ refreshGit: !hasActiveGitBridge });
        if (hasActiveGitBridge) gitBridge!.refreshAll();
      },
    });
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

  async function run(title: string, action: () => Promise<void>) {
    try {
      await action();
    } catch (error) {
      props.notify("error", title, errorMessage(error, "The action failed."));
    }
  }

  const isRemote = () => !!props.transport?.remote;

  const openWithDefaultApp = (path: string) => {
    if (props.transport && !isRemote()) void run("Could not open file", () => props.transport!.openWithDefaultApp(props.root, path));
  };
  const revealInFinder = (path: string) => {
    if (props.transport && !isRemote()) void run("Could not reveal file", () => props.transport!.reveal(props.root, path));
  };
  const copyPath = (path: string) => {
    if (props.transport) void run("Could not copy path", async () => { await Clipboard.writeText(await props.transport!.absolute(props.root, path)); });
  };

  const closeAffectedTabs = (target: string) => {
    const affected = props.openTabs.filter((id) => matchesPathOrPrefix(id, target));
    for (const id of affected) buffers.discard(id);
    if (props.onClosePrefix) props.onClosePrefix(target);
    else for (const id of affected) props.onCloseTab(id);
  };

  const fileOps = createFileOpController({
    root: () => props.root,
    transport: () => props.transport,
    onCreatedFile: (rel, parent) => {
      treeCtrl.reloadDirectory(parent);
      tabOrder.clearActiveVirtual();
      props.onOpenTab(rel);
    },
    onCreatedDir: (parent) => treeCtrl.reloadDirectory(parent),
    onRenamed: (from, to) => {
      buffers.renamePrefix(from, to);
      if (props.onRenamePath) {
        props.onRenamePath(from, to);
      } else if (props.openTabs.includes(from)) {
        props.onCloseTab(from);
        props.onOpenTab(to);
      }
      treeCtrl.reloadDirectory(pathDirname(from));
      const nextParent = pathDirname(to);
      if (nextParent !== pathDirname(from)) treeCtrl.reloadDirectory(nextParent);
    },
    onDeleted: (path) => {
      closeAffectedTabs(path);
      treeCtrl.reloadDirectory(pathDirname(path));
    },
  });

  function menu(path: string, at?: { x: number; y: number }) {
    if (!props.transport) return;
    openFilesTreeContextMenu({
      path, at, root: props.root, transport: props.transport, item: treeCtrl.tree().entries.get(path),
      fileOps, onRevealInFinder: revealInFinder, onOpenWithDefaultApp: openWithDefaultApp,
      onOpenTerminal: props.onOpenTerminal, onCopyPath: copyPath,
      onRequestTrash: (target) => { trashPath.set(target); confirmTrash.set(true); }, run,
    });
  }

  let dragStart: { x: number; width: number } | null = null;
  const beginResize = (event: GestureResponderEvent) => { if (!dragStart) dragStart = { x: event.pageX, width: treeWidth() }; };
  const moveResize = (event: GestureResponderEvent) => {
    if (!dragStart) return;
    setTreeWidth(Math.min(480, Math.max(220, dragStart.width + event.pageX - dragStart.x)));
  };
  const endResize = () => { dragStart = null; };

  const getPreviewScroll = (path: string) => session ? session.previewScrollFor(sessionScope(), path) : (localPreviewScrolls.get(path) ?? 0);
  const setPreviewScroll = (path: string, y: number) => {
    if (session) session.setPreviewScroll(sessionScope(), path, y);
    else if (y > 0) localPreviewScrolls.set(path, y);
    else localPreviewScrolls.delete(path);
  };
  const getEditorScroll = (path: string) => session ? session.editorScrollFor(sessionScope(), path) : localEditorScrolls.get(path);
  const setEditorScroll = (path: string, offset: EditorScrollOffset) => {
    if (session) session.setEditorScroll(sessionScope(), path, offset);
    else localEditorScrolls.set(path, offset);
  };
  const editorPrefs = props.workspace
    ? {
      softWrap: () => props.workspace!.settings.editorSoftWrap(),
      tabSize: () => props.workspace!.settings.editorTabSize(),
      showWhitespaces: () => props.workspace!.settings.editorShowWhitespaces(),
    }
    : undefined;
  const confirmMoveToTrash = () => {
    const path = trashPath();
    confirmTrash.set(false);
    if (!path || !props.transport) return;
    void run("Could not move to Trash", async () => {
      await props.transport!.trash(props.root, path);
      closeAffectedTabs(path);
      treeCtrl.reloadDirectory(pathDirname(path));
    });
  };

  return <View testID="files-panel" class="h-full min-h-0 flex-col">
    <View class="min-h-0 flex-1 flex-row">
      <If when={isVisible() && props.treeOpen}>
        <EditorSidebar
          width={treeWidth()}
          mode={mode()}
          hasModeSwitcher={!!props.onPanelMode}
          hasTransport={!!props.transport}
          hasGit={!!props.git}
          hasGitBridge={!!gitBridge}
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
          onNewFile={props.transport?.createFile ? () => fileOps.open({ kind: "new-file", target: "", isDir: false }) : undefined}
          onNewFolder={props.transport?.createDir ? () => fileOps.open({ kind: "new-folder", target: "", isDir: true }) : undefined}
          onOpenHistoryTab={gitBridge?.openHistoryTab}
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
          onBeginResize={beginResize}
          onMoveResize={moveResize}
          onEndResize={endResize} />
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
          editorPrefs={editorPrefs}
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
          onCopyPath={props.transport ? copyPath : undefined}
          getPreviewScroll={getPreviewScroll}
          onPreviewScrollChange={setPreviewScroll}
          getEditorScroll={getEditorScroll}
          onEditorScrollChange={setEditorScroll} />
        <EditorStatusBar path={tabOrder.activeFilePath} entry={activeEntry} git={selectedGit}
          onGoToLine={() => goToLineOpen.set(true)}
          custom={() => gitBridge?.statusFor(tabOrder.activeTabId()) ?? null} />
      </View>
    </View>
    <LeaveDialog open={guard.confirmDiscard} pending={guard.pending}
      dirtyCount={() => buffers.dirtyPaths().length} testPrefix="files"
      onKeepEditing={guard.keepEditing} onDiscard={guard.discardAndContinue}
      onSave={() => { void guard.saveAndContinue(); }} />
    <TrashConfirmDialog open={confirmTrash()} path={trashPath()}
      dirtyCount={trashPath() ? buffers.matchingDirtyPaths(trashPath()!).length : 0}
      onCancel={() => confirmTrash.set(false)} onConfirm={confirmMoveToTrash} />
    <FileOpDialogs ctrl={fileOps} dirtyCountFor={(target) => buffers.matchingDirtyPaths(target).length} />
    <GoToLineDialog open={goToLineOpen} onClose={() => goToLineOpen.set(false)}
      onJump={(line, column) => { jumpEditorToLine(activeEntry(), line, column); }} />
  </View>;
}
