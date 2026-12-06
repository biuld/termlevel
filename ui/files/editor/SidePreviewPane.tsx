import { computed, effect, View } from "nsh";
import { qualifyHostKey, splitHostKey } from "../../hosts";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";
import { FilePreview, previewKind } from "../FilePreview";
import type { PendingAnchorTracker } from "../preview-link-nav";
import type { MarkdownFileOpenRequest } from "../preview-links";
import type { BufferStore } from "./buffer-store";

/**
 * Live side-by-side preview pane (`\0preview\0<path>`) bound reactively to the
 * source file's `BufferEntry`, updating in real time as the user types in the sibling pane.
 */
export function SidePreviewPane(props: {
  sourcePath: string;
  tabId: string;
  active: () => boolean;
  visible: () => boolean;
  buffers: BufferStore;
  linkSchemes?: () => string;
  pendingAnchors?: PendingAnchorTracker;
  onOpenTab?: (path: string) => void;
  onOpenMarkdownFileLink?: (request: MarkdownFileOpenRequest, hostId: string) => void | Promise<void>;
  onOpenExternalUrl?: (url: string) => void | Promise<void>;
  onLinkNotice?: (level: "info" | "error", title: string, body: string) => void;
  onOpenWithDefaultApp?: (path: string) => void;
  canOpenWithDefaultApp?: (path: string) => boolean;
  getPreviewScroll?: (path: string) => number;
  onPreviewScrollChange?: (path: string, y: number) => void;
}) {
  const { hostId: tabHostId, raw: rawPath } = splitHostKey(props.sourcePath);
  const entry = computed(() => props.buffers.entry(props.sourcePath));
  const isSvg = rawPath.toLowerCase().endsWith(".svg");
  const resolvedUrl = computed(() => {
    const current = entry();
    if (!current) return "";
    if (isSvg && !current.readOnly() && (current.dirty() || !current.previewUrl() || current.diskVersion() > 1)) {
      return `data:image/svg+xml,${encodeURIComponent(current.text())}`;
    }
    return current.previewUrl();
  });

  effect(() => {
    if (props.visible()) entry()?.ensureLoaded();
  });

  const allowOpenWith = () => !!props.onOpenWithDefaultApp && (props.canOpenWithDefaultApp?.(props.sourcePath) ?? true);

  return <View testID="side-preview-pane" class="relative h-full min-h-0 flex-col bg-terminal-background">
    <View class="h-7 shrink-0 flex-row items-center gap-2 border-b border-border px-2.5">
      <MaterialFileIcon path={rawPath} size={14} />
      <Type role="caption" family="mono" tone="muted-foreground" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">
        {rawPath}
      </Type>
      <Type role="caption" tone="subtle-foreground" class="shrink-0">Live preview</Type>
    </View>
    <If when={!entry() || !entry()!.isLoaded() || entry()!.loading()}>
      <View class="flex-1 items-center justify-center">
        <Type role="body" tone="muted-foreground">Loading live preview…</Type>
      </View>
    </If>
    <If when={!!entry() && entry()!.isLoaded() && !entry()!.loading() && !!entry()!.fileNote()}>
      <View class="flex-1 items-center justify-center px-6">
        <Type role="body" tone="muted-foreground" class="text-center">{entry()!.fileNote()}</Type>
      </View>
    </If>
    <If when={!!entry() && entry()!.isLoaded() && !entry()!.loading() && !entry()!.fileNote()}>
      <FilePreview kind={previewKind(rawPath)}
        filePath={rawPath}
        active={props.active()}
        url={resolvedUrl()}
        text={entry()!.text()}
        refreshKey={props.buffers.previewRevision() + entry()!.diskVersion()}
        getScrollY={props.getPreviewScroll ? () => props.getPreviewScroll!(props.tabId) : undefined}
        onScrollChange={props.onPreviewScrollChange ? (y) => props.onPreviewScrollChange!(props.tabId, y) : undefined}
        resolvePreviewUrl={props.buffers.resolvePreviewUrl
          ? (target) => props.buffers.resolvePreviewUrl!(qualifyHostKey(tabHostId, target))
          : undefined}
        linkSchemes={props.linkSchemes?.()}
        pendingAnchor={props.pendingAnchors?.forPath(props.sourcePath) ?? null}
        onConsumePendingAnchor={props.pendingAnchors ? (nonce) => props.pendingAnchors!.consume(props.sourcePath, nonce) : undefined}
        onOpenTab={props.onOpenTab ? (target) => props.onOpenTab!(qualifyHostKey(tabHostId, target)) : undefined}
        onOpenFileLink={props.onOpenMarkdownFileLink
          ? (request) => props.onOpenMarkdownFileLink!(request, tabHostId)
          : undefined}
        onOpenExternalUrl={props.onOpenExternalUrl}
        onLinkNotice={props.onLinkNotice}
        openWith={allowOpenWith() ? () => props.onOpenWithDefaultApp?.(props.sourcePath) : undefined} />
    </If>
  </View>;
}
