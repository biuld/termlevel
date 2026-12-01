import { batch, cleanup, colorScheme, computed, effect, Scroll, signal, token, untracked, Video, View } from "nsh";
import { TextView, type TextViewCustomNode, type TextViewDocument, type TextViewImage } from "nsh/base";
import { Mermaid } from "termlevel/native";
import { Action, createScrollTooltipHandler, dismissTooltipsOnScroll } from "../shared/controls";
import { Type } from "../shared/type";
import type { EditorFindState, PreviewFindTarget } from "./editor/EditorFindBar";
import { ImageLightbox, ZoomableImageView, type LightboxImage } from "./ImageViewer";
import { MarkdownAnchor, MarkdownFigure, MarkdownFindMatch, MermaidCard, type MermaidBlockState } from "./MarkdownMedia";
import { createPreviewFindController, isSearchablePreviewKind } from "./preview-find";
import { collectLightboxGallery } from "./preview-gallery";
import {
  collectDocumentImages,
  isLocalImageReference,
  promoteBlockImages,
  resolveDocumentImagePath,
  rewriteDocumentImages,
} from "./preview-images";
import { createPreviewAnchorRegistry, dispatchMarkdownLink } from "./preview-link-nav";
import { injectDocumentAnchors, parsePreviewDocument, type MarkdownFileOpenRequest } from "./preview-links";
import {
  collectMermaidBlocks,
  createStandaloneMermaidState,
  promoteMermaidBlocks,
  toRenderedMermaid,
  type MermaidRenderer,
} from "./preview-mermaid";
import { createPreviewScrollState } from "./preview-scroll";

export type PreviewKind = "image" | "video" | "audio" | "markdown" | "html" | "mermaid" | "text";

export function previewKind(path: string): PreviewKind {
  const name = path.toLowerCase();
  const extension = name.slice(name.lastIndexOf(".") + 1);
  if (["png", "jpg", "jpeg", "gif", "webp", "avif", "heic", "heif", "bmp", "tif", "tiff", "ico", "svg"].includes(extension)) return "image";
  if (["mp4", "m4v", "mov", "webm", "mkv", "avi"].includes(extension)) return "video";
  if (["mp3", "m4a", "aac", "wav", "ogg", "oga", "opus", "flac", "aif", "aiff", "caf"].includes(extension)) return "audio";
  if (["md", "markdown", "mdown", "mkd", "mkdn"].includes(extension)) return "markdown";
  if (["html", "htm"].includes(extension)) return "html";
  if (["mmd", "mermaid"].includes(extension)) return "mermaid";
  return "text";
}

export function FilePreview(props: {
  kind: PreviewKind;
  filePath?: string;
  active?: boolean;
  url: string;
  text: string;
  getScrollY?: () => number;
  onScrollChange?: (y: number) => void;
  resolvePreviewUrl?: (path: string) => Promise<string> | undefined;
  renderMermaid?: MermaidRenderer;
  linkSchemes?: string;
  pendingAnchor?: { anchor: string; nonce: number } | null;
  onConsumePendingAnchor?: (nonce: number) => void;
  onOpenTab?: (path: string) => void;
  onOpenFileLink?: (request: MarkdownFileOpenRequest) => void | Promise<void>;
  onOpenExternalUrl?: (url: string) => void | Promise<void>;
  onLinkNotice?: (level: "info" | "error", title: string, body: string) => void;
  find?: EditorFindState;
  onRegisterFindTarget?: (target: PreviewFindTarget | null) => void;
  openWith?: () => void;
}) {
  const error = signal("");
  const loaded = signal(false);
  const resolvedImages = signal<ReadonlyMap<string, string>>(new Map());
  const failedImages = signal<ReadonlySet<string>>(new Set());
  const mermaidStates = signal<ReadonlyMap<string, MermaidBlockState>>(new Map());
  const lightboxIndex = signal<number | null>(null);
  const fallbackImage = signal<LightboxImage | null>(null);
  let attemptedImages = new Set<string>();
  let attemptedMermaid = new Set<string>();
  let imageScope = "";
  let mermaidScope = "";
  let generation = 0;
  let mermaidGen = 0;
  let alive = true;
  cleanup(() => { alive = false; generation++; mermaidGen++; });

  const textScroll = createPreviewScrollState({
    getScrollY: () => props.getScrollY?.() ?? 0,
    onScrollChange: props.onScrollChange,
    active: () => props.active ?? true,
    onScrollTooltip: createScrollTooltipHandler(),
    onDismissTooltips: dismissTooltipsOnScroll,
  });
  const anchors = createPreviewAnchorRegistry(textScroll);

  const renderMermaidSvg: MermaidRenderer = (source, dark) =>
    props.renderMermaid ? props.renderMermaid(source, dark) : Mermaid.renderSvg(source, dark);

  effect(() => {
    props.url; props.kind; props.filePath;
    error.set("");
    loaded.set(false);
    lightboxIndex.set(null);
    fallbackImage.set(null);
    textScroll.resetForDocument();
  });

  effect(() => {
    const req = props.pendingAnchor;
    if (!req) { anchors.clearPending(); return; }
    anchors.schedulePending(req.anchor, () => props.onConsumePendingAnchor?.(req.nonce));
  });

  const debouncedText = signal(props.text);
  let textTimer: ReturnType<typeof setTimeout> | null = null;
  let textScope = `${props.kind}\0${props.filePath ?? ""}`;
  cleanup(() => { if (textTimer) clearTimeout(textTimer); });
  effect(() => {
    const next = props.text;
    const scope = `${props.kind}\0${props.filePath ?? ""}`;
    if (textTimer) { clearTimeout(textTimer); textTimer = null; }
    if (scope !== textScope || next === untracked(debouncedText)) {
      textScope = scope;
      debouncedText.set(next);
      return;
    }
    textTimer = setTimeout(() => { textTimer = null; debouncedText.set(next); }, 80);
  });

  const parsedDocument = computed<TextViewDocument | null>(() => {
    if (props.kind === "markdown" || props.kind === "html") {
      return parsePreviewDocument(props.kind, debouncedText());
    }
    return null;
  });

  const promotedDocument = computed<TextViewDocument | null>(() => {
    const doc = parsedDocument();
    if (!doc) return null;
    return injectDocumentAnchors(promoteMermaidBlocks(promoteBlockImages(doc)));
  });

  // Only inline images left after figure promotion need AST URL rewriting.
  const hasInlineLocalImages = computed(() => {
    const doc = promotedDocument();
    if (!doc) return false;
    return collectDocumentImages(doc).some((img) => isLocalImageReference(img.src));
  });

  effect(() => {
    const doc = parsedDocument();
    const docPath = props.filePath ?? "";
    const resolver = props.resolvePreviewUrl;
    const scope = `${props.kind}\0${docPath}`;
    if (scope !== imageScope) {
      imageScope = scope;
      generation++;
      attemptedImages = new Set<string>();
      untracked(() => {
        batch(() => {
          if (resolvedImages().size > 0) resolvedImages.set(new Map());
          if (failedImages().size > 0) failedImages.set(new Set());
        });
      });
    }
    if (!doc) return;
    const images = collectDocumentImages(doc);
    const activeSources = new Set(images.map((image) => image.src));
    // Prune image entries removed during edits so caches stay bounded.
    untracked(() => {
      for (const key of attemptedImages) {
        if (!activeSources.has(key)) attemptedImages.delete(key);
      }
      const curResolved = resolvedImages();
      if ([...curResolved.keys()].some((key) => !activeSources.has(key))) {
        const pruned = new Map<string, string>();
        for (const [k, v] of curResolved) if (activeSources.has(k)) pruned.set(k, v);
        resolvedImages.set(pruned);
      }
      const curFailed = failedImages();
      if ([...curFailed].some((key) => !activeSources.has(key))) {
        const pruned = new Set<string>();
        for (const k of curFailed) if (activeSources.has(k)) pruned.add(k);
        failedImages.set(pruned);
      }
    });

    const pendingTargets: Array<{ rawSrc: string; targetPath: string }> = [];
    const immediateFailed: string[] = [];
    for (const image of images) {
      const rawSrc = image.src;
      if (attemptedImages.has(rawSrc) || !isLocalImageReference(rawSrc)) continue;
      attemptedImages.add(rawSrc);
      const targetPath = docPath ? resolveDocumentImagePath(docPath, rawSrc) : null;
      if (!targetPath || !resolver) {
        immediateFailed.push(rawSrc);
        continue;
      }
      pendingTargets.push({ rawSrc, targetPath });
    }
    if (immediateFailed.length > 0) {
      failedImages.update((current) => {
        const next = new Set(current);
        for (const rawSrc of immediateFailed) next.add(rawSrc);
        return next;
      });
    }
    if (pendingTargets.length === 0 || !resolver) return;

    const tokenId = generation;
    // Resolve local images with bounded concurrency (2) and flush updates in a
    // single batch so multi-image documents do not flood INTERACTIVE_POOL or
    // trigger O(N^2) TextView AST rewrites.
    void (async () => {
      const found = new Map<string, string>();
      const failed: string[] = [];
      let cursor = 0;
      const worker = async () => {
        while (cursor < pendingTargets.length && alive && tokenId === generation) {
          const item = pendingTargets[cursor++];
          try {
            const pending = resolver(item.targetPath);
            const url = pending ? await pending : "";
            if (!alive || tokenId !== generation) return;
            if (url) found.set(item.rawSrc, url);
            else failed.push(item.rawSrc);
          } catch {
            if (!alive || tokenId !== generation) return;
            failed.push(item.rawSrc);
          }
        }
      };
      const workers = Math.min(2, pendingTargets.length);
      await Promise.all(Array.from({ length: workers }, () => worker()));
      if (!alive || tokenId !== generation) return;
      batch(() => {
        if (found.size > 0) {
          resolvedImages.update((current) => {
            const next = new Map(current);
            for (const [k, v] of found) next.set(k, v);
            return next;
          });
        }
        if (failed.length > 0) {
          failedImages.update((current) => {
            const next = new Set(current);
            for (const k of failed) next.add(k);
            return next;
          });
        }
      });
    })();
  });

  effect(() => {
    const doc = parsedDocument();
    const dark = colorScheme() === "dark";
    const scope = `${props.kind}\0${props.filePath ?? ""}\0${dark ? "dark" : "light"}`;
    if (scope !== mermaidScope) {
      mermaidScope = scope;
      mermaidGen++;
      attemptedMermaid = new Set<string>();
      untracked(() => {
        if (mermaidStates().size > 0) mermaidStates.set(new Map());
      });
    }
    if (!doc) return;
    const blocks = collectMermaidBlocks(doc);
    const activeBlocks = new Set(blocks);
    const toRender: string[] = [];
    untracked(() => {
      for (const code of attemptedMermaid) {
        if (!activeBlocks.has(code)) attemptedMermaid.delete(code);
      }
      const current = mermaidStates();
      let changed = [...current.keys()].some((code) => !activeBlocks.has(code));
      const next = new Map<string, MermaidBlockState>();
      for (const [k, v] of current) {
        if (activeBlocks.has(k)) next.set(k, v);
      }
      for (const code of blocks) {
        if (attemptedMermaid.has(code)) continue;
        attemptedMermaid.add(code);
        toRender.push(code);
        if (!next.has(code)) {
          next.set(code, { status: "loading" });
          changed = true;
        }
      }
      if (changed) mermaidStates.set(next);
    });
    if (toRender.length === 0) return;

    const tokenId = mermaidGen;
    const pendingUpdates = new Map<string, MermaidBlockState>();
    let flushScheduled = false;
    const flush = () => {
      flushScheduled = false;
      if (!alive || tokenId !== mermaidGen || pendingUpdates.size === 0) return;
      const updates = new Map(pendingUpdates);
      pendingUpdates.clear();
      mermaidStates.update((current) => {
        const next = new Map(current);
        for (const [k, v] of updates) next.set(k, v);
        return next;
      });
    };
    const scheduleUpdate = (code: string, state: MermaidBlockState) => {
      pendingUpdates.set(code, state);
      if (!flushScheduled) {
        flushScheduled = true;
        queueMicrotask(flush);
      }
    };
    for (const code of toRender) {
      void renderMermaidSvg(code, dark).then((svg) => {
        if (!alive || tokenId !== mermaidGen || !svg) return;
        scheduleUpdate(code, { status: "ready", rendered: toRenderedMermaid(svg) });
      }).catch((err: unknown) => {
        if (!alive || tokenId !== mermaidGen) return;
        const message = err instanceof Error ? err.message : String(err || "Could not render Mermaid diagram.");
        scheduleUpdate(code, { status: "error", message });
      });
    }
  });

  const standaloneMermaid = createStandaloneMermaidState({
    active: () => props.kind === "mermaid",
    filePath: () => props.filePath ?? "",
    source: () => props.text,
    renderSvg: renderMermaidSvg,
  });

  // Skip the AST rewrite pass altogether when every local image was already promoted to a figure.
  const baseDocument = computed<TextViewDocument | null>(() => {
    const doc = promotedDocument();
    if (!doc) return null;
    return hasInlineLocalImages() ? rewriteDocumentImages(doc, resolvedImages()) : doc;
  });

  const previewFind = createPreviewFindController({
    find: () => props.find,
    active: () => props.active ?? true,
    searchable: () => isSearchablePreviewKind(props.kind) && !error(),
    baseDocument,
    colors: () => {
      colorScheme();
      return { match: token("search-match-solid"), active: token("search-match-active") };
    },
    onRegisterTarget: (target) => props.onRegisterFindTarget?.(target),
    scrollToMatch: (ref) => textScroll.scrollToAnchor(ref, false, 56),
  });
  const document = previewFind.document;

  const documentImages = computed<LightboxImage[]>(() => {
    const doc = promotedDocument();
    if (!doc) return [];
    return collectLightboxGallery(doc, props.filePath ?? "", resolvedImages(), failedImages(), mermaidStates());
  });

  const lightboxImages = computed<readonly LightboxImage[]>(() => {
    const fallback = fallbackImage();
    return fallback ? [fallback] : documentImages();
  });

  function openLightboxBySrc(src: string, fallback?: LightboxImage) {
    const list = untracked(documentImages);
    const index = list.findIndex((item) => item.src === src);
    if (index >= 0) {
      fallbackImage.set(null);
      lightboxIndex.set(index);
    } else if (src) {
      fallbackImage.set(fallback ?? { src });
      lightboxIndex.set(0);
    }
  }

  function openLightbox(image: TextViewImage) {
    openLightboxBySrc(image.src, { src: image.src, alt: image.alt, title: image.title });
  }

  function renderCustomBlock(node: TextViewCustomNode) {
    if (node.name === "anchor") {
      const keys = (node.attributes?.keys ?? "").split("\n").filter(Boolean);
      return <MarkdownAnchor keys={keys} onRegister={anchors.register} />;
    }
    if (node.name === "find-match") {
      return <MarkdownFindMatch
        matchKey={node.attributes?.key ?? ""}
        onRegister={previewFind.registerMatchRef}
        onLaidOut={previewFind.notifyMatchLaidOut} />;
    }
    if (node.name === "figure") {
      const rawSrc = node.attributes?.rawSrc ?? "";
      const explicitWidth = node.attributes?.width ? Number(node.attributes.width) : undefined;
      const explicitHeight = node.attributes?.height ? Number(node.attributes.height) : undefined;
      return <MarkdownFigure
        rawSrc={rawSrc}
        resolvedSrc={() => isLocalImageReference(rawSrc) ? (resolvedImages().get(rawSrc) ?? null) : (rawSrc || null)}
        unresolvedFailed={() => failedImages().has(rawSrc)}
        alt={node.attributes?.alt}
        title={node.attributes?.title}
        explicitWidth={explicitWidth && Number.isFinite(explicitWidth) ? explicitWidth : undefined}
        explicitHeight={explicitHeight && Number.isFinite(explicitHeight) ? explicitHeight : undefined}
        onOpenLightbox={(src) => openLightboxBySrc(src, { src, alt: node.attributes?.alt, title: node.attributes?.title })} />;
    }
    if (node.name === "mermaid") {
      const code = node.text ?? "";
      const label = node.attributes?.label || "Mermaid diagram";
      return <MermaidCard
        code={code}
        label={label}
        state={() => mermaidStates().get(code) ?? { status: "loading" }}
        onOpenLightbox={(src) => openLightboxBySrc(src, { src, alt: label })} />;
    }
    return <View />;
  }

  return <View testID="file-preview" class="relative min-h-0 flex-1">
    <If when={!!error()}>
      <View class="flex-1 items-center justify-center gap-2 px-6">
        <Type role="body" tone="muted-foreground">This file could not be previewed.</Type>
        <If when={!!props.openWith}>
          <Action onPress={() => props.openWith?.()}>Open with default app</Action>
        </If>
      </View>
    </If>
    <If when={!error() && props.kind === "image"}>
      <ZoomableImageView
        src={props.url}
        imageTestID="file-image-preview"
        testPrefix="file-image"
        accessibilityLabel={loaded() ? "Image preview loaded" : "Loading image preview"}
        onLoad={() => loaded.set(true)}
        onError={() => error.set("image")} />
    </If>
    <If when={!error() && props.kind === "mermaid"}>
      <If when={!!standaloneMermaid.error()}>
        <View class="flex-1 items-center justify-center gap-2 px-6">
          <Type testID="file-mermaid-error" role="body" tone="muted-foreground" class="text-center">
            {standaloneMermaid.error()}
          </Type>
        </View>
      </If>
      <If when={!standaloneMermaid.error() && !standaloneMermaid.uri()}>
        <View class="flex-1 items-center justify-center">
          <Type role="body" tone="muted-foreground">Rendering Mermaid diagram…</Type>
        </View>
      </If>
      <If when={!standaloneMermaid.error() && !!standaloneMermaid.uri()}>
        <ZoomableImageView
          src={standaloneMermaid.uri()}
          imageTestID="file-mermaid-preview"
          testPrefix="file-image"
          accessibilityLabel="Mermaid preview loaded" />
      </If>
    </If>
    <If when={!error() && (props.kind === "video" || props.kind === "audio")}>
      <View class="min-h-0 flex-1 items-center justify-center">
        <Video testID="file-media-preview" src={props.url} paused={true} controls={true}
          accessibilityLabel={loaded() ? "Media preview loaded" : "Loading media preview"}
          class="w-full" style={{ height: props.kind === "audio" ? 120 : "100%" }}
          onLoad={() => loaded.set(true)} onError={() => error.set("media")} />
      </View>
    </If>
    <If when={!error() && (props.kind === "markdown" || props.kind === "html")}>
      <Scroll testID="file-text-preview-scroll" class="min-h-0 flex-1" contentClass="items-center" scrollbar={true}
        ref={textScroll.attachRef}
        contentOffset={textScroll.initialContentOffset()}
        onWheel={textScroll.onWheel}
        onScrollDragStart={textScroll.onScrollDragStart}
        onScroll={textScroll.onScroll}
        onScrollEnd={({ offset }) => textScroll.onScrollEnd(offset)}>
        <TextView testID="file-text-preview" class="w-full max-w-(--width-markdown-preview) px-6 py-6" selectable={true}
          ref={(ref) => textScroll.attachContentRef(ref.node)}
          document={document()}
          renderCustom={renderCustomBlock}
          onLayout={({ bounds }) => textScroll.onContentLayout(bounds.size.height)}
          onLinkPress={({ url }) => {
            void dispatchMarkdownLink({
              rawUrl: url,
              filePath: props.filePath ?? "",
              linkSchemes: props.linkSchemes,
              anchors,
              onOpenExternalUrl: props.onOpenExternalUrl,
              onOpenFileLink: props.onOpenFileLink,
              onOpenTab: props.onOpenTab,
              onLinkNotice: props.onLinkNotice,
            });
          }}
          onImagePress={({ image }) => openLightbox(image)} />
      </Scroll>
      <ImageLightbox
        images={lightboxImages}
        index={lightboxIndex}
        active={() => props.active ?? true}
        onChangeIndex={(next) => {
          lightboxIndex.set(next);
          if (next === null) fallbackImage.set(null);
        }}
        onOpenInTab={props.onOpenTab} />
    </If>
  </View>;
}
