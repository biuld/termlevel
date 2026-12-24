import { Clipboard, computed, effect, signal, View, type JSX } from "nsh";
import type { EditorRef } from "nsh/base";
import { qualifyHostKey, splitHostKey } from "../../hosts";
import { Action, IconButton } from "../../shared/controls";
import { errorMessage, slugifyId } from "../../shared/format";
import { Type } from "../../shared/type";
import type { EditorScrollOffset } from "../../state";
import { FilePreview, previewKind } from "../preview";
import { isSearchablePreviewKind } from "../preview";
import type { PendingAnchorTracker } from "../preview";
import type { MarkdownFileOpenRequest } from "../preview";
import type { EditorGitLensPaneAdapter } from "../git";
import { EditorBreadcrumbs, type EditorNavigationPaneAdapter } from "../navigation";
import { normalizeToLf, type BufferEntry, type BufferStore } from "./buffer-store";
import { ClipboardCompareDialog } from "./ClipboardCompareDialog";
import { canTogglePreview } from "./dock";
import { DiskCompareDialog } from "./DiskCompareDialog";
import { EditorConflictBanner } from "./EditorConflictBanner";
import { EditorFindBar, type EditorFindState, type PreviewFindTarget } from "./EditorFindBar";
import { LargeFileViewer } from "./LargeFileViewer";
import { MountedEditor, type EditorDisplayPrefs } from "./MountedEditor";
import { unwrapWorktreePath } from "./tabs";

export interface EditorPaneContentProps {
  id: string;
  buffers: BufferStore;
  find: EditorFindState;
  activePath: () => string | null;
  visible?: () => boolean;
  testPrefix: "files" | "standalone";
  editorTestID: string;
  editorPrefs?: EditorDisplayPrefs;
  gitLensFor?: (path: string, entry: BufferEntry) => EditorGitLensPaneAdapter | undefined;
  navigationFor?: (path: string, entry: BufferEntry) => EditorNavigationPaneAdapter | undefined;
  renderFileToolbarExtra?: (path: string) => JSX.Element | null;
  onOpenSidePreview?: (path: string) => void;
  onRevealInFiles?: (path: string) => void;
  onRevealDirectory?: (dirPath: string) => void;
  onGoToLine?: () => void;
  onSelectTab: (id: string) => void;
  onOpenTab?: (path: string) => void;
  onOpenMarkdownFileLink?: (request: MarkdownFileOpenRequest, hostId: string) => void | Promise<void>;
  onOpenExternalUrl?: (url: string) => void | Promise<void>;
  onLinkNotice?: (level: "info" | "error", title: string, body: string) => void;
  linkSchemes?: () => string;
  pendingAnchors?: PendingAnchorTracker;
  onOpenWithDefaultApp?: (path: string) => void;
  canOpenWithDefaultApp?: (path: string) => boolean;
  getPreviewScroll?: (path: string) => number;
  onPreviewScrollChange?: (path: string, y: number) => void;
  getEditorScroll?: (path: string) => EditorScrollOffset | undefined;
  onEditorScrollChange?: (path: string, offset: EditorScrollOffset) => void;
}

/** Renders the body of one real-file tab inside `EditorDock` (loading, note, preview, or source editor). */
export function EditorPaneContent(props: EditorPaneContentProps) {
  const id = props.id;
  const { hostId: tabHostId, raw: rawPath } = splitHostKey(unwrapWorktreePath(id));
  const slug = slugifyId(id);
  const entry = computed(() => props.buffers.entry(id));
  const isActive = () => props.activePath() === id;
  const isVisible = () => props.visible ? props.visible() : true;
  const allowOpenWith = () => !!props.onOpenWithDefaultApp && (props.canOpenWithDefaultApp?.(id) ?? true);
  const openExternal = () => props.onOpenWithDefaultApp?.(id);
  const paneWidth = signal(0);
  const previewFindTarget = signal<PreviewFindTarget | null>(null);
  const largeFileEditorRef = signal<EditorRef | null>(null);
  const compareOpen = signal(false);
  const compareLoading = signal(false);
  const compareError = signal("");
  const compareDiskText = signal<string | null>(null);
  let compareGen = 0;
  const openCompareWithDisk = () => {
    const current = entry();
    if (!current) return;
    const tokenId = ++compareGen;
    compareOpen.set(true);
    compareLoading.set(true);
    compareError.set("");
    compareDiskText.set(null);
    void current.readDiskSnapshot().then((snapshot) => {
      if (tokenId !== compareGen) return;
      compareDiskText.set(snapshot.text);
      compareError.set(snapshot.error ?? "");
      compareLoading.set(false);
    });
  };
  const closeCompare = () => {
    compareGen++;
    compareOpen.set(false);
  };
  const clipOpen = signal(false);
  const clipSelectionOnly = signal(false);
  const clipLoading = signal(false);
  const clipError = signal("");
  const clipText = signal<string | null>(null);
  const clipTargetText = signal("");
  let clipGen = 0;
  const openCompareWithClipboard = (selectionOnly: boolean) => {
    const current = entry();
    if (!current) return;
    const tokenId = ++clipGen;
    clipSelectionOnly.set(selectionOnly);
    clipOpen.set(true);
    clipLoading.set(true);
    clipError.set("");
    clipText.set(null);
    const edRef = current.editor();
    const readTarget = selectionOnly && edRef
      ? edRef.selectedText().then((sel) => sel || current.text())
      : Promise.resolve(current.text());
    void Promise.all([Clipboard.readText(), readTarget]).then(([clip, target]) => {
      if (tokenId !== clipGen) return;
      clipText.set(normalizeToLf(clip ?? ""));
      clipTargetText.set(normalizeToLf(target));
      clipLoading.set(false);
    }).catch((err) => {
      if (tokenId !== clipGen) return;
      clipError.set(errorMessage(err, "Could not read clipboard text."));
      clipLoading.set(false);
    });
  };
  const closeClipboardCompare = () => {
    clipGen++;
    clipOpen.set(false);
  };
  const searchablePreview = () => isSearchablePreviewKind(previewKind(rawPath));
  const isSvg = rawPath.toLowerCase().endsWith(".svg");
  const resolvedPreviewUrl = computed(() => {
    const current = entry();
    if (!current || !current.previewMode()) return "";
    if (isSvg && !current.readOnly() && (current.dirty() || !current.previewUrl() || current.diskVersion() > 1)) {
      return `data:image/svg+xml,${encodeURIComponent(current.text())}`;
    }
    return current.previewUrl();
  });
  effect(() => {
    if (isVisible()) entry()?.ensureLoaded();
  });

  const nav = computed(() => {
    const current = entry();
    return current ? props.navigationFor?.(id, current) : undefined;
  });

  const showPreview = () => canTogglePreview(id, entry());
  const showSave = () => !!entry() && !entry()!.readOnly() && entry()!.dirty();
  const canFind = () => !!entry() && !entry()!.loading() && (
    (!entry()!.fileNote() && !entry()!.readOnly())
    || (entry()!.isOversized() && props.buffers.hasReadRange())
  );
  const hasPaneActions = () => !!props.renderFileToolbarExtra || showPreview() || showSave() || (canFind() && isActive());

  const showSourceLine = () => !!entry() && entry()!.isLoaded() && !entry()!.loading() && !entry()!.fileNote() && !entry()!.readOnly() && !entry()!.previewMode();

  return <View class="relative h-full min-h-0 flex-col bg-terminal-background"
    onLayout={({ bounds }) => {
      if (paneWidth() !== bounds.size.width) paneWidth.set(bounds.size.width);
    }}
    onTouchStartCapture={() => { if (props.activePath() !== id) props.onSelectTab(id); }}>
    <If when={isVisible()}>
      <EditorBreadcrumbs
        path={id}
        line={() => showSourceLine() ? entry()!.cursor().line : 0}
        symbols={nav() ? () => nav()!.symbols() : undefined}
        canBack={nav() ? () => nav()!.canBack() : undefined}
        canForward={nav() ? () => nav()!.canForward() : undefined}
        onRevealDirectory={props.onRevealDirectory}
        onRevealFile={props.onRevealInFiles}
        onOpenOutline={nav() ? () => nav()!.onOpenOutline() : undefined}
        onBack={nav() ? () => nav()!.onBack() : undefined}
        onForward={nav() ? () => nav()!.onForward() : undefined}
        hasActions={hasPaneActions}>
        {props.renderFileToolbarExtra?.(id)}
        <If when={showPreview()}>
          <IconButton compact icon="eye" label={entry()?.previewMode() ? "Edit source" : "Preview"}
            testID={isActive() ? `${props.testPrefix}-preview-toggle` : `${props.testPrefix}-preview-toggle-${slug}`}
            tooltipPlacement="bottom" selected={!!entry()?.previewMode()}
            onPress={() => entry()?.previewMode.update((value) => !value)} />
          <If when={!!props.onOpenSidePreview}>
            <IconButton compact icon="splitRight" label="Open preview to the side"
              testID={isActive() ? `${props.testPrefix}-split-preview` : `${props.testPrefix}-split-preview-${slug}`}
              tooltipPlacement="bottom"
              onPress={() => props.onOpenSidePreview?.(id)} />
          </If>
        </If>
        <If when={showSave()}>
          <IconButton compact icon="save" label="Save file"
            testID={isActive() ? `${props.testPrefix}-save` : `${props.testPrefix}-save-${slug}`}
            tooltipPlacement="bottom" disabled={!!entry()?.saving()}
            onPress={() => { void props.buffers.save(id); }} />
        </If>
        <If when={canFind() && isActive()}>
          <IconButton compact icon="search" label={props.find.open() ? "Close find" : "Find in file"}
            testID={`${props.testPrefix}-find`} tooltipPlacement="bottom" selected={props.find.open()}
            onPress={() => {
              if (props.find.open()) {
                props.find.close();
              } else {
                if (entry()?.previewMode() && !isSearchablePreviewKind(previewKind(rawPath))) {
                  entry()?.previewMode.set(false);
                }
                props.find.openWith();
              }
            }} />
        </If>
      </EditorBreadcrumbs>
    </If>
    <View class="relative min-h-0 flex-1 flex-col">
    <If when={isVisible() && (!entry() || !entry()!.isLoaded() || entry()!.loading())}>
      <View class="flex-1 items-center justify-center">
        <Type role="body" tone="muted-foreground">Loading file…</Type>
      </View>
    </If>
    <If when={isVisible() && !!entry() && entry()!.isLoaded() && !entry()!.loading() && entry()!.isOversized() && props.buffers.hasReadRange()}>
      <LargeFileViewer
        id={id}
        totalBytes={entry()!.savedBytes()}
        readRange={(offset, maxBytes) => props.buffers.readRange(id, offset, maxBytes)}
        isActive={() => isVisible() && isActive()}
        find={props.find}
        onEditorRef={(ref) => largeFileEditorRef.set(ref)}
        fontSize={props.editorPrefs?.fontSize?.()}
        softWrap={props.editorPrefs?.softWrap()}
        tabSize={props.editorPrefs?.tabSize()}
        showWhitespaces={props.editorPrefs?.showWhitespaces()}
        openWith={allowOpenWith() ? openExternal : undefined} />
    </If>
    <If when={isVisible() && !!entry() && entry()!.isLoaded() && !entry()!.loading() && !!entry()!.fileNote() && !(entry()!.isOversized() && props.buffers.hasReadRange())}>
      <View class="flex-1 items-center justify-center gap-2 px-6">
        <Type role="body" tone="muted-foreground" class="text-center">
          {!allowOpenWith() && entry()!.fileNote() === "This file is binary. Open it with the default app."
            ? "This binary file cannot be edited on a remote host."
            : entry()!.fileNote()}
        </Type>
        <If when={allowOpenWith()}>
          <Action testID={isActive() ? `${props.testPrefix}-open-with` : `${props.testPrefix}-open-with-${slug}`}
            onPress={openExternal}>Open with default app</Action>
        </If>
      </View>
    </If>
    <If when={isVisible() && !!entry() && entry()!.isLoaded() && !entry()!.loading() && !entry()!.fileNote() && entry()!.previewMode()}>
      <FilePreview kind={previewKind(rawPath)}
        filePath={rawPath}
        active={isActive()}
        url={resolvedPreviewUrl()}
        text={entry()!.text()}
        refreshKey={props.buffers.previewRevision() + entry()!.diskVersion()}
        getScrollY={props.getPreviewScroll ? () => props.getPreviewScroll!(id) : undefined}
        onScrollChange={props.onPreviewScrollChange ? (y) => props.onPreviewScrollChange!(id, y) : undefined}
        resolvePreviewUrl={props.buffers.resolvePreviewUrl
          ? (target) => props.buffers.resolvePreviewUrl!(qualifyHostKey(tabHostId, target))
          : undefined}
        linkSchemes={props.linkSchemes?.()}
        pendingAnchor={props.pendingAnchors?.forPath(id) ?? null}
        onConsumePendingAnchor={props.pendingAnchors ? (nonce) => props.pendingAnchors!.consume(id, nonce) : undefined}
        onOpenTab={props.onOpenTab
          ? (target) => props.onOpenTab!(qualifyHostKey(tabHostId, target))
          : undefined}
        onOpenFileLink={props.onOpenMarkdownFileLink
          ? (request) => props.onOpenMarkdownFileLink!(request, tabHostId)
          : undefined}
        onOpenExternalUrl={props.onOpenExternalUrl}
        onLinkNotice={props.onLinkNotice}
        find={props.find}
        onRegisterFindTarget={(target) => previewFindTarget.set(target)}
        openWith={allowOpenWith() ? openExternal : undefined} />
    </If>
    <If when={(isVisible() || !!entry()?.dirty()) && !!entry() && entry()!.isLoaded() && !entry()!.loading() && !entry()!.fileNote() && !entry()!.readOnly() && !entry()!.previewMode()}>
      <If when={entry()!.diskConflict()}>
        <EditorConflictBanner
          saving={entry()!.saving()}
          onCompare={openCompareWithDisk}
          onReload={() => { closeCompare(); props.buffers.reload(id, { force: true }); }}
          onOverwrite={() => { closeCompare(); void props.buffers.overwriteDisk(id); }}
          onDismiss={() => entry()!.diskConflict.set(false)} />
      </If>
      <DiskCompareDialog
        open={compareOpen()}
        path={rawPath}
        loading={compareLoading()}
        error={compareError()}
        diskText={compareDiskText()}
        localText={entry()!.text()}
        saving={entry()!.saving()}
        onReload={() => { closeCompare(); props.buffers.reload(id, { force: true }); }}
        onOverwrite={() => { closeCompare(); void props.buffers.overwriteDisk(id); }}
        onClose={closeCompare} />
      <ClipboardCompareDialog
        open={clipOpen()}
        path={rawPath}
        selectionOnly={clipSelectionOnly()}
        loading={clipLoading()}
        error={clipError()}
        clipboardText={clipText()}
        editorText={clipTargetText()}
        onClose={closeClipboardCompare} />
      <MountedEditor id={id} entry={entry()!}
        testID={isActive() ? props.editorTestID : `${props.editorTestID}-${slug}`}
        isActive={() => isVisible() && isActive()} find={props.find}
        prefs={props.editorPrefs}
        gitLens={props.gitLensFor?.(id, entry()!)}
        navigation={nav()}
        onGoToLine={props.onGoToLine}
        onCompareWithClipboard={openCompareWithClipboard}
        getScroll={props.getEditorScroll ? () => props.getEditorScroll!(id) : undefined}
        onScrollChange={props.onEditorScrollChange ? (offset) => props.onEditorScrollChange!(id, offset) : undefined}
        onSelect={() => props.onSelectTab(id)} />
    </If>
    <If when={isVisible() && isActive() && !!entry() && (
      (!entry()!.readOnly() && (!entry()!.previewMode() || searchablePreview()))
      || (entry()!.isOversized() && props.buffers.hasReadRange())
    )}>
      <EditorFindBar state={props.find} panelId={id}
        editor={() => entry()?.isOversized() ? largeFileEditorRef() : (entry()?.previewMode() ? null : (entry()?.editor() ?? null))}
        previewTarget={() => (entry()?.previewMode() && searchablePreview()) ? previewFindTarget() : null}
        selectedText={() => entry()?.isOversized() ? "" : (entry()?.selectedText() ?? "")}
        readOnly={() => !!entry()?.readOnly()} paneWidth={paneWidth} />
    </If>
    </View>
  </View>;
}
