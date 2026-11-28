import { cleanup, Clipboard, computed, effect, signal, untracked, View, type GestureResponderEvent, type Signal } from "nsh";
import { Menu } from "nsh/desktop";
import type { FilesLeave, FilesReveal } from "../../workspace/state/files";
import type { EditorCommandTarget, Workspace } from "../../workspace/state";
import type { EditorPanelMode } from "../../workspace/workspace-snapshot";
import { Action, AppDialog, DialogActions, IconButton } from "../../shared/controls";
import { errorMessage, pathDirname } from "../../shared/format";
import type { NotifyFn } from "../../shared/notify";
import type { GitTransport } from "../../git/git-types";
import { watchGitHunks } from "../git-hunks";
import { emptyGitOverlay, startGitStatus, type GitOverlay } from "../git-status";
import { buildFileTree, isMarker } from "../tree";
import type { DirectoryListing, FilesTransport } from "../types";
import { startDirectoryWatch } from "../watch";
import {
  createBufferStore, createEditorFind, createEditorLeaveGuard,
  EditorDock, EditorFindBar, EditorStatusBar, isVirtualTab, LeaveDialog,
} from "../editor";
import { createWorkspaceGitBridge } from "../workspace/workspace-git";
import { EditorSidebar } from "./EditorSidebar";

export function FilesPanel(props: {
  workspace?: Workspace;
  groupId?: string;
  preview?: boolean;
  root: string;
  showHidden: boolean;
  treeOpen: boolean;
  panelMode?: EditorPanelMode;
  expanded: string[];
  openTabs: string[];
  selected: string | null;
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
  const listings = signal<Record<string, DirectoryListing>>({});
  const watchNotes = signal<Record<string, string>>({});
  const gitMarks = signal<GitOverlay>(emptyGitOverlay());
  const rootError = signal("");
  const confirmTrash = signal(false);
  const trashPath = signal<string | null>(null);
  const treeWidth = signal(260);
  const virtualTabs = signal<string[]>([]);
  const activeVirtual = signal<string | null>(null);
  const generations = new Map<string, number>();
  let refreshGit = () => {};
  let applyExternalGitStatus = (_repo: import("../../git/git-types").GitRepoStatus | null) => {};
  let seenRoot = "";
  let alive = true;
  cleanup(() => { alive = false; });

  const mode = (): EditorPanelMode => props.panelMode ?? "files";
  const allOpenTabs = computed(() => [...props.openTabs, ...virtualTabs()]);
  const activeTabId = computed(() => activeVirtual() ?? props.selected);
  const activeFilePath = computed(() => {
    const id = activeTabId();
    return id && !isVirtualTab(id) ? id : null;
  });

  // Selecting or revealing a real file externally (from search, link, or Git) clears
  // activeVirtual, while closing a background file tab leaves the active virtual tab intact.
  let lastSelected = props.selected;
  let lastRevealNonce = props.reveal?.nonce;
  effect(() => {
    const selected = props.selected;
    const revealNonce = props.reveal?.nonce;
    const tabs = props.openTabs;
    const revealed = revealNonce !== undefined && revealNonce !== lastRevealNonce;
    const switchedExplicitly = selected !== null
      && selected !== lastSelected
      && (lastSelected === null || tabs.includes(lastSelected));
    lastSelected = selected;
    lastRevealNonce = revealNonce;
    if (revealed || switchedExplicitly) activeVirtual.set(null);
  });

  const tree = computed(() => buildFileTree(listings(), props.expanded, props.showHidden, watchNotes(), gitMarks()));
  const selectedGit = computed(() => activeFilePath() ? gitMarks().files.get(activeFilePath()!) : undefined);

  // Auto-close any stale directory path restored from a legacy snapshot as an open tab.
  effect(() => {
    const allListings = listings();
    const staleDirs = untracked(() => props.openTabs.filter((id) => {
      const parent = pathDirname(id);
      const name = parent ? id.slice(parent.length + 1) : id;
      return allListings[parent]?.entries.some((entry) => entry.name === name && entry.kind === "directory");
    }));
    if (staleDirs.length > 0) {
      untracked(() => {
        for (const id of staleDirs) props.onCloseTab(id);
      });
    }
  });

  const scopeKey = () => `${props.groupId ?? ""}\0${props.root}`;
  const buffers = createBufferStore({
    scopeKey,
    openTabs: () => props.openTabs.filter((id) => !isVirtualTab(id)),
    activePath: activeFilePath,
    reveal: () => props.reveal,
    onRevealed: props.onRevealed,
    notify: props.notify,
    isDeleted: (path) => !!gitMarks().files.get(path)?.deleted,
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

  const activeEntry = computed(() => buffers.entry(activeFilePath()));
  const find = createEditorFind();

  function openVirtualTab(id: string) {
    if (!virtualTabs().includes(id)) virtualTabs.update((tabs) => [...tabs, id]);
    activeVirtual.set(id);
  }

  function closeAnyTab(id: string) {
    if (isVirtualTab(id)) {
      const current = virtualTabs();
      const index = current.indexOf(id);
      if (index < 0) return;
      const next = current.filter((item) => item !== id);
      virtualTabs.set(next);
      if (activeVirtual() === id) {
        activeVirtual.set(next[Math.min(index, next.length - 1)] ?? null);
      }
      return;
    }
    props.onCloseTab(id);
  }

  function replaceTab(fromId: string, toId: string) {
    virtualTabs.update((tabs) => {
      const without = tabs.filter((item) => item !== toId);
      const index = without.indexOf(fromId);
      if (index < 0) return [...without, toId];
      const copy = [...without];
      copy[index] = toId;
      return copy;
    });
    if (activeVirtual() === fromId) activeVirtual.set(toId);
  }

  const gitBridge = props.workspace
    ? createWorkspaceGitBridge({
      workspace: props.workspace,
      git: props.git,
      preview: !!props.preview,
      notify: props.notify,
      mode,
      virtualTabs,
      activeTabId,
      openVirtualTab,
      replaceTab,
      fileHasGitChange: (path) => gitMarks().files.has(path),
      gitRepoPrefix: () => gitMarks().prefix,
      gitRepoRoot: () => gitMarks().repoRoot ?? null,
    })
    : null;

  let lastPanelMode: EditorPanelMode | null = null;
  effect(() => {
    const currentMode = mode();
    if (currentMode === "history" && lastPanelMode !== "history" && props.git && gitBridge) {
      untracked(() => gitBridge.openHistoryTab());
    }
    lastPanelMode = currentMode;
  });

  const guard = createEditorLeaveGuard({
    buffers,
    unsavedSignal: props.filesUnsaved,
    dirtyPathsSignal: props.filesDirtyPaths,
    leaveSignal: props.filesLeave as Signal<{ action: "hide" | "close" | "switch" | "quit" } | null>,
    releaseLeave: props.releaseFiles,
    closeTab: closeAnyTab,
  });

  watchGitHunks({
    diff: props.git ? (root, path, diffMode) => props.git!.diff(root, path, diffMode) : undefined,
    root: () => props.root,
    entry: activeEntry,
    mark: () => selectedGit(),
    prefix: () => gitMarks().prefix,
  });

  if (props.registerEditorTarget) {
    const unregister = props.registerEditorTarget({
      save: () => {
        const path = activeFilePath();
        if (path) void buffers.save(path);
      },
      find: () => {
        const current = activeEntry();
        if (current && !current.loading() && !current.fileNote() && !current.readOnly()) {
          if (current.previewMode()) current.previewMode.set(false);
          find.openWith();
        }
      },
      closeActiveTab: () => {
        const id = activeTabId();
        if (id) guard.requestCloseTab(id);
        else props.onCloseFiles();
      },
      toggleTree: () => props.onTreeOpen(!props.treeOpen),
    });
    cleanup(unregister);
  }

  async function load(directory: string) {
    if (!props.transport) return;
    const tokenId = (generations.get(directory) ?? 0) + 1;
    generations.set(directory, tokenId);
    const root = props.root;
    try {
      const listing = await props.transport.list(root, directory);
      if (!alive || generations.get(directory) !== tokenId || props.root !== root) return;
      listings.update((all) => ({ ...all, [directory]: listing }));
      if (directory === "") rootError.set(listing.unreadable ?? "");
    } catch (error) {
      if (!alive || generations.get(directory) !== tokenId) return;
      const message = errorMessage(error, "The folder cannot be read.");
      if (directory === "") rootError.set(message);
      listings.update((all) => ({ ...all, [directory]: { entries: [], truncated: false, unreadable: message } }));
    }
  }

  function refreshFiles() {
    listings.set({});
    generations.clear();
    buffers.invalidateAll();
    rootError.set("");
    for (const directory of ["", ...props.expanded]) void load(directory);
    refreshGit();
  }

  effect(() => {
    const scope = scopeKey();
    const expanded = props.expanded;
    if (scope !== seenRoot) {
      const switchedGroup = seenRoot !== "";
      seenRoot = scope;
      listings.set({});
      watchNotes.set({});
      gitMarks.set(emptyGitOverlay());
      if (switchedGroup) {
        virtualTabs.set([]);
        activeVirtual.set(null);
        if (mode() === "history" && props.git && gitBridge) {
          untracked(() => gitBridge.openHistoryTab());
        }
      }
      generations.clear();
      rootError.set("");
    }
    untracked(() => {
      if (!props.transport) return;
      for (const directory of ["", ...expanded]) {
        if (!listings()[directory]) void load(directory);
      }
    });
  });

  effect(() => {
    const root = props.root;
    gitMarks.set(emptyGitOverlay());
    if (!props.transport) return;
    const transport = props.transport;
    // Pause independent 3s status polling while the Git bridge is actively polling
    // status for Changes/History, and mirror its live status into the file tree overlay.
    const git = startGitStatus({
      status: props.git ? (directory) => props.git!.status(directory) : undefined,
      root: () => root,
      absolute: () => transport.absolute(root, ""),
      paused: () => !!gitBridge && (!!gitBridge.changesState() || !!gitBridge.historyCtrl()),
      onOverlay: (overlay) => gitMarks.set(overlay),
    });
    refreshGit = git.refresh;
    applyExternalGitStatus = git.applyRepoStatus;
    cleanup(() => {
      refreshGit = () => {};
      applyExternalGitStatus = () => {};
      git.stop();
    });
  });

  effect(() => {
    const live = gitBridge?.liveRepoStatus() ?? null;
    if (live) untracked(() => applyExternalGitStatus(live));
  });

  effect(() => {
    const root = props.root;
    if (!props.transport) return;
    const stop = startDirectoryWatch({
      transport: props.transport,
      root: () => root,
      expanded: () => props.expanded,
      onChanged: (directories) => {
        buffers.invalidateDirectories(directories);
        const open = new Set(props.expanded);
        for (const directory of directories) {
          if (directory === "" || open.has(directory)) void load(directory);
        }
        refreshGit();
      },
      onFailures: (notes) => {
        const next: Record<string, string> = {};
        for (const note of notes) next[note.directory] = note.message;
        watchNotes.set(next);
      },
    });
    cleanup(stop);
  });

  function choose(id: string) {
    if (!id || isMarker(id)) return;
    const item = tree().entries.get(id);
    if (item?.kind === "directory") return;
    if (!item && !gitMarks().files.has(id)) return;
    activeVirtual.set(null);
    props.onOpenTab(id);
  }

  async function run(title: string, action: () => Promise<void>) {
    try {
      await action();
    } catch (error) {
      props.notify("error", title, errorMessage(error, "The action failed."));
    }
  }

  const openWithDefaultApp = (path: string) => {
    if (props.transport) void run("Could not open file", () => props.transport!.openWithDefaultApp(props.root, path));
  };
  const revealInFinder = (path: string) => {
    if (props.transport) void run("Could not reveal file", () => props.transport!.reveal(props.root, path));
  };
  const copyPath = (path: string) => {
    if (props.transport) void run("Could not copy path", async () => { await Clipboard.writeText(await props.transport!.absolute(props.root, path)); });
  };

  function menu(path: string, at?: { x: number; y: number }) {
    if (!props.transport) return;
    void Menu.popup([
      { label: "Reveal in Finder", onSelect: () => revealInFinder(path) },
      { label: "Open with default app", onSelect: () => openWithDefaultApp(path) },
      { label: "Open terminal here", onSelect: () => { void run("Could not open terminal", async () => props.onOpenTerminal(await props.transport!.terminalDirectory(props.root, path))); } },
      { label: "Copy path", onSelect: () => copyPath(path) },
      { type: "separator" },
      { label: "Move to Trash", destructive: true, onSelect: () => { trashPath.set(path); confirmTrash.set(true); } },
    ], at);
  }

  let dragStart: { x: number; width: number } | null = null;
  const beginResize = (event: GestureResponderEvent) => { if (!dragStart) dragStart = { x: event.pageX, width: treeWidth() }; };
  const moveResize = (event: GestureResponderEvent) => {
    if (!dragStart) return;
    treeWidth.set(Math.min(480, Math.max(200, dragStart.width + event.pageX - dragStart.x)));
  };
  const endResize = () => { dragStart = null; };

  const selectMode = (next: EditorPanelMode) => {
    props.onPanelMode?.(next);
    if (next === "history" && props.git && gitBridge) gitBridge.openHistoryTab();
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
          showHidden={props.showHidden}
          rootError={rootError()}
          expanded={props.expanded}
          activeFilePath={activeFilePath()}
          tree={tree()}
          gitMarks={gitMarks()}
          hasGitChanges={gitMarks().files.size > 0 || !!gitBridge?.hasGitChanges()}
          onHide={() => props.onTreeOpen(false)}
          onSelectMode={selectMode}
          onShowHidden={props.onShowHidden}
          onRefreshFiles={refreshFiles}
          onRefreshChanges={() => gitBridge?.refreshChanges()}
          onRefreshHistory={() => gitBridge?.refreshHistory()}
          onToggleHistorySearch={() => gitBridge?.toggleHistorySearch()}
          onExpanded={props.onExpanded}
          onLoadDirectory={(id) => { if (!listings()[id]) void load(id); }}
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
          openTabs={allOpenTabs}
          activePath={activeTabId}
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
          onSelectTab={(id) => {
            if (isVirtualTab(id)) {
              activeVirtual.set(id);
            } else {
              activeVirtual.set(null);
              props.onSelectTab(id);
            }
          }}
          onOpenTab={(path) => {
            activeVirtual.set(null);
            props.onOpenTab(path);
          }}
          onReorderTabs={(ids) => {
            props.onReorderTabs(ids.filter((id) => !isVirtualTab(id)));
            virtualTabs.set(ids.filter((id) => isVirtualTab(id)));
          }}
          onRequestCloseTab={guard.requestCloseTab}
          onRequestCloseOthers={(keep) => guard.requestCloseOthers(keep, allOpenTabs())}
          onOpenWithDefaultApp={props.transport ? openWithDefaultApp : undefined}
          onRevealInFinder={props.transport ? revealInFinder : undefined}
          onCopyPath={props.transport ? copyPath : undefined} />
        <EditorFindBar state={find} editor={() => activeEntry()?.editor() ?? null} readOnly={() => !!activeEntry()?.readOnly()} />
        <EditorStatusBar path={activeFilePath} entry={activeEntry} git={selectedGit}
          custom={() => gitBridge?.statusFor(activeTabId()) ?? null} />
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
        <Action testID="files-trash" destructive onPress={() => {
          const path = trashPath();
          confirmTrash.set(false);
          if (!path || !props.transport) return;
          void run("Could not move to Trash", async () => {
            await props.transport!.trash(props.root, path);
            if (props.openTabs.includes(path)) {
              buffers.discard(path);
              props.onCloseTab(path);
            }
            const parent = pathDirname(path);
            generations.delete(parent);
            void load(parent);
            refreshGit();
          });
        }}>Move to Trash</Action>
      </DialogActions>
    </AppDialog>
  </View>;
}
