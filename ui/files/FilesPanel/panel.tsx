import { cleanup, Clipboard, computed, effect, signal, Text, token, untracked, View, type Signal } from "nsh";
import { Editor, ResizablePanel, ResizablePanelGroup, Tree, type TreeEntry } from "nsh/base";
import { Menu } from "nsh/desktop";
import type { FilesLeave, FilesReveal } from "../../workspace/state/files";
import { Action, AppDialog, DialogActions, IconButton, resizeHandleClass } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { errorMessage, gitScopeLabel, gitStatusColor, pathDirname, slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { GitTransport } from "../../git/git-types";
import { emptyGitOverlay, startGitStatus, type GitOverlay } from "../git-status";
import { buildFileTree, isMarker, rememberExpanded, rowTitle } from "../tree";
import type { DirectoryListing, FilesTransport } from "../types";
import { FilePreview, previewKind } from "../FilePreview";
import { startDirectoryWatch } from "../watch";
import { createFileBuffer } from "./file-buffer";
import { createLeaveGuard } from "./leave-guard";

export function FilesPanel(props: {
  root: string;
  showHidden: boolean;
  expanded: string[];
  selected: string | null;
  reveal?: FilesReveal | null;
  onRevealed?: () => void;
  transport: FilesTransport;
  git?: GitTransport;
  notify: (level: "info" | "error", title: string, body: string) => void;
  onShowHidden: (value: boolean) => void;
  onExpanded: (paths: string[]) => void;
  onSelected: (path: string | null) => void;
  onOpenTerminal: (cwd: string) => void;
  filesUnsaved: Signal<boolean>;
  filesLeave: Signal<FilesLeave | null>;
  releaseFiles: () => void;
}) {
  const listings = signal<Record<string, DirectoryListing>>({});
  const watchNotes = signal<Record<string, string>>({});
  const gitMarks = signal<GitOverlay>(emptyGitOverlay());
  const rootError = signal("");
  const confirmTrash = signal(false);
  const trashPath = signal<string | null>(null);
  const generations = new Map<string, number>();
  let refreshGit = () => {};
  let seenRoot = "";
  let alive = true;
  cleanup(() => { alive = false; });

  const tree = computed(() => buildFileTree(listings(), props.expanded, props.showHidden, watchNotes(), gitMarks()));
  const selectedGit = computed(() => props.selected ? gitMarks().files.get(props.selected) : undefined);

  const buffer = createFileBuffer({
    root: () => props.root,
    selected: () => props.selected,
    reveal: () => props.reveal,
    onRevealed: props.onRevealed,
    transport: props.transport,
    git: props.git,
    notify: props.notify,
    gitMarks,
    listings,
    entryOf: (path) => tree().entries.get(path) ?? null,
  });

  const guard = createLeaveGuard({
    dirty: buffer.dirty,
    isClean: () => buffer.text() === buffer.saved(),
    filesUnsaved: props.filesUnsaved,
    filesLeave: props.filesLeave,
    releaseFiles: props.releaseFiles,
    onSelected: props.onSelected,
  });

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
    buffer.invalidateOpen();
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
      buffer.invalidateOpen();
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
        const path = props.selected;
        const parent = path ? pathDirname(path) : "";
        if (path && directories.includes(parent) && buffer.text() === buffer.saved()) buffer.invalidateOpen();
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
    if (!id || isMarker(id) || id === props.selected) return;
    if (buffer.dirty()) {
      guard.requestSelect(id);
      return;
    }
    props.onSelected(id);
  }

  async function run(title: string, action: () => Promise<void>) {
    try {
      await action();
    } catch (error) {
      props.notify("error", title, errorMessage(error, "The action failed."));
    }
  }

  function menu(path: string, at?: { x: number; y: number }) {
    void Menu.popup([
      { label: "Reveal in Finder", onSelect: () => { void run("Could not reveal file", () => props.transport.reveal(props.root, path)); } },
      { label: "Open with default app", onSelect: () => { void run("Could not open file", () => props.transport.openWithDefaultApp(props.root, path)); } },
      { label: "Open terminal here", onSelect: () => { void run("Could not open terminal", async () => props.onOpenTerminal(await props.transport.terminalDirectory(props.root, path))); } },
      { label: "Copy path", onSelect: () => { void run("Could not copy path", async () => { await Clipboard.writeText(await props.transport.absolute(props.root, path)); }); } },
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
    return <View testID={marker ? undefined : `file-${slug}`}
      class="h-(--height-tab) w-full flex-row items-center gap-1.5"
      style={{ paddingLeft: 6 + entry.depth * 14, paddingRight: 8 }}
      onContextMenu={(event) => { if (!marker) menu(entry.id, event.pagePosition); }}>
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

  const openSelectedWithDefaultApp = () => {
    const path = props.selected;
    if (path) void run("Could not open file", () => props.transport.openWithDefaultApp(props.root, path));
  };

  return <View testID="files-panel" class="h-full min-h-0 flex-col">
    <View class="h-(--height-toolbar) shrink-0 flex-row items-center gap-2 border-b border-border px-3">
      <Type role="body" family="mono" class="min-w-0 flex-1" lines={1}>{props.root}</Type>
      <IconButton icon={props.showHidden ? "check" : "file"} label={props.showHidden ? "Hide hidden files" : "Show hidden files"}
        testID="files-hidden" selected={props.showHidden} onPress={() => props.onShowHidden(!props.showHidden)} />
      <IconButton icon="refresh" label="Refresh files" testID="files-refresh" onPress={refresh} />
    </View>
    <If when={!!rootError()}>
      <View class="flex-1 items-center justify-center gap-2 px-6">
        <Type role="heading">The folder cannot be read.</Type>
        <Type role="body" tone="muted-foreground" class="text-center">{rootError()}</Type>
      </View>
    </If>
    <If when={!rootError()}>
      <ResizablePanelGroup class="min-h-0 flex-1" handleClass={resizeHandleClass}
        handleAccessibilityLabel="Resize files and editor">
        <ResizablePanel size={280} minSize={200} maxSize={480}>
          <View class="h-full min-h-0 border-r border-border">
            <Tree class="h-full min-h-0" listClass="py-1" accessibilityLabel="Files"
              items={tree().items} expanded={props.expanded} selected={props.selected}
              itemClass="mx-1 rounded-(--radius-tab) hover:bg-tab-hover selected:bg-tab-selected"
              renderItem={renderItem}
              onExpandedChange={({ expanded: next }) => {
                const capped = rememberExpanded(props.expanded, next);
                props.onExpanded(capped);
                for (const id of capped) if (!listings()[id]) void load(id);
              }}
              onSelectedChange={({ selected: id }) => choose(id)} />
          </View>
        </ResizablePanel>
        <ResizablePanel minSize={320}>
          <View class="h-full min-h-0 flex-col">
            <View class="h-(--height-toolbar) shrink-0 flex-row items-center gap-2 border-b border-border px-3">
              <Type role="body" family="mono" class="min-w-0 flex-1" lines={1}>{props.selected ?? "No file selected"}</Type>
              <If when={!!selectedGit()}>
                <Text testID="files-git-status" style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: gitStatusColor(selectedGit()!.status) }}>{selectedGit()!.status}</Text>
                <Type role="caption" tone="muted-foreground">{gitScopeLabel(selectedGit()!)}</Type>
              </If>
              <If when={!!props.selected && !buffer.readOnly() && (["markdown", "html"].includes(previewKind(props.selected ?? "")) || (props.selected ?? "").toLowerCase().endsWith(".svg"))}>
                <Action testID="files-preview-toggle" onPress={() => buffer.previewMode.update((value) => !value)}>{buffer.previewMode() ? "Edit" : "Preview"}</Action>
              </If>
              <If when={!!props.selected && !buffer.readOnly() && buffer.dirty()}>
                <IconButton icon="save" label="Save file" testID="files-save" disabled={buffer.saving()} onPress={() => { void buffer.save(); }} />
              </If>
            </View>
            <If when={buffer.loadingFile()}>
              <View class="flex-1 items-center justify-center"><Type role="body" tone="muted-foreground">Loading file…</Type></View>
            </If>
            <If when={!buffer.loadingFile() && !!buffer.fileNote()}>
              <View class="flex-1 items-center justify-center gap-2 px-6">
                <Type role="body" tone="muted-foreground" class="text-center">{buffer.fileNote()}</Type>
                <If when={!!props.selected}><Action testID="files-open-with" onPress={openSelectedWithDefaultApp}>Open with default app</Action></If>
              </View>
            </If>
            <If when={!buffer.loadingFile() && !buffer.fileNote() && !!props.selected && buffer.previewMode()}>
              <FilePreview kind={previewKind(props.selected ?? "")}
                url={(props.selected ?? "").toLowerCase().endsWith(".svg") && !buffer.readOnly() ? `data:image/svg+xml,${encodeURIComponent(buffer.text())}` : buffer.previewUrl()}
                text={buffer.text()} openWith={openSelectedWithDefaultApp} />
            </If>
            <If when={!buffer.loadingFile() && !buffer.fileNote() && !!props.selected && !buffer.readOnly() && !buffer.previewMode()}>
              <Editor testID="files-editor" class="min-h-0 flex-1" value={buffer.text()} language={props.selected}
                ref={(ref) => buffer.editor.set(ref)}
                readOnly={false} autoFocus={false} fontFamily={monoFont()} fontSize={token("text-body")}
                lineHeight={token("leading-body") + 4} decorations={buffer.lineMarks()} gutterDecorationsWidth={4}
                onChange={({ value }) => buffer.text.set(value)} />
            </If>
            <If when={!buffer.loadingFile() && !buffer.fileNote() && !props.selected}>
              <View class="flex-1 items-center justify-center"><Type role="body" tone="muted-foreground">Select a file to edit it.</Type></View>
            </If>
          </View>
        </ResizablePanel>
      </ResizablePanelGroup>
    </If>
    <AppDialog open={guard.confirmDiscard()} label="Discard unsaved changes" role="alertdialog" frame="w-[420px]"
      title={guard.pending()?.kind === "quit" ? "Quit with unsaved changes?" : "Discard unsaved changes?"}
      description={guard.pending()?.kind === "quit"
        ? "This file has edits that are not saved. Quitting closes the window and discards them unless you save."
        : "This file has edits that are not saved."}
      dismiss={guard.keepEditing}>
      <DialogActions>
        <Action onPress={guard.keepEditing}>Keep editing</Action>
        <Action testID="files-discard" onPress={() => { buffer.markClean(); guard.finishLeave(); }}>Discard</Action>
        <Action primary testID="files-save-leave" onPress={() => { void buffer.save().then(() => { if (buffer.text() === buffer.saved()) guard.finishLeave(); }); }}>Save</Action>
      </DialogActions>
    </AppDialog>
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
            if (props.selected === path) {
              buffer.invalidateOpen();
              buffer.markClean();
              props.filesUnsaved.set(false);
              props.onSelected(null);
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
