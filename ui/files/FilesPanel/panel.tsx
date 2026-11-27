import { cleanup, Clipboard, computed, effect, signal, Text, token, untracked, View, type GestureResponderEvent, type Signal } from "nsh";
import { Tree, type TreeEntry } from "nsh/base";
import { Menu } from "nsh/desktop";
import type { FilesLeave, FilesReveal } from "../../workspace/state/files";
import type { EditorCommandTarget } from "../../workspace/state";
import { Action, AppDialog, DialogActions, IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { errorMessage, gitStatusColor, pathDirname, slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { GitTransport } from "../../git/git-types";
import { watchGitHunks } from "../git-hunks";
import { emptyGitOverlay, startGitStatus, type GitOverlay } from "../git-status";
import { buildFileTree, isMarker, rememberExpanded, rowTitle } from "../tree";
import type { DirectoryListing, FilesTransport } from "../types";
import { startDirectoryWatch } from "../watch";
import {
  createBufferStore,
  createEditorFind,
  createEditorLeaveGuard,
  EditorDock,
  EditorFindBar,
  EditorStatusBar,
  LeaveDialog,
} from "../editor";

export function FilesPanel(props: {
  root: string;
  showHidden: boolean;
  treeOpen: boolean;
  expanded: string[];
  openTabs: string[];
  selected: string | null;
  reveal?: FilesReveal | null;
  onRevealed?: () => void;
  transport: FilesTransport;
  git?: GitTransport;
  notify: (level: "info" | "error", title: string, body: string) => void;
  onShowHidden: (value: boolean) => void;
  onTreeOpen: (value: boolean) => void;
  onExpanded: (paths: string[]) => void;
  onOpenTab: (path: string) => void;
  onSelectTab: (path: string | null) => void;
  onCloseTab: (path: string) => void;
  onReorderTabs: (paths: string[]) => void;
  onCloseFiles: () => void;
  onOpenTerminal: (cwd: string) => void;
  filesUnsaved: Signal<boolean>;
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
  const treeWidth = signal(240);
  const generations = new Map<string, number>();
  let refreshGit = () => {};
  let seenRoot = "";
  let alive = true;
  cleanup(() => { alive = false; });

  const tree = computed(() => buildFileTree(listings(), props.expanded, props.showHidden, watchNotes(), gitMarks()));
  const selectedGit = computed(() => props.selected ? gitMarks().files.get(props.selected) : undefined);

  const buffers = createBufferStore({
    scopeKey: () => props.root,
    openTabs: () => props.openTabs,
    reveal: () => props.reveal,
    onRevealed: props.onRevealed,
    notify: props.notify,
    isDeleted: (path) => !!gitMarks().files.get(path)?.deleted,
    io: () => ({
      read: (path) => props.transport.read(props.root, path),
      save: (path, value, modifiedMs, bytes) => props.transport.save(props.root, path, value, modifiedMs, bytes),
      previewUrl: props.transport.previewUrl
        ? (path) => props.transport.previewUrl!(props.root, path)
        : undefined,
    }),
  });

  const activeEntry = computed(() => buffers.entry(props.selected));
  const find = createEditorFind();

  const guard = createEditorLeaveGuard({
    buffers,
    unsavedSignal: props.filesUnsaved,
    leaveSignal: props.filesLeave as Signal<{ action: "hide" | "close" } | null>,
    releaseLeave: props.releaseFiles,
    closeTab: props.onCloseTab,
  });

  watchGitHunks({
    diff: props.git ? (root, path, mode) => props.git!.diff(root, path, mode) : undefined,
    root: () => props.root,
    path: () => props.selected,
    mark: () => selectedGit(),
    prefix: () => gitMarks().prefix,
    saved: () => activeEntry()?.saved() ?? "",
    clean: () => !activeEntry()?.dirty(),
    editable: () => {
      const current = activeEntry();
      return !!current && !current.readOnly() && !current.fileNote() && !current.loading();
    },
    onMarks: (marks) => {
      activeEntry()?.lineMarks.set(marks);
    },
  });

  if (props.registerEditorTarget) {
    const unregister = props.registerEditorTarget({
      save: () => {
        const path = props.selected;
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
        const path = props.selected;
        if (path) guard.requestCloseTab(path);
        else props.onCloseFiles();
      },
      toggleTree: () => props.onTreeOpen(!props.treeOpen),
    });
    cleanup(unregister);
  }

  async function load(directory: string) {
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

  function refresh() {
    listings.set({});
    generations.clear();
    buffers.invalidateAll();
    rootError.set("");
    for (const directory of ["", ...props.expanded]) void load(directory);
    refreshGit();
  }

  effect(() => {
    const root = props.root;
    const expanded = props.expanded;
    if (root !== seenRoot) {
      seenRoot = root;
      listings.set({});
      watchNotes.set({});
      gitMarks.set(emptyGitOverlay());
      generations.clear();
      rootError.set("");
    }
    untracked(() => {
      for (const directory of ["", ...expanded]) {
        if (!listings()[directory]) void load(directory);
      }
    });
  });

  effect(() => {
    const root = props.root;
    gitMarks.set(emptyGitOverlay());
    const git = startGitStatus({
      status: props.git ? (directory) => props.git!.status(directory) : undefined,
      root: () => root,
      absolute: () => props.transport.absolute(root, ""),
      onOverlay: (overlay) => gitMarks.set(overlay),
    });
    refreshGit = git.refresh;
    cleanup(() => { refreshGit = () => {}; git.stop(); });
  });

  effect(() => {
    const root = props.root;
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
    if (item && item.kind === "directory") return;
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
    void run("Could not open file", () => props.transport.openWithDefaultApp(props.root, path));
  };
  const revealInFinder = (path: string) => {
    void run("Could not reveal file", () => props.transport.reveal(props.root, path));
  };
  const copyPath = (path: string) => {
    void run("Could not copy path", async () => { await Clipboard.writeText(await props.transport.absolute(props.root, path)); });
  };

  function menu(path: string, at?: { x: number; y: number }) {
    void Menu.popup([
      { label: "Reveal in Finder", onSelect: () => revealInFinder(path) },
      { label: "Open with default app", onSelect: () => openWithDefaultApp(path) },
      { label: "Open terminal here", onSelect: () => { void run("Could not open terminal", async () => props.onOpenTerminal(await props.transport.terminalDirectory(props.root, path))); } },
      { label: "Copy path", onSelect: () => copyPath(path) },
      { type: "separator" },
      { label: "Move to Trash", destructive: true, onSelect: () => { trashPath.set(path); confirmTrash.set(true); } },
    ], at);
  }

  const renderItem = (entry: TreeEntry) => {
    const item = tree().entries.get(entry.id);
    const marker = isMarker(entry.id);
    const slug = slugifyId(entry.id);
    const mark = marker ? undefined : gitMarks().files.get(entry.id);
    const folderDirty = !marker && !mark && !!entry.folder && gitMarks().folders.has(entry.id);
    const guides = Array.from({ length: entry.depth }, (_, idx) => idx);
    return <View testID={marker ? undefined : `file-${slug}`}
      class="relative h-(--height-tree-row) w-full flex-row items-center gap-1.5"
      style={{ paddingLeft: 8 + entry.depth * 14, paddingRight: 8 }}
      onContextMenu={(event) => { if (!marker) menu(entry.id, event.pagePosition); }}>
      <Each of={guides}>{(level) =>
        <View class="absolute bottom-0 top-0 w-px bg-sidebar-border/60"
          style={{ left: 12 + level() * 14, pointerEvents: "none" }} />
      }</Each>
      <If when={entry.folder && !marker}>
        <Icon name={props.expanded.includes(entry.id) ? "down" : "chevron"} size={10} color={token("subtle-foreground")} />
        <Icon name={item?.kind === "symlink" ? "file" : "folder"} size={13} color={token("icon")} />
      </If>
      <If when={!entry.folder || marker}>
        <View style={{ width: 10 }} />
        <If when={!marker}><Icon name="file" size={13} color={token("icon")} /></If>
      </If>
      <Type role="body" class="min-w-0 flex-1" lines={1} tone={marker ? "muted-foreground" : "foreground"}>{item?.name ?? rowTitle(entry.label)}</Type>
      <If when={!!mark}>
        <View testID={`file-status-${slug}`} style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: mark!.staged ? token("primary") : "transparent" }} />
        <Text style={{ width: 12, textAlign: "center", fontFamily: monoFont(), fontSize: token("text-caption"), color: gitStatusColor(mark!.status) }}>{mark!.status}</Text>
      </If>
      <If when={folderDirty}>
        <View testID={`file-folder-${slug}`} style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: token("notification-warning") }} />
      </If>
    </View>;
  };

  let dragStart: { x: number; width: number } | null = null;
  const beginResize = (event: GestureResponderEvent) => {
    dragStart = { x: event.pageX, width: treeWidth() };
  };
  const moveResize = (event: GestureResponderEvent) => {
    if (!dragStart) return;
    const next = Math.min(420, Math.max(180, dragStart.width + event.pageX - dragStart.x));
    treeWidth.set(next);
  };
  const endResize = () => { dragStart = null; };

  return <View testID="files-panel" class="h-full min-h-0 flex-col">
    <If when={!!rootError()}>
      <View class="h-(--height-toolbar) shrink-0 flex-row items-center gap-2 border-b border-border bg-editor-tab-bar px-3">
        <Type role="body" family="mono" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">{props.root}</Type>
        <IconButton icon="refresh" label="Refresh files" testID="files-refresh" onPress={refresh} />
      </View>
      <View class="flex-1 items-center justify-center gap-2 px-6">
        <Type role="heading">The folder cannot be read.</Type>
        <Type role="body" tone="muted-foreground" class="text-center">{rootError()}</Type>
      </View>
    </If>
    <If when={!rootError()}>
      <View class="min-h-0 flex-1 flex-row">
        <If when={props.treeOpen}>
          <View testID="files-tree-pane" class="relative h-full min-h-0 shrink-0 flex-col border-r border-border bg-sidebar"
            style={{ width: treeWidth() }}>
            <View class="h-(--height-toolbar) shrink-0 flex-row items-center gap-1 border-b border-border bg-editor-tab-bar px-2">
              <IconButton icon="sidebar" label="Hide file tree" testID="files-toggle-tree" onPress={() => props.onTreeOpen(false)} />
              <View class="flex-1" />
              <IconButton icon={props.showHidden ? "check" : "file"} label={props.showHidden ? "Hide hidden files" : "Show hidden files"}
                testID="files-hidden" selected={props.showHidden} onPress={() => props.onShowHidden(!props.showHidden)} />
              <IconButton icon="refresh" label="Refresh files" testID="files-refresh" onPress={refresh} />
            </View>
            <Tree class="min-h-0 flex-1" listClass="py-1" accessibilityLabel="Files"
              items={tree().items} expanded={props.expanded} selected={props.selected}
              itemClass="mx-1 rounded-(--radius-tab) hover:bg-tab-hover selected:bg-tab-selected"
              renderItem={renderItem}
              onExpandedChange={({ expanded: next }) => {
                const capped = rememberExpanded(props.expanded, next);
                props.onExpanded(capped);
                for (const id of capped) if (!listings()[id]) void load(id);
              }}
              onSelectedChange={({ selected: id }) => choose(id)} />
            <View role="adjustable" accessibilityLabel="Resize files and editor"
              class="group absolute bottom-0 top-0 w-1.5 items-center justify-center"
              style={{ right: -3, cursor: "col-resize", zIndex: 5 }}
              panActivation={{ activeOffsetX: 1, activeOffsetY: 1 }}
              onTouchStart={beginResize} onResponderGrant={(e) => { if (!dragStart) beginResize(e); }}
              onResponderMove={moveResize} onTouchMove={moveResize}
              onResponderRelease={endResize} onTouchEnd={endResize}
              onResponderTerminate={endResize} onTouchCancel={endResize}>
              <View class="h-full w-0.5 bg-transparent group-hover:bg-sidebar-border group-active:bg-ring" />
            </View>
          </View>
        </If>
        <View class="h-full min-h-0 min-w-0 flex-1 flex-col">
          <EditorDock
            openTabs={() => props.openTabs}
            activePath={() => props.selected}
            buffers={buffers}
            find={find}
            testPrefix="files"
            editorTestID="files-editor"
            emptyText="Select a file to edit it."
            leadingButton={() => !props.treeOpen
              ? <IconButton icon="sidebar" label="Show file tree" testID="files-toggle-tree" onPress={() => props.onTreeOpen(true)} />
              : null}
            onSelectTab={(path) => props.onSelectTab(path)}
            onReorderTabs={props.onReorderTabs}
            onRequestCloseTab={guard.requestCloseTab}
            onRequestCloseOthers={(keep) => guard.requestCloseOthers(keep, props.openTabs)}
            onOpenWithDefaultApp={openWithDefaultApp}
            onRevealInFinder={revealInFinder}
            onCopyPath={copyPath} />
          <EditorFindBar state={find} editor={() => activeEntry()?.editor() ?? null} readOnly={() => !!activeEntry()?.readOnly()} />
          <EditorStatusBar path={() => props.selected} entry={activeEntry} git={selectedGit} />
        </View>
      </View>
    </If>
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
          if (!path) return;
          void run("Could not move to Trash", async () => {
            await props.transport.trash(props.root, path);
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
