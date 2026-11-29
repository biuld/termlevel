import { cleanup, Clipboard, computed, effect, View } from "nsh";
import { IconButton } from "../shared/controls";
import { errorMessage } from "../shared/format";
import type { AsyncWatchHandle } from "../shared/watch";
import { STANDALONE_EDITOR_SCOPE } from "../state";
import type { Workspace } from "../workspace/state";
import type { FilesTransport } from "./types";
import { startOpenFileWatch } from "./watch";
import {
  createBufferStore,
  createEditorFind,
  createEditorLeaveGuard,
  EditorDock,
  EditorStatusBar,
  LeaveDialog,
} from "./editor";

/** Folder-less multi-tab editor for terminal links, out-of-group files, and file picker opens. */
export function StandaloneEditor(props: {
  workspace: Workspace;
  files: FilesTransport;
  notify: (level: "info" | "error", title: string, body: string) => void;
}) {
  const store = props.workspace;
  const openTabs = () => store.standaloneEditor().openTabs;
  const activePath = () => store.standaloneEditor().activePath;

  const buffers = createBufferStore({
    scopeKey: () => "standalone",
    openTabs,
    activePath,
    reveal: () => store.standaloneRevealState(),
    onRevealed: store.clearStandaloneReveal,
    notify: props.notify,
    initialPreviewMode: (path) => store.standalonePreviewModes()[path],
    onPreviewModeChange: store.setStandalonePreviewMode,
    io: () => ({
      read: (path) => {
        if (!props.files.readAbsolute) return Promise.reject(new Error("Standalone editing is unavailable."));
        return props.files.readAbsolute(path);
      },
      save: (path, text, modifiedMs, bytes) => {
        if (!props.files.saveAbsolute) return Promise.reject(new Error("Standalone editing is unavailable."));
        return props.files.saveAbsolute(path, text, modifiedMs, bytes);
      },
      previewUrl: props.files.previewUrlAbsolute
        ? (path) => props.files.previewUrlAbsolute!(path)
        : undefined,
    }),
  });

  let fileWatch: AsyncWatchHandle | null = null;
  effect(() => {
    const handle = startOpenFileWatch({
      transport: props.files,
      root: () => "",
      paths: openTabs,
      onChanged: buffers.invalidatePaths,
    });
    fileWatch = handle;
    cleanup(() => {
      if (fileWatch === handle) fileWatch = null;
      handle.stop();
    });
  });

  const activeEntry = computed(() => buffers.entry(activePath()));
  const find = createEditorFind();

  const guard = createEditorLeaveGuard({
    buffers,
    unsavedSignal: store.standaloneUnsaved,
    dirtyPathsSignal: store.standaloneDirtyPaths,
    leaveSignal: store.standaloneLeave,
    releaseLeave: store.releaseStandaloneEditor,
    closeTab: store.closeStandaloneTab,
  });

  const unregister = store.registerEditorTarget({
    save: () => {
      const path = activePath();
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
      const path = activePath();
      if (path) guard.requestCloseTab(path);
      else store.closeEditor();
    },
    refresh: () => {
      fileWatch?.ensureAlive();
      buffers.invalidateAll();
    },
  });
  cleanup(unregister);

  async function run(title: string, action: () => Promise<void>) {
    try {
      await action();
    } catch (error) {
      props.notify("error", title, errorMessage(error, "The action failed."));
    }
  }

  const pickAdditionalFile = () => {
    if (!props.files.pickFile) return;
    const start = store.activeTab()?.liveCwd ?? store.activeTab()?.cwd ?? "~";
    void props.files.pickFile(start).then((picked) => {
      if (picked) store.openEditorFile(picked);
    }).catch((error) => {
      props.notify("error", "Could not open file", errorMessage(error, "The file cannot be opened."));
    });
  };

  return <View testID="standalone-editor-panel" class="h-full min-h-0 flex-col">
    <EditorDock
      scopeKey={() => STANDALONE_EDITOR_SCOPE}
      initialLayout={() => store.session.dockLayoutFor(STANDALONE_EDITOR_SCOPE)}
      onLayoutPersist={(layout) => store.session.setDockLayout(STANDALONE_EDITOR_SCOPE, layout)}
      openTabs={openTabs}
      activePath={activePath}
      pinnedTabs={() => store.session.pinnedTabsFor(STANDALONE_EDITOR_SCOPE)}
      onTogglePinTab={(id) => store.session.togglePinnedTab(STANDALONE_EDITOR_SCOPE, id)}
      buffers={buffers}
      find={find}
      testPrefix="standalone"
      editorTestID="standalone-editor"
      emptyText="No file open."
      trailingActions={() => <>
        <If when={!!props.files.pickFile}>
          <IconButton icon="plus" label="Open file…" testID="standalone-open-file" onPress={pickAdditionalFile} />
        </If>
        <IconButton icon="close" label="Close editor" testID="standalone-close" onPress={store.closeEditor} />
      </>}
      onSelectTab={store.selectStandaloneTab}
      onOpenTab={store.openEditorFile}
      onReorderTabs={(paths) => store.setStandaloneTabs(paths, activePath())}
      onRequestCloseTab={guard.requestCloseTab}
      onRequestCloseTabs={guard.requestCloseTabs}
      onOpenWithDefaultApp={props.files.openWithDefaultAppAbsolute
        ? (path) => { void run("Could not open file", () => props.files.openWithDefaultAppAbsolute!(path)); }
        : undefined}
      onRevealInFinder={props.files.revealAbsolute
        ? (path) => { void run("Could not reveal file", () => props.files.revealAbsolute!(path)); }
        : undefined}
      onCopyPath={(path) => { void run("Could not copy path", async () => { await Clipboard.writeText(path); }); }}
      getPreviewScroll={(path) => store.session.previewScrollFor(STANDALONE_EDITOR_SCOPE, path)}
      onPreviewScrollChange={(path, y) => store.session.setPreviewScroll(STANDALONE_EDITOR_SCOPE, path, y)}
      getEditorScroll={(path) => store.session.editorScrollFor(STANDALONE_EDITOR_SCOPE, path)}
      onEditorScrollChange={(path, offset) => store.session.setEditorScroll(STANDALONE_EDITOR_SCOPE, path, offset)} />
    <EditorStatusBar path={activePath} entry={activeEntry} testID="standalone-statusbar" />
    <LeaveDialog open={guard.confirmDiscard} pending={guard.pending}
      dirtyCount={() => buffers.dirtyPaths().length} testPrefix="standalone"
      onKeepEditing={guard.keepEditing} onDiscard={guard.discardAndContinue}
      onSave={() => { void guard.saveAndContinue(); }} />
  </View>;
}
