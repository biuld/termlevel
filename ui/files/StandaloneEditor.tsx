import { cleanup, Clipboard, computed, effect, signal, View } from "nsh";
import {
  createHostTransportRegistry,
  hostCapabilities,
  qualifyHostKey,
  splitHostKey,
  type HostTransportRegistry,
} from "../hosts";
import { IconButton } from "../shared/controls";
import { errorMessage } from "../shared/format";
import type { AsyncWatchHandle } from "../shared/watch";
import { STANDALONE_EDITOR_SCOPE } from "../state";
import { promptAndDownload } from "../transfers";
import type { Workspace } from "../workspace/state";
import { previewKind } from "./preview";
import { isPreviewToggleablePath, nextTabInOrder } from "./FilesPanel";
import { isSearchablePreviewKind } from "./preview";
import { createPendingAnchorTracker, openStandaloneMarkdownFileLink } from "./preview";
import type { FilesTransport } from "./types";
import { startOpenFileWatch } from "./watch";
import {
  createBufferStore,
  createEditorFind,
  createEditorLeaveGuard,
  EditorDock,
  EditorStatusBar,
  GoToLineDialog,
  jumpEditorToLine,
  LeaveDialog,
} from "./editor";

/** Folder-less multi-tab editor for terminal links, out-of-group files, and file picker opens across hosts. */
export function StandaloneEditor(props: {
  workspace: Workspace;
  visible?: boolean;
  files: FilesTransport;
  transports?: HostTransportRegistry;
  hostLabel?: (hostId: string) => string | undefined;
  notify: (level: "info" | "error", title: string, body: string) => void;
}) {
  const store = props.workspace;
  const isVisible = () => props.visible !== false;
  const transports = props.transports ?? createHostTransportRegistry({ files: props.files });
  const openTabs = () => store.standaloneEditor().openTabs;
  const activePath = () => store.standaloneEditor().activePath;

  const transportFor = (key: string): FilesTransport => {
    const { hostId } = splitHostKey(key);
    return transports.filesFor(hostId) ?? props.files;
  };

  const resolveHostLabel = (hostId: string): string | undefined =>
    props.hostLabel?.(hostId)
    ?? store.settings.hosts().find((host) => host.id === hostId)?.label
    ?? hostId;

  const buffers = createBufferStore({
    scopeKey: () => "standalone",
    openTabs,
    activePath,
    visible: isVisible,
    reveal: () => store.standaloneRevealState(),
    onRevealed: store.clearStandaloneReveal,
    notify: props.notify,
    initialPreviewMode: (path) => store.standalonePreviewModes()[path],
    onPreviewModeChange: store.setStandalonePreviewMode,
    autoSave: () => store.settings.editorAutoSave(),
    trimTrailingWhitespace: () => store.settings.editorTrimTrailingWhitespace(),
    io: () => ({
      read: (key) => {
        const { raw } = splitHostKey(key);
        const transport = transportFor(key);
        if (!transport.readAbsolute) return Promise.reject(new Error("Standalone editing is unavailable."));
        return transport.readAbsolute(raw);
      },
      save: (key, text, modifiedMs, bytes) => {
        const { raw } = splitHostKey(key);
        const transport = transportFor(key);
        if (!transport.saveAbsolute) return Promise.reject(new Error("Standalone editing is unavailable."));
        return transport.saveAbsolute(raw, text, modifiedMs, bytes);
      },
      readRange: props.files.readRangeAbsolute
        ? (key, offset, maxBytes) => {
          const { raw } = splitHostKey(key);
          const transport = transportFor(key);
          if (!transport.readRangeAbsolute) return Promise.reject(new Error("Range reading is unavailable."));
          return transport.readRangeAbsolute(raw, offset, maxBytes);
        }
        : undefined,
      previewUrl: (key) => {
        const { raw } = splitHostKey(key);
        const transport = transportFor(key);
        if (!transport.previewUrlAbsolute) return Promise.reject(new Error("Preview is unavailable."));
        return transport.previewUrlAbsolute(raw);
      },
    }),
  });

  // Maintain one open-file watch stream per active host represented in openTabs.
  const watches = new Map<string, AsyncWatchHandle>();
  const activeHosts = computed(() => {
    const hosts = new Set<string>();
    for (const key of openTabs()) hosts.add(splitHostKey(key).hostId);
    return [...hosts].sort();
  });

  const activeEntry = computed(() => buffers.entry(activePath()));
  const find = createEditorFind();
  const goToLineOpen = signal(false);
  const pendingAnchors = createPendingAnchorTracker();
  const editorPrefs = {
    softWrap: () => store.settings.editorSoftWrap(),
    tabSize: () => store.settings.editorTabSize(),
    hardTabs: () => store.settings.editorHardTabs(),
    fontSize: () => store.settings.editorFontSize(),
    rulers: () => store.settings.editorRulers(),
    indentGuides: () => store.settings.editorIndentGuides(),
    autoClose: () => store.settings.editorAutoClose(),
    showWhitespaces: () => store.settings.editorShowWhitespaces(),
    autoSave: () => store.settings.editorAutoSave(),
  };

  const guard = createEditorLeaveGuard({
    buffers,
    active: isVisible,
    unsavedSignal: store.standaloneUnsaved,
    dirtyPathsSignal: store.standaloneDirtyPaths,
    leaveSignal: store.standaloneLeave,
    releaseLeave: store.releaseStandaloneEditor,
    closeTab: (path) => {
      store.session.pushClosedTab(STANDALONE_EDITOR_SCOPE, path);
      store.closeStandaloneTab(path);
    },
  });

  effect(() => {
    if (!isVisible()) return;
    const unregister = store.registerEditorTarget({
      save: () => {
        const path = activePath();
        if (path) void buffers.save(path);
      },
      find: () => {
        const current = activeEntry();
        if (current && !current.loading() && (
          (!current.fileNote() && !current.readOnly())
          || (current.isOversized() && buffers.hasReadRange())
        )) {
          const raw = splitHostKey(current.path).raw;
          if (current.previewMode() && !isSearchablePreviewKind(previewKind(raw))) {
            current.previewMode.set(false);
          }
          find.openWith();
        }
      },
      replace: () => {
        const current = activeEntry();
        if (!current || current.loading() || current.fileNote() || current.readOnly()) return;
        if (current.previewMode()) current.previewMode.set(false);
        find.openReplace();
      },
      goToLine: () => {
        const current = activeEntry();
        if (!current || current.loading() || current.fileNote() || current.readOnly()) return;
        if (current.previewMode()) current.previewMode.set(false);
        goToLineOpen.set(true);
      },
      stepTab: (delta) => {
        const next = nextTabInOrder(openTabs(), activePath(), delta);
        if (next) store.selectStandaloneTab(next);
      },
      reopenClosedTab: () => {
        const reopened = store.session.popClosedTab(STANDALONE_EDITOR_SCOPE);
        if (reopened) store.openEditorFile(reopened);
      },
      togglePreview: () => {
        const path = activePath();
        const current = activeEntry();
        if (path && isPreviewToggleablePath(path, current)) {
          current!.previewMode.update((value) => !value);
        }
      },
      closeActiveTab: () => {
        const path = activePath();
        if (path) guard.requestCloseTab(path);
        else store.closeEditor();
      },
      refresh: () => {
        for (const handle of watches.values()) handle.ensureAlive();
        buffers.invalidateAll();
      },
    });
    cleanup(unregister);
  });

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

  const canUseLocalAction = (key: string) => hostCapabilities(splitHostKey(key).hostId).canRevealInFinder;

  return <View testID="standalone-editor-panel" class="h-full min-h-0 flex-col">
    {/* Each host owns its watch effects for the lifetime of that keyed item.
        An outer effect would dispose those effects whenever the tab list changes. */}
    <Each of={activeHosts()} key={(hostId) => hostId}>{(hostId) => {
      const host = hostId();
      const handle = startOpenFileWatch({
        transport: transports.filesFor(host) ?? props.files,
        root: () => "",
        active: isVisible,
        paths: () => openTabs()
          .map(splitHostKey)
          .filter((item) => item.hostId === host)
          .map((item) => item.raw),
        onReady: (rawPaths) => buffers.invalidatePaths(rawPaths.map((p) => qualifyHostKey(host, p))),
        onChanged: (rawPaths) => buffers.invalidatePaths(rawPaths.map((p) => qualifyHostKey(host, p))),
      });
      watches.set(host, handle);
      cleanup(() => {
        watches.delete(host);
        handle.stop();
      });
      return null;
    }}</Each>
    <EditorDock
      scopeKey={() => STANDALONE_EDITOR_SCOPE}
      visible={isVisible}
      initialLayout={() => store.session.dockLayoutFor(STANDALONE_EDITOR_SCOPE)}
      onLayoutPersist={(layout) => store.session.setDockLayout(STANDALONE_EDITOR_SCOPE, layout)}
      openTabs={openTabs}
      activePath={activePath}
      pinnedTabs={() => store.session.pinnedTabsFor(STANDALONE_EDITOR_SCOPE)}
      onTogglePinTab={(id) => store.session.togglePinnedTab(STANDALONE_EDITOR_SCOPE, id)}
      buffers={buffers}
      find={find}
      editorPrefs={editorPrefs}
      onGoToLine={() => goToLineOpen.set(true)}
      testPrefix="standalone"
      editorTestID="standalone-editor"
      emptyText="No file open."
      hostLabel={resolveHostLabel}
      trailingActions={() => <>
        <If when={!!props.files.pickFile}>
          <IconButton icon="plus" label="Open file…" testID="standalone-open-file" onPress={pickAdditionalFile} />
        </If>
        <IconButton icon="close" label="Close editor" testID="standalone-close" onPress={store.closeEditor} />
      </>}
      onSelectTab={store.selectStandaloneTab}
      onOpenTab={store.openEditorFile}
      linkSchemes={() => store.linkSchemes()}
      pendingAnchors={pendingAnchors}
      onLinkNotice={props.notify}
      onOpenMarkdownFileLink={(request, hostId) => openStandaloneMarkdownFileLink({
        request,
        hostId,
        transport: transports.filesFor(hostId) ?? props.files,
        buffers,
        anchors: pendingAnchors,
        notify: props.notify,
        setPreviewMode: store.setStandalonePreviewMode,
        openFile: store.openEditorFile,
      })}
      onReorderTabs={(paths) => store.setStandaloneTabs(paths, activePath())}
      onRequestCloseTab={guard.requestCloseTab}
      onRequestCloseTabs={guard.requestCloseTabs}
      onOpenWithDefaultApp={props.files.openWithDefaultAppAbsolute
        ? (key) => {
          const { raw } = splitHostKey(key);
          const transport = transportFor(key);
          if (!canUseLocalAction(key) || !transport.openWithDefaultAppAbsolute) return;
          void run("Could not open file", () => transport.openWithDefaultAppAbsolute!(raw));
        }
        : undefined}
      canOpenWithDefaultApp={(key) => canUseLocalAction(key) && !!transportFor(key).openWithDefaultAppAbsolute}
      onRevealInFinder={props.files.revealAbsolute
        ? (key) => {
          const { raw } = splitHostKey(key);
          const transport = transportFor(key);
          if (!canUseLocalAction(key) || !transport.revealAbsolute) return;
          void run("Could not reveal file", () => transport.revealAbsolute!(raw));
        }
        : undefined}
      canRevealInFinder={(key) => canUseLocalAction(key) && !!transportFor(key).revealAbsolute}
      onDownload={(key) => {
        const { hostId, raw } = splitHostKey(key);
        if (hostId !== "local") void promptAndDownload({ hostId, root: "", remotePath: raw, isDir: false, notify: props.notify });
      }}
      canDownload={(key) => splitHostKey(key).hostId !== "local"}
      onCopyPath={(key) => {
        const { raw } = splitHostKey(key);
        void run("Could not copy path", async () => { await Clipboard.writeText(raw); });
      }}
      getPreviewScroll={(path) => store.session.previewScrollFor(STANDALONE_EDITOR_SCOPE, path)}
      onPreviewScrollChange={(path, y) => store.session.setPreviewScroll(STANDALONE_EDITOR_SCOPE, path, y)}
      getEditorScroll={(path) => store.session.editorScrollFor(STANDALONE_EDITOR_SCOPE, path)}
      onEditorScrollChange={(path, offset) => store.session.setEditorScroll(STANDALONE_EDITOR_SCOPE, path, offset)} />
    <EditorStatusBar path={activePath} entry={activeEntry} settings={store.settings} hostLabel={resolveHostLabel}
      onGoToLine={() => goToLineOpen.set(true)} testID="standalone-statusbar" />
    <LeaveDialog open={guard.confirmDiscard} pending={guard.pending}
      dirtyCount={() => buffers.dirtyPaths().length} testPrefix="standalone"
      onKeepEditing={guard.keepEditing} onDiscard={guard.discardAndContinue}
      onSave={() => { void guard.saveAndContinue(); }} />
    <GoToLineDialog open={goToLineOpen} onClose={() => goToLineOpen.set(false)}
      onJump={(line, column) => { jumpEditorToLine(activeEntry(), line, column); }} />
  </View>;
}
