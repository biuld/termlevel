import { cleanup, colorScheme, computed, effect, Scroll, signal, untracked, Video, View } from "nsh";
import { TextView, type TextViewBlock, type TextViewCustomNode, type TextViewDocument, type TextViewImage, type TextViewInline } from "nsh/base";
import { Mermaid } from "termlevel/native";
import { Action } from "../shared/controls";
import { Type } from "../shared/type";
import { ImageLightbox, ZoomableImageView, type LightboxImage } from "./ImageViewer";
import { MarkdownFigure, MermaidCard, type MermaidBlockState } from "./MarkdownMedia";
import {
  collectDocumentImages,
  isLocalImageReference,
  promoteBlockImages,
  resolveDocumentImagePath,
  rewriteDocumentImages,
} from "./preview-images";
import {
  collectMermaidBlocks,
  promoteMermaidBlocks,
  toRenderedMermaid,
  type MermaidRenderer,
} from "./preview-mermaid";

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

function collectLightboxGallery(
  doc: TextViewDocument,
  docPath: string,
  resolvedImages: ReadonlyMap<string, string>,
  failedImages: ReadonlySet<string>,
  mermaidStates: ReadonlyMap<string, MermaidBlockState>,
): LightboxImage[] {
  const seen = new Set<string>();
  const out: LightboxImage[] = [];

  const push = (item: LightboxImage) => {
    if (!item.src || seen.has(item.src)) return;
    seen.add(item.src);
    out.push(item);
  };

  const walkInlines = (inlines: readonly TextViewInline[] | undefined) => {
    if (!inlines) return;
    for (const node of inlines) {
      if (node.type === "image") {
        const mapped = resolvedImages.get(node.src);
        if (!mapped && (isLocalImageReference(node.src) || failedImages.has(node.src))) continue;
        const localPath = mapped && docPath ? resolveDocumentImagePath(docPath, node.src) ?? undefined : undefined;
        push({ src: mapped ?? node.src, alt: node.alt, title: node.title, localPath });
      } else if ("content" in node && node.content) {
        walkInlines(node.content);
      }
    }
  };

  const walkBlocks = (blocks: readonly TextViewBlock[] | undefined) => {
    if (!blocks) return;
    for (const block of blocks) {
      switch (block.type) {
        case "paragraph":
        case "heading":
          walkInlines(block.content);
          break;
        case "blockquote":
          walkBlocks(block.children);
          break;
        case "list":
          for (const item of block.items) walkBlocks(item.children);
          break;
        case "table":
          for (const cell of block.head) walkInlines(cell.content);
          if (block.rows) for (const row of block.rows) for (const cell of row) walkInlines(cell.content);
          break;
        case "details":
          walkInlines(block.summary);
          walkBlocks(block.children);
          break;
        case "custom":
          if (block.name === "figure") {
            const rawSrc = block.attributes?.rawSrc ?? "";
            if (!rawSrc || failedImages.has(rawSrc)) break;
            const mapped = resolvedImages.get(rawSrc);
            if (!mapped && isLocalImageReference(rawSrc)) break;
            const localPath = mapped && docPath ? resolveDocumentImagePath(docPath, rawSrc) ?? undefined : undefined;
            push({
              src: mapped ?? rawSrc,
              alt: block.attributes?.alt,
              title: block.attributes?.title,
              localPath,
            });
          } else if (block.name === "mermaid") {
            const code = block.text ?? "";
            const state = mermaidStates.get(code);
            if (state?.status === "ready") {
              push({ src: state.rendered.uri, alt: block.attributes?.label || "Mermaid diagram" });
            }
          } else {
            walkInlines(block.content);
            walkBlocks(block.children);
          }
          break;
        default:
          break;
      }
    }
  };

  walkBlocks(doc.blocks);
  if (doc.footnotes) for (const footnote of doc.footnotes) walkBlocks(footnote.children);
  return out;
}

export function FilePreview(props: {
  kind: PreviewKind;
  filePath?: string;
  active?: boolean;
  url: string;
  text: string;
  resolvePreviewUrl?: (path: string) => Promise<string> | undefined;
  renderMermaid?: MermaidRenderer;
  onOpenTab?: (path: string) => void;
  openWith: () => void;
}) {
  const error = signal("");
  const loaded = signal(false);
  const resolvedImages = signal<ReadonlyMap<string, string>>(new Map());
  const failedImages = signal<ReadonlySet<string>>(new Set());
  const mermaidStates = signal<ReadonlyMap<string, MermaidBlockState>>(new Map());
  const standaloneMermaidUri = signal("");
  const standaloneMermaidError = signal("");
  const lightboxIndex = signal<number | null>(null);
  const fallbackImage = signal<LightboxImage | null>(null);
  let attemptedImages = new Set<string>();
  let attemptedMermaid = new Set<string>();
  let imageScope = "";
  let mermaidScope = "";
  let generation = 0;
  let mermaidGen = 0;
  let standaloneGen = 0;
  let alive = true;
  cleanup(() => { alive = false; generation++; mermaidGen++; standaloneGen++; });

  const renderMermaidSvg: MermaidRenderer = (source, dark) =>
    props.renderMermaid ? props.renderMermaid(source, dark) : Mermaid.renderSvg(source, dark);

  effect(() => { props.url; props.kind; props.filePath; error.set(""); loaded.set(false); lightboxIndex.set(null); fallbackImage.set(null); });

  const parsedDocument = computed<TextViewDocument | null>(() => {
    if (props.kind === "markdown") return TextView.parse(props.text);
    if (props.kind === "html") return TextView.parseHtml(props.text);
    return null;
  });

  const markImageFailed = (rawSrc: string) => {
    failedImages.update((current) => {
      if (current.has(rawSrc)) return current;
      const next = new Set(current);
      next.add(rawSrc);
      return next;
    });
  };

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
        if (resolvedImages().size > 0) resolvedImages.set(new Map());
        if (failedImages().size > 0) failedImages.set(new Set());
      });
    }
    if (!doc) return;
    const images = collectDocumentImages(doc);
    const tokenId = generation;
    for (const image of images) {
      const rawSrc = image.src;
      if (attemptedImages.has(rawSrc) || !isLocalImageReference(rawSrc)) continue;
      attemptedImages.add(rawSrc);
      const targetPath = docPath ? resolveDocumentImagePath(docPath, rawSrc) : null;
      if (!targetPath || !resolver) {
        markImageFailed(rawSrc);
        continue;
      }
      const pending = resolver(targetPath);
      if (!pending) {
        markImageFailed(rawSrc);
        continue;
      }
      void pending.then((url) => {
        if (!alive || tokenId !== generation) return;
        if (!url) { markImageFailed(rawSrc); return; }
        resolvedImages.update((current) => {
          if (current.get(rawSrc) === url) return current;
          const next = new Map(current);
          next.set(rawSrc, url);
          return next;
        });
      }).catch(() => {
        if (!alive || tokenId !== generation) return;
        markImageFailed(rawSrc);
      });
    }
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
    const tokenId = mermaidGen;
    for (const code of blocks) {
      if (attemptedMermaid.has(code)) continue;
      attemptedMermaid.add(code);
      untracked(() => {
        mermaidStates.update((current) => {
          if (current.has(code)) return current;
          const next = new Map(current);
          next.set(code, { status: "loading" });
          return next;
        });
      });
      void renderMermaidSvg(code, dark).then((svg) => {
        if (!alive || tokenId !== mermaidGen || !svg) return;
        const rendered = toRenderedMermaid(svg);
        mermaidStates.update((current) => {
          const next = new Map(current);
          next.set(code, { status: "ready", rendered });
          return next;
        });
      }).catch((err: unknown) => {
        if (!alive || tokenId !== mermaidGen) return;
        const message = err instanceof Error ? err.message : String(err || "Could not render Mermaid diagram.");
        mermaidStates.update((current) => {
          const next = new Map(current);
          next.set(code, { status: "error", message });
          return next;
        });
      });
    }
  });

  effect(() => {
    const kind = props.kind;
    const source = props.text;
    const dark = colorScheme() === "dark";
    const tokenId = ++standaloneGen;
    if (kind !== "mermaid") {
      untracked(() => {
        if (standaloneMermaidUri()) standaloneMermaidUri.set("");
        if (standaloneMermaidError()) standaloneMermaidError.set("");
      });
      return;
    }
    untracked(() => { standaloneMermaidError.set(""); });
    void renderMermaidSvg(source, dark).then((svg) => {
      if (!alive || tokenId !== standaloneGen) return;
      standaloneMermaidUri.set(toRenderedMermaid(svg).uri);
      standaloneMermaidError.set("");
    }).catch((err: unknown) => {
      if (!alive || tokenId !== standaloneGen) return;
      standaloneMermaidUri.set("");
      standaloneMermaidError.set(err instanceof Error ? err.message : String(err || "Could not render Mermaid diagram."));
    });
  });

  const promotedDocument = computed<TextViewDocument | null>(() => {
    const doc = parsedDocument();
    if (!doc) return null;
    return promoteMermaidBlocks(promoteBlockImages(doc));
  });

  // Only inline images (not promoted to figures) still need URL rewriting in the document AST.
  const document = computed<TextViewDocument | null>(() => {
    const doc = promotedDocument();
    return doc ? rewriteDocumentImages(doc, resolvedImages()) : null;
  });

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
        <Action onPress={props.openWith}>Open with default app</Action>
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
      <If when={!!standaloneMermaidError()}>
        <View class="flex-1 items-center justify-center gap-2 px-6">
          <Type testID="file-mermaid-error" role="body" tone="muted-foreground" class="text-center">
            {standaloneMermaidError()}
          </Type>
        </View>
      </If>
      <If when={!standaloneMermaidError() && !standaloneMermaidUri()}>
        <View class="flex-1 items-center justify-center">
          <Type role="body" tone="muted-foreground">Rendering Mermaid diagram…</Type>
        </View>
      </If>
      <If when={!standaloneMermaidError() && !!standaloneMermaidUri()}>
        <ZoomableImageView
          src={standaloneMermaidUri()}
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
      <Scroll testID="file-text-preview-scroll" class="min-h-0 flex-1" contentClass="items-center" scrollbar={true}>
        <TextView testID="file-text-preview" class="w-full max-w-(--width-markdown-preview) px-6 py-6" selectable={true}
          document={document()}
          renderCustom={renderCustomBlock}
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
