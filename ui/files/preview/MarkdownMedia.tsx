import { cleanup, Clipboard, computed, effect, Image, Scroll, signal, Text, token, untracked, View, type ViewRef } from "nsh";
import { Button, type TextViewImage, type TextViewImageContext, type TextViewMenuItem } from "nsh/base";
import { Hint, IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { pathBasename } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { RenderedMermaid } from "./mermaid";

/** Zero-size inline/block marker that registers its `ViewRef` for `#anchor` scrolling. */
export function MarkdownAnchor(props: {
  keys: readonly string[];
  onRegister: (keys: readonly string[], ref: ViewRef) => () => void;
}) {
  let unregister: (() => void) | null = null;
  cleanup(() => { unregister?.(); unregister = null; });
  return <View
    ref={(ref) => {
      unregister?.();
      unregister = props.onRegister(props.keys, ref);
    }}
    style={{ width: 0, height: 0, pointerEvents: "none" }} />;
}

/** Zero-size inline/block marker placed at the active preview find match so `Scroll` can jump to it. */
export function MarkdownFindMatch(props: {
  matchKey: string;
  onRegister: (ref: ViewRef, matchKey: string) => () => void;
  onLaidOut?: (ref: ViewRef, matchKey: string) => void;
}) {
  let node: ViewRef | null = null;
  let unregister: (() => void) | null = null;
  cleanup(() => { unregister?.(); unregister = null; node = null; });
  return <View
    ref={(ref) => {
      node = ref;
      unregister?.();
      unregister = props.onRegister(ref, props.matchKey);
    }}
    onLayout={() => {
      if (node) props.onLaidOut?.(node, props.matchKey);
    }}
    style={{ width: 0, height: 0, pointerEvents: "none" }} />;
}

export const FIGURE_MAX_HEIGHT = 560;
export const MERMAID_MAX_HEIGHT = 480;

/** Context menu items for rendered Markdown and HTML `TextView` previews. */
export function previewTextContextMenu(hasFind: boolean): TextViewMenuItem[] {
  const items: TextViewMenuItem[] = [
    { id: "openLink", label: "Open Link" },
    { id: "copyLink", label: "Copy Link" },
    { id: "copy", label: "Copy" },
  ];
  if (hasFind) items.push({ id: "findInPreview", label: "Find in Preview…" });
  return items;
}

/**
 * Link-aware inline image renderer for `TextView.renderImage`:
 * linked images (`[![alt](src)](url)`) show a pointer cursor and their link
 * destination tooltip while delegating press to `TextView.onLinkPress`;
 * unlinked inline images show a zoom-in cursor and delegate to `onImagePress`.
 */
export function MarkdownInlineImage(props: {
  image: TextViewImage;
  context: TextViewImageContext;
}) {
  const link = props.context.link;
  const failed = signal(false);
  const natural = signal<{ width: number; height: number } | null>(null);
  effect(() => {
    props.image.src;
    untracked(() => failed.set(false));
  });
  const explicitW = typeof props.image.width === "number" && props.image.width > 0 ? props.image.width : undefined;
  const explicitH = typeof props.image.height === "number" && props.image.height > 0 ? props.image.height : undefined;
  const displaySize = computed(() => {
    const nat = natural();
    if (explicitW && explicitH) return { width: explicitW, height: explicitH };
    if (explicitW && nat && nat.width > 0) return { width: explicitW, height: Math.max(1, Math.round(explicitW * (nat.height / nat.width))) };
    if (explicitH && nat && nat.height > 0) return { width: Math.max(1, Math.round(explicitH * (nat.width / nat.height))), height: explicitH };
    if (nat && nat.width > 0 && nat.height > 0) {
      const h = Math.min(nat.height, 24);
      return { width: Math.max(1, Math.round(nat.width * (h / nat.height))), height: h };
    }
    return { width: explicitW ?? 80, height: explicitH ?? 20 };
  });
  const hintText = link
    ? (link.title ? `${link.title} (${link.url})` : link.url)
    : (props.image.title || props.image.alt || "Click to zoom");

  return <View testID={link ? "preview-linked-image" : "preview-inline-image"}
    class={link ? "cursor-pointer" : "cursor-zoom-in"}
    tooltip={<Hint>{hintText}</Hint>}>
    <If when={!failed() && !!props.image.src} else={
      <Type role="caption" tone="muted-foreground">{props.image.alt || props.image.src}</Type>
    }>
      <Image src={props.image.src}
        accessibilityLabel={props.image.alt || link?.title || "Image"}
        style={{ width: displaySize().width, height: displaySize().height, objectFit: "contain" }}
        onLoad={({ size }) => {
          if (size && size.width > 0 && size.height > 0) natural.set({ width: size.width, height: size.height });
        }}
        onError={() => failed.set(true)} />
    </If>
  </View>;
}

export type MermaidBlockState =
  | { status: "loading" }
  | { status: "ready"; rendered: RenderedMermaid }
  | { status: "error"; message: string };

/**
 * Computes embedded width/height inside a Markdown reading column:
 * - preserves exact aspect ratio;
 * - clamps both width <= maxWidth and height <= maxHeight;
 * - never upscales small images or diagrams past their natural/explicit dimensions.
 */
export function computeEmbeddedMediaSize(
  maxWidth: number,
  natural: { width: number; height: number } | null,
  explicit: { width?: number; height?: number } | null,
  maxHeight: number,
): { width: number; height: number } | null {
  if (maxWidth <= 0 || maxHeight <= 0) return null;
  let baseW = explicit?.width && explicit.width > 0 ? explicit.width : 0;
  let baseH = explicit?.height && explicit.height > 0 ? explicit.height : 0;
  if (baseW > 0 && baseH <= 0 && natural && natural.width > 0 && natural.height > 0) {
    baseH = baseW * (natural.height / natural.width);
  } else if (baseH > 0 && baseW <= 0 && natural && natural.width > 0 && natural.height > 0) {
    baseW = baseH * (natural.width / natural.height);
  } else if (baseW <= 0 && baseH <= 0 && natural && natural.width > 0 && natural.height > 0) {
    baseW = natural.width;
    baseH = natural.height;
  }
  if (baseW <= 0 || baseH <= 0) return null;
  const scale = Math.min(maxWidth / baseW, maxHeight / baseH, 1);
  return {
    width: Math.max(1, Math.round(baseW * scale)),
    height: Math.max(1, Math.round(baseH * scale)),
  };
}

/** Centered, framed block-image figure with bounded height, optional title caption, and error placeholder. */
export function MarkdownFigure(props: {
  rawSrc: string;
  resolvedSrc: () => string | null;
  unresolvedFailed: () => boolean;
  alt?: string;
  title?: string;
  explicitWidth?: number;
  explicitHeight?: number;
  onOpenLightbox: (src: string) => void;
}) {
  const containerWidth = signal(752);
  const natural = signal<{ width: number; height: number } | null>(null);
  const loadError = signal(false);
  const src = computed(() => props.resolvedSrc());
  let lastSrc: string | null = null;
  let sizeGen = 0;
  let alive = true;
  cleanup(() => { alive = false; sizeGen++; });

  effect(() => {
    const current = src();
    if (current === lastSrc) return;
    lastSrc = current;
    const tokenId = ++sizeGen;
    untracked(() => {
      loadError.set(false);
      if (!current) natural.set(null);
    });
    if (!current) return;
    if (props.explicitWidth && props.explicitHeight) return;
    void Image.getSize(current).then((size) => {
      if (!alive || tokenId !== sizeGen) return;
      if (size.width > 0 && size.height > 0) natural.set({ width: size.width, height: size.height });
    }).catch(() => {});
  });

  const failed = computed(() => props.unresolvedFailed() || loadError());
  const label = () => props.alt?.trim() || props.title?.trim() || pathBasename(props.rawSrc) || "Image";
  const boxSize = computed(() => computeEmbeddedMediaSize(
    containerWidth(),
    natural(),
    { width: props.explicitWidth, height: props.explicitHeight },
    FIGURE_MAX_HEIGHT,
  ));

  return <View testID="markdown-figure"
    class="my-1 w-full flex-col items-center gap-1.5"
    onLayout={({ bounds }) => {
      if (bounds.size.width > 0 && Math.abs(untracked(containerWidth) - bounds.size.width) > 1) {
        containerWidth.set(bounds.size.width);
      }
    }}>
    <If when={failed()}>
      <View testID="markdown-figure-fallback"
        class="flex-row items-center gap-2 rounded-(--radius-tab) border border-border bg-editor-tab-bar px-3.5 py-2.5">
        <Icon name="alert" size={14} color={token("muted-foreground")} />
        <Type role="caption" tone="muted-foreground" lines={1} overflow="ellipsis">
          {`${label()} (image unavailable)`}
        </Type>
      </View>
    </If>
    <If when={!failed() && !!src()}>
      <View testID="markdown-figure-frame"
        role="button"
        accessibilityLabel={label()}
        class="overflow-hidden rounded-[8px] border border-border/60"
        style={{
          width: boxSize()?.width ?? Math.min(containerWidth(), 480),
          height: boxSize()?.height ?? 240,
          cursor: "zoom-in",
        }}
        onPress={() => {
          const current = untracked(src);
          if (current) props.onOpenLightbox(current);
        }}>
        <Image src={src()!} class="h-full w-full" style={{ objectFit: "contain" }}
          onError={() => loadError.set(true)} />
      </View>
      <If when={!!props.title?.trim()}>
        <Type testID="markdown-figure-caption" role="caption" tone="muted-foreground" class="text-center" lines={2}>
          {props.title!.trim()}
        </Type>
      </If>
    </If>
  </View>;
}

/** Fleet-styled Mermaid diagram card with Diagram/Source toggle, copy, zoom Lightbox, and inline error state. */
export function MermaidCard(props: {
  code: string;
  label: string;
  state: () => MermaidBlockState;
  onOpenLightbox: (src: string) => void;
}) {
  const showSource = signal(false);
  const copied = signal(false);
  const bodyWidth = signal(720);
  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => { if (copyTimer) clearTimeout(copyTimer); });

  const rendered = computed<RenderedMermaid | null>(() => {
    const current = props.state();
    return current.status === "ready" ? current.rendered : null;
  });
  const errorMessage = computed(() => {
    const current = props.state();
    return current.status === "error" ? current.message : "";
  });
  const diagramSize = computed(() => {
    const item = rendered();
    if (!item || !item.width || !item.height) return null;
    return computeEmbeddedMediaSize(
      Math.max(1, bodyWidth() - 32),
      { width: item.width, height: item.height },
      null,
      MERMAID_MAX_HEIGHT,
    );
  });

  function copySource() {
    void Clipboard.writeText(props.code).then(() => {
      copied.set(true);
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { copied.set(false); copyTimer = null; }, 1500);
    }).catch(() => {});
  }

  return <View testID="mermaid-card" class="my-1 w-full overflow-hidden rounded-(--radius-tab) border border-border bg-editor-tab-bar">
    <View class="h-8 flex-row items-center justify-between gap-2 border-b border-border/70 px-2.5">
      <Type role="caption" tone="muted-foreground" class="min-w-0 shrink font-medium" lines={1} overflow="ellipsis">
        {props.label}
      </Type>
      <View class="shrink-0 flex-row items-center gap-0.5">
        <If when={!!rendered()}>
          <Button testID="mermaid-toggle-source"
            accessibilityLabel={showSource() ? "Show diagram" : "Show source"}
            class="h-(--height-control) items-center justify-center rounded-(--radius-control) px-2 hover:bg-control-hover active:bg-control-pressed"
            onPress={() => showSource.update((value) => !value)}>
            <Type role="caption" tone="muted-foreground">{showSource() ? "Diagram" : "Source"}</Type>
          </Button>
        </If>
        <IconButton icon={copied() ? "check" : "copy"} label={copied() ? "Copied" : "Copy Mermaid source"}
          testID="mermaid-copy" onPress={copySource} />
        <If when={!!rendered()}>
          <IconButton icon="maximize" label="Zoom diagram" testID="mermaid-zoom"
            onPress={() => { const item = rendered(); if (item) props.onOpenLightbox(item.uri); }} />
        </If>
      </View>
    </View>

    <If when={!!errorMessage()}>
      <View testID="mermaid-error" class="flex-row items-center gap-1.5 border-b border-border/70 bg-notification-error-muted px-3 py-1.5">
        <Icon name="alert" size={13} color={token("destructive")} />
        <Type role="caption" tone="destructive" class="min-w-0 flex-1" lines={2} overflow="ellipsis">
          {errorMessage()}
        </Type>
      </View>
    </If>

    <If when={props.state().status === "loading" && !showSource()}>
      <View class="items-center justify-center py-6">
        <Type role="caption" tone="muted-foreground">Rendering Mermaid diagram…</Type>
      </View>
    </If>

    <If when={!!rendered() && !showSource()}>
      <View testID="mermaid-diagram-stage"
        class="w-full items-center justify-center p-4"
        onLayout={({ bounds }) => {
          if (bounds.size.width > 0 && Math.abs(untracked(bodyWidth) - bounds.size.width) > 1) {
            bodyWidth.set(bounds.size.width);
          }
        }}>
        <View role="button"
          accessibilityLabel={props.label}
          style={{
            width: diagramSize()?.width ?? Math.max(1, bodyWidth() - 32),
            height: diagramSize()?.height ?? 200,
            cursor: "zoom-in",
          }}
          onPress={() => { const item = rendered(); if (item) props.onOpenLightbox(item.uri); }}>
          <Image src={rendered()!.uri} class="h-full w-full" style={{ objectFit: "contain" }} />
        </View>
      </View>
    </If>

    <If when={showSource() || !!errorMessage()}>
      <Scroll horizontal={true} scrollbar={true} contentClass="px-3 py-2.5">
        <Text testID="mermaid-source"
          style={{
            fontFamily: monoFont(),
            fontSize: token("text-body"),
            lineHeight: token("leading-body") + 2,
            color: token("foreground"),
          }}>{props.code}</Text>
      </Scroll>
    </If>
  </View>;
}
