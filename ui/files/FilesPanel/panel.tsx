import { batch, cleanup, Clipboard, computed, effect, signal, untracked, View, type GestureResponderEvent, type Signal, type ViewRef } from "nsh";
import type { DockAreaLayout, TreeRef } from "nsh/base";
import type { FilesLeave, FilesReveal } from "../../workspace/state/files";
import type { EditorCommandTarget, Workspace } from "../../workspace/state";
import type { EditorPanelMode } from "../../workspace/workspace-snapshot";
import type { EditorScrollOffset, SessionStore } from "../../state/session";
import { Action, AppDialog, DialogActions, IconButton } from "../../shared/controls";
import { createTrailingDebounce } from "../../shared/async";
import { errorMessage, pathDirname } from "../../shared/format";
import type { NotifyFn } from "../../shared/notify";
import type { AsyncWatchHandle } from "../../shared/watch";
import type { GitTransport } from "../../git/git-types";
import { watchGitHunks } from "../git-hunks";
import { isMarker } from "../tree";
import type { FilesTransport } from "../types";
import { startOpenFileWatch } from "../watch";
import {
  createBufferStore, createEditorFind, createEditorLeaveGuard,
  EditorDock, EditorStatusBar, HISTORY_TAB, isVirtualTab, LeaveDialog,
} from "../editor";
import { createWorkspaceGitBridge } from "../workspace/workspace-git";
import { openFilesTreeContextMenu } from "./context-menu";
import { createDirectoryTreeController } from "./directory-tree";
import { EditorSidebar } from "./EditorSidebar";
import { createFileOpController, FileOpDialogs } from "./FileOpDialogs";
import { createEditorTabOrder } from "./tab-order";
import { createTreeRevealController } from "./tree-reveal";

export function FilesPanel(props: {
  workspace?: Workspace;
  session?: SessionStore;
  groupId?: string;
  preview?: boolean;
  root: string;
  showHidden: boolean;
  treeOpen: boolean;
  autoFocus?: boolean;
  panelMode?: EditorPanelMode;
  expanded: string[];
  openTabs: string[];
  selected: string | null;
  previewModes?: Readonly<Record<string, boolean>>;
  onPreviewModeChange?: (path: string, enabled: boolean) => void;
  dockLayout?: () => DockAreaLayout | undefined;
  onDockLayoutChange?: (layout: DockAreaLayout) => void;
  reveal?: FilesReveal | null;
  onRevealed?: () => void;
  transport?: FilesTransport;
  git?: GitTransport;
  notify: NotifyFn;
  onShowHidden: (value: boolean) => void;
  onTreeOpen: (value: boolean) => void;
  onPanelMode?: (mode: EditorPanelMode) => void;
  onExpanded: (paths: string[]) => void;
  onOpenTab: (path: string) => void;
  onSelectTab: (path: string | null) => void;
  onCloseTab: (path: string) => void;
  onReorderTabs: (paths: string[]) => void;
  onCloseFiles: () => void;
  onOpenTerminal: (cwd: string) => void;
  filesUnsaved: Signal<boolean>;
  filesDirtyPaths?: Signal<ReadonlySet<string>>;
  filesLeave: Signal<FilesLeave | null>;
  releaseFiles: () => void;
  registerEditorTarget?: (target: EditorCommandTarget) => () => void;
}) {
  const confirmTrash = signal(false);
  const trashPath = signal<string | null>(null);
  const treeRef = signal<TreeRef | null>(null);
  const treeRowRefs = new Map<string, ViewRef>();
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

  const mode = (): EditorPanelMode => props.panelMode ?? "files";
  const tabOrder = createEditorTabOrder({
    scopeKey: sessionScope,
    loadScope: session ? (scope) => session.tabOrderFor(scope) : undefined,
    saveScope: session ? (scope, state) => session.setTabOrder(scope, state) : undefined,
    realTabs: () => props.openTabs,
    selectedReal: () => props.selected,
    revealNonce: () => props.reveal?.nonce,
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
      previewUrl: props.transport?.previewUrl
        ? (path) => props.transport!.previewUrl!(props.root, path)
        : undefined,
    }),
  });

  let fileWatch: AsyncWatchHandle | null = null;
  let gitBridge: ReturnType<typeof createWorkspaceGitBridge> | null = null;
  const debouncedWatchGit = createTrailingDebounce(300, () => {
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

  gitBridge = props.workspace
    ? createWorkspaceGitBridge({
      workspace: props.workspace,
      scope: sessionScope,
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
    watchActive: () => (props.treeOpen && mode() === "files") || props.openTabs.length > 0,
    gitPaused: () => !!gitBridge && (!!gitBridge.changesState() || !!gitBridge.historyCtrl()),
    liveRepoStatus: () => gitBridge?.liveRepoStatus() ?? null,
    onRefreshExternalGit: debouncedWatchGit.trigger,
    onInvalidateDirectories: buffers.invalidateDirectories,
    onInvalidateAllBuffers: buffers.invalidateAll,
    onCloseTab: props.onCloseTab,
    onScopeSwitched: () => {},
  });
  dirTree = treeCtrl;

  const treeReveal = createTreeRevealController({
    scopeKey,
    autoFocus: () => props.autoFocus ?? props.workspace?.settings.autoFocusActiveFile() ?? true,
    treeVisible: () => props.treeOpen && mode() === "files" && !!props.transport && !treeCtrl.rootError(),
    activeFilePath: tabOrder.activeFilePath,
    revealNonce: () => props.reveal?.nonce,
    expanded: () => props.expanded,
    showHidden: () => props.showHidden,
    tree: treeCtrl.tree,
    hasListing: treeCtrl.hasListing,
    treeRef,
    getRowRef: (path) => treeRowRefs.get(path),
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

  if (props.registerEditorTarget) {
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
          if (current.previewMode()) current.previewMode.set(false);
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
  }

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
      if (props.openTabs.includes(from)) {
        buffers.discard(from);
        props.onCloseTab(from);
        props.onOpenTab(to);
      }
      treeCtrl.reloadDirectory(pathDirname(from));
      const nextParent = pathDirname(to);
      if (nextParent !== pathDirname(from)) treeCtrl.reloadDirectory(nextParent);
    },
    onDeleted: (path) => {
      if (props.openTabs.includes(path)) {
        buffers.discard(path);
        props.onCloseTab(path);
      }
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
  const confirmMoveToTrash = () => {
    const path = trashPath();
    confirmTrash.set(false);
    if (!path || !props.transport) return;
    void run("Could not move to Trash", async () => {
      await props.transport!.trash(props.root, path);
      if (props.openTabs.includes(path)) { buffers.discard(path); props.onCloseTab(path); }
      treeCtrl.reloadDirectory(pathDirname(path));
    });
  };

  return <View testID="files-panel" class="h-full min-h-0 flex-col">
    <View class="min-h-0 flex-1 flex-row">
      <If when={props.treeOpen}>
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
          onOpenHistoryTab={gitBridge?.openHistoryTab}
          onTreeRef={(ref) => {
            if (!ref) treeRowRefs.clear();
            treeRef.set(ref);
          }}
          onRowRef={(id, ref, prev) => {
            if (ref) {
              treeRowRefs.set(id, ref);
              treeReveal.notifyRowMounted(id, ref);
            } else if (treeRowRefs.get(id) === prev) {
              treeRowRefs.delete(id);
            }
          }}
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
          initialLayout={props.dockLayout}
          onLayoutPersist={props.onDockLayoutChange}
          openTabs={tabOrder.allOpenTabs}
          activePath={tabOrder.activeTabId}
          pinnedTabs={session ? () => session.pinnedTabsFor(sessionScope()) : undefined}
          onTogglePinTab={session ? (id) => session.togglePinnedTab(sessionScope(), id) : undefined}
          buffers={buffers}
          find={find}
          testPrefix="files"
          editorTestID="files-editor"
          emptyText={mode() === "changes"
            ? (props.git ? "Select a changed file to inspect its diff." : "Git is unavailable in preview.")
            : mode() === "history"
              ? (props.git ? "Select a commit to inspect its details." : "Git is unavailable in preview.")
              : (props.transport ? "Select a file to edit it." : "Files are unavailable in preview.")}
          customTab={gitBridge?.customTab}
          leadingButton={() => !props.treeOpen
            ? <IconButton icon="sidebar" label="Show sidebar" testID="files-toggle-tree" tooltipPlacement="bottom" onPress={() => props.onTreeOpen(true)} />
            : null}
          onSelectTab={tabOrder.selectTab}
          onOpenTab={(path) => {
            tabOrder.clearActiveVirtual();
            props.onOpenTab(path);
          }}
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
          custom={() => gitBridge?.statusFor(tabOrder.activeTabId()) ?? null} />
      </View>
    </View>
    <LeaveDialog open={guard.confirmDiscard} pending={guard.pending}
      dirtyCount={() => buffers.dirtyPaths().length} testPrefix="files"
      onKeepEditing={guard.keepEditing} onDiscard={guard.discardAndContinue}
      onSave={() => { void guard.saveAndContinue(); }} />
    <AppDialog open={confirmTrash()} label="Move to Trash" role="alertdialog" frame="w-[380px]"
      title="Move this to the Trash?" description={trashPath() ?? ""}
      dismiss={() => confirmTrash.set(false)}>
      <DialogActions>
        <Action onPress={() => confirmTrash.set(false)}>Cancel</Action>
        <Action testID="files-trash" destructive onPress={confirmMoveToTrash}>Move to Trash</Action>
      </DialogActions>
    </AppDialog>
    <FileOpDialogs ctrl={fileOps} />
  </View>;
}
