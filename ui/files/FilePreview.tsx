import { cleanup, computed, effect, Scroll, signal, untracked, Video, View } from "nsh";
import { TextView, type TextViewDocument, type TextViewImage } from "nsh/base";
import { Action } from "../shared/controls";
import { Type } from "../shared/type";
import { ImageLightbox, ZoomableImageView, type LightboxImage } from "./ImageViewer";
import { collectDocumentImages, resolveDocumentImagePath, rewriteDocumentImages } from "./preview-images";

export type PreviewKind = "image" | "video" | "audio" | "markdown" | "html" | "text";

export function previewKind(path: string): PreviewKind {
  const name = path.toLowerCase();
  const extension = name.slice(name.lastIndexOf(".") + 1);
  if (["png", "jpg", "jpeg", "gif", "webp", "avif", "heic", "heif", "bmp", "tif", "tiff", "ico", "svg"].includes(extension)) return "image";
  if (["mp4", "m4v", "mov", "webm", "mkv", "avi"].includes(extension)) return "video";
  if (["mp3", "m4a", "aac", "wav", "ogg", "oga", "opus", "flac", "aif", "aiff", "caf"].includes(extension)) return "audio";
  if (["md", "markdown", "mdown", "mkd", "mkdn"].includes(extension)) return "markdown";
  if (["html", "htm"].includes(extension)) return "html";
  return "text";
}

export function FilePreview(props: {
  kind: PreviewKind;
  filePath?: string;
  active?: boolean;
  url: string;
  text: string;
  resolvePreviewUrl?: (path: string) => Promise<string> | undefined;
  onOpenTab?: (path: string) => void;
  openWith: () => void;
}) {
  const error = signal("");
  const loaded = signal(false);
  const resolvedImages = signal<ReadonlyMap<string, string>>(new Map());
  const lightboxIndex = signal<number | null>(null);
  const fallbackImage = signal<LightboxImage | null>(null);
  let attemptedImages = new Set<string>();
  let imageScope = "";
  let generation = 0;
  let alive = true;
  cleanup(() => { alive = false; generation++; });

  effect(() => { props.url; props.kind; props.filePath; error.set(""); loaded.set(false); lightboxIndex.set(null); fallbackImage.set(null); });

  const parsedDocument = computed<TextViewDocument | null>(() => {
    if (props.kind === "markdown") return TextView.parse(props.text);
    if (props.kind === "html") return TextView.parseHtml(props.text);
    return null;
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
        if (resolvedImages().size > 0) resolvedImages.set(new Map());
      });
    }
    if (!doc || !docPath || !resolver) return;
    const images = collectDocumentImages(doc);
    const tokenId = generation;
    for (const image of images) {
      const rawSrc = image.src;
      if (attemptedImages.has(rawSrc)) continue;
      const targetPath = resolveDocumentImagePath(docPath, rawSrc);
      if (!targetPath) continue;
      attemptedImages.add(rawSrc);
      const pending = resolver(targetPath);
      if (!pending) continue;
      void pending.then((url) => {
        if (!alive || tokenId !== generation || !url) return;
        resolvedImages.update((current) => {
          if (current.get(rawSrc) === url) return current;
          const next = new Map(current);
          next.set(rawSrc, url);
          return next;
        });
      }).catch(() => {});
    }
  });

  const document = computed<TextViewDocument | null>(() => {
    const doc = parsedDocument();
    return doc ? rewriteDocumentImages(doc, resolvedImages()) : null;
  });

  const documentImages = computed<LightboxImage[]>(() => {
    const doc = parsedDocument();
    if (!doc) return [];
    const docPath = props.filePath ?? "";
    const resolved = resolvedImages();
    return collectDocumentImages(doc).map((image) => {
      const mapped = resolved.get(image.src);
      const localPath = mapped && docPath ? resolveDocumentImagePath(docPath, image.src) ?? undefined : undefined;
      return { src: mapped ?? image.src, alt: image.alt, title: image.title, localPath };
    });
  });

  const lightboxImages = computed<readonly LightboxImage[]>(() => {
    const fallback = fallbackImage();
    return fallback ? [fallback] : documentImages();
  });

  function openLightbox(image: TextViewImage) {
    const list = untracked(documentImages);
    const index = list.findIndex((item) => item.src === image.src);
    if (index >= 0) {
      fallbackImage.set(null);
      lightboxIndex.set(index);
    } else if (image.src) {
      fallbackImage.set({ src: image.src, alt: image.alt, title: image.title });
      lightboxIndex.set(0);
    }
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
