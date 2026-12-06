import { computed, effect, signal, View } from "nsh";
import type { EditorRef } from "nsh/base";
import { qualifyHostKey, splitHostKey } from "../../hosts";
import { Action } from "../../shared/controls";
import { slugifyId } from "../../shared/format";
import { Type } from "../../shared/type";
import type { EditorScrollOffset } from "../../state/session";
import { FilePreview, previewKind } from "../FilePreview";
import { isSearchablePreviewKind } from "../preview-find";
import type { PendingAnchorTracker } from "../preview-link-nav";
import type { MarkdownFileOpenRequest } from "../preview-links";
import type { EditorGitLensPaneAdapter } from "../git-lens";
import { EditorBreadcrumbs, type EditorNavigationPaneAdapter } from "../navigation";
import type { BufferEntry, BufferStore } from "./buffer-store";
import { DiskCompareDialog } from "./DiskCompareDialog";
import { EditorConflictBanner } from "./EditorConflictBanner";
import { EditorFindBar, type EditorFindState, type PreviewFindTarget } from "./EditorFindBar";
import { LargeFileViewer } from "./LargeFileViewer";
import { MountedEditor, type EditorDisplayPrefs } from "./MountedEditor";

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
  const { hostId: tabHostId, raw: rawPath } = splitHostKey(id);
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

  return <View class="relative h-full min-h-0 flex-col bg-terminal-background"
    onLayout={({ bounds }) => {
      if (paneWidth() !== bounds.size.width) paneWidth.set(bounds.size.width);
    }}
    onTouchStartCapture={() => { if (props.activePath() !== id) props.onSelectTab(id); }}>
    <If when={isVisible() && !!entry() && entry()!.isLoaded() && !entry()!.loading() && !entry()!.fileNote() && !entry()!.readOnly() && !entry()!.previewMode()}>
      <EditorBreadcrumbs
        path={id}
        line={() => entry()!.cursor().line}
        symbols={nav() ? () => nav()!.symbols() : undefined}
        canBack={nav() ? () => nav()!.canBack() : undefined}
        canForward={nav() ? () => nav()!.canForward() : undefined}
        onRevealDirectory={props.onRevealDirectory}
        onRevealFile={props.onRevealInFiles}
        onOpenOutline={nav() ? () => nav()!.onOpenOutline() : undefined}
        onBack={nav() ? () => nav()!.onBack() : undefined}
        onForward={nav() ? () => nav()!.onForward() : undefined} />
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
      <MountedEditor id={id} entry={entry()!}
        testID={isActive() ? props.editorTestID : `${props.editorTestID}-${slug}`}
        isActive={() => isVisible() && isActive()} find={props.find}
        prefs={props.editorPrefs}
        gitLens={props.gitLensFor?.(id, entry()!)}
        navigation={nav()}
        onGoToLine={props.onGoToLine}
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
