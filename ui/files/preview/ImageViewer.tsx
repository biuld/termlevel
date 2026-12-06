import { cleanup, computed, effect, Image, keymap, Scroll, signal, token, untracked, View, type JSX, type ScrollRef } from "nsh";
import { Button } from "nsh/base";
import { DialogKeys, Hint, IconButton } from "../../shared/controls";
import { pathBasename } from "../../shared/format";
import { Type } from "../../shared/type";

export const IMAGE_ZOOM_MIN = 0.25;
export const IMAGE_ZOOM_MAX = 8;
export const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8] as const;

export function clampZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(IMAGE_ZOOM_MAX, Math.max(IMAGE_ZOOM_MIN, scale));
}

export function nextZoomStep(current: number, direction: 1 | -1): number {
  const epsilon = 0.02;
  if (direction > 0) {
    for (const step of ZOOM_STEPS) {
      if (step > current + epsilon) return step;
    }
    return IMAGE_ZOOM_MAX;
  }
  for (let index = ZOOM_STEPS.length - 1; index >= 0; index--) {
    if (ZOOM_STEPS[index] < current - epsilon) return ZOOM_STEPS[index];
  }
  return IMAGE_ZOOM_MIN;
}

export function computeFitSize(
  viewport: { width: number; height: number },
  natural: { width: number; height: number } | null,
  padding = 24,
): { width: number; height: number; actualScale: number | null } {
  if (viewport.width <= 0 || viewport.height <= 0) {
    return { width: 0, height: 0, actualScale: null };
  }
  const availW = Math.max(1, viewport.width - padding * 2);
  const availH = Math.max(1, viewport.height - padding * 2);
  if (!natural || natural.width <= 0 || natural.height <= 0) {
    return { width: availW, height: availH, actualScale: null };
  }
  const fitRatio = Math.min(availW / natural.width, availH / natural.height, 1);
  const width = Math.max(1, Math.round(natural.width * fitRatio));
  const height = Math.max(1, Math.round(natural.height * fitRatio));
  const actualScale = fitRatio < 0.99 ? clampZoom(1 / fitRatio) : null;
  return { width, height, actualScale };
}

export interface LightboxImage {
  src: string;
  alt?: string;
  title?: string;
  localPath?: string;
}

const pillSurfaceClass = "flex-row items-center gap-1 rounded-(--radius-overlay) border border-border bg-popover px-1.5 py-1";
const pillShadow = () => [{ x: 0, y: 6, blur: 20, color: token("panel-shadow") }];

function PillDivider() {
  return <View class="mx-0.5 h-3.5 w-px bg-border" />;
}

/** Shared zoomable image canvas used by both standalone image tabs and the Lightbox modal. */
export function ZoomableImageView(props: {
  src: string;
  accessibilityLabel?: string;
  imageTestID?: string;
  testPrefix: "file-image" | "lightbox";
  padding?: number;
  backdropDismiss?: () => void;
  leadingControls?: () => JSX.Element | null;
  trailingControls?: () => JSX.Element | null;
  keyboardActive?: () => boolean;
  onStep?: (delta: -1 | 1) => void;
  onLoad?: () => void;
  onError?: () => void;
}) {
  const viewport = signal({ width: 0, height: 0 });
  const natural = signal<{ width: number; height: number } | null>(null);
  const scale = signal(1);
  let scrollRef: ScrollRef | undefined;
  let sizeGen = 0;
  let alive = true;
  cleanup(() => { alive = false; sizeGen++; });

  effect(() => {
    const src = props.src;
    const tokenId = ++sizeGen;
    untracked(() => {
      scale.set(1);
      natural.set(null);
      scrollRef?.zoomTo({ scale: 1, animated: false });
    });
    if (!src) return;
    void Image.getSize(src).then((size) => {
      if (!alive || tokenId !== sizeGen) return;
      if (size.width > 0 && size.height > 0) {
        natural.set({ width: size.width, height: size.height });
      }
    }).catch(() => {});
  });

  const fit = computed(() => computeFitSize(viewport(), natural(), props.padding ?? 24));
  const percentLabel = computed(() => `${Math.round(scale() * 100)}%`);

  function applyZoom(next: number, at?: { x?: number; y?: number; animated?: boolean }) {
    const clamped = clampZoom(next);
    scale.set(clamped);
    scrollRef?.zoomTo({ scale: clamped, x: at?.x, y: at?.y, animated: at?.animated ?? true });
  }

  const zoomIn = () => applyZoom(nextZoomStep(untracked(scale), 1));
  const zoomOut = () => applyZoom(nextZoomStep(untracked(scale), -1));
  const resetZoom = () => applyZoom(1);
  const zoomActual = () => {
    const actual = untracked(fit).actualScale;
    if (actual != null) applyZoom(actual);
  };
  const toggleDoubleClick = (at?: { x: number; y: number }) => {
    if (untracked(scale) > 1.05) {
      applyZoom(1);
    } else {
      const target = Math.min(Math.max(2, untracked(fit).actualScale ?? 2), 4);
      applyZoom(target, { x: at?.x, y: at?.y });
    }
  };

  effect(() => {
    if (!props.keyboardActive?.()) return;
    const unbind = [
      keymap.bind("plus", zoomIn, { when: "always" }),
      keymap.bind("shift+plus", zoomIn, { when: "always" }),
      keymap.bind("mod+plus", zoomIn, { when: "always" }),
      keymap.bind("minus", zoomOut, { when: "always" }),
      keymap.bind("mod+minus", zoomOut, { when: "always" }),
      keymap.bind("0", resetZoom, { when: "always" }),
      keymap.bind("mod+0", resetZoom, { when: "always" }),
      keymap.bind("1", zoomActual, { when: "always" }),
      ...(props.onStep ? [
        keymap.bind("left", () => props.onStep!(-1), { when: "always" }),
        keymap.bind("right", () => props.onStep!(1), { when: "always" }),
      ] : []),
    ];
    cleanup(() => { for (const remove of unbind) remove(); });
  });

  const frameStyle = computed(() => {
    const size = fit();
    if (size.width > 0 && size.height > 0) return { width: size.width, height: size.height };
    return { width: "100%" as const, height: "100%" as const };
  });

  return <View class="relative min-h-0 flex-1"
    onLayout={({ bounds }) => {
      const current = untracked(viewport);
      if (Math.abs(current.width - bounds.size.width) > 0.5 || Math.abs(current.height - bounds.size.height) > 0.5) {
        viewport.set({ width: bounds.size.width, height: bounds.size.height });
      }
    }}>
    <Scroll ref={(ref) => { scrollRef = ref; }}
      testID={`${props.testPrefix}-scroll`}
      class="min-h-0 flex-1"
      contentClass="grow items-center justify-center"
      minimumZoomScale={IMAGE_ZOOM_MIN}
      maximumZoomScale={IMAGE_ZOOM_MAX}
      centerContent={true}
      scrollbar={true}
      onScroll={({ zoomScale }) => {
        if (Number.isFinite(zoomScale) && Math.abs(untracked(scale) - zoomScale) > 0.005) {
          scale.set(zoomScale);
        }
      }}
      onPress={(event) => {
        if (props.backdropDismiss && event.clickCount === 1) props.backdropDismiss();
      }}>
      <View testID={`${props.testPrefix}-stage`}
        style={frameStyle()}
        onPress={(event) => {
          if (event.clickCount >= 2) toggleDoubleClick(event.position);
        }}>
        <Image testID={props.imageTestID ?? `${props.testPrefix}-image`}
          src={props.src}
          class="h-full w-full"
          accessibilityLabel={props.accessibilityLabel}
          style={{ objectFit: "contain" }}
          onLoad={props.onLoad}
          onError={props.onError} />
      </View>
    </Scroll>

    <View class="absolute bottom-3 left-0 right-0 items-center" style={{ pointerEvents: "box-none" }}>
      <View testID={`${props.testPrefix}-toolbar`} class={pillSurfaceClass} style={{ boxShadow: pillShadow() }}>
        {props.leadingControls?.()}
        <IconButton icon="minus" label="Zoom out" testID={`${props.testPrefix}-zoom-out`}
          disabled={scale() <= IMAGE_ZOOM_MIN + 0.01} onPress={zoomOut} />
        <Button testID={`${props.testPrefix}-zoom-reset`} accessibilityLabel="Reset zoom"
          tooltip={<Hint>Reset zoom (0)</Hint>}
          class="h-(--height-control) min-w-12 items-center justify-center rounded-(--radius-control) px-2 hover:bg-control-hover active:bg-control-pressed"
          onPress={resetZoom}>
          <Type role="mono" tone="foreground" class="tabular-nums">{percentLabel()}</Type>
        </Button>
        <IconButton icon="plus" label="Zoom in" testID={`${props.testPrefix}-zoom-in`}
          disabled={scale() >= IMAGE_ZOOM_MAX - 0.01} onPress={zoomIn} />
        <If when={fit().actualScale !== null}>
          <Button testID={`${props.testPrefix}-zoom-actual`} accessibilityLabel="Actual size"
            tooltip={<Hint>Actual size (1)</Hint>}
            class="h-(--height-control) items-center justify-center rounded-(--radius-control) px-2 hover:bg-control-hover active:bg-control-pressed"
            onPress={zoomActual}>
            <Type role="mono" tone="muted-foreground">1:1</Type>
          </Button>
        </If>
        <If when={!!natural()}>
          <PillDivider />
          <View class="px-1.5">
            <Type role="mono" tone="muted-foreground" class="tabular-nums">
              {`${natural()!.width}×${natural()!.height}`}
            </Type>
          </View>
        </If>
        {props.trailingControls?.()}
      </View>
    </View>
  </View>;
}

/** Lightweight Lightbox overlay confined to the active tab's preview pane. */
export function ImageLightbox(props: {
  images: () => readonly LightboxImage[];
  index: () => number | null;
  active?: () => boolean;
  onChangeIndex: (index: number | null) => void;
  onOpenInTab?: (localPath: string) => void;
}) {
  const current = computed<LightboxImage | null>(() => {
    const idx = props.index();
    const list = props.images();
    if (idx === null || idx < 0 || idx >= list.length) return null;
    return list[idx] ?? null;
  });

  const keysActive = () => current() !== null && (props.active?.() ?? true);
  const close = () => props.onChangeIndex(null);
  const step = (delta: -1 | 1) => {
    const idx = props.index();
    const list = props.images();
    if (idx === null || list.length <= 1) return;
    props.onChangeIndex((idx + delta + list.length) % list.length);
  };

  const caption = computed(() => {
    const item = current();
    if (!item) return "";
    const text = item.title?.trim() || item.alt?.trim() || "";
    if (text) return text;
    if (item.localPath) return pathBasename(item.localPath);
    return "";
  });

  return <If when={current() !== null}>
    <View testID="image-lightbox"
      role="dialog"
      accessibilityLabel={caption() || "Image preview"}
      class="absolute inset-0 flex-col bg-scrim"
      style={{ zIndex: 30 }}>
      <If when={keysActive()}>
        <DialogKeys dismiss={close} />
      </If>
      <If when={!!caption()}>
        <View class="absolute left-0 right-0 top-3 items-center px-12" style={{ pointerEvents: "none", zIndex: 1 }}>
          <View class="max-w-[70%] rounded-(--radius-overlay) border border-border bg-popover px-3 py-1"
            style={{ boxShadow: pillShadow() }}>
            <Type testID="lightbox-caption" role="body" tone="popover-foreground" lines={1} overflow="ellipsis">
              {caption()}
            </Type>
          </View>
        </View>
      </If>

      <ZoomableImageView
        src={current()!.src}
        accessibilityLabel={caption() || "Image preview"}
        imageTestID="lightbox-image"
        testPrefix="lightbox"
        padding={48}
        backdropDismiss={close}
        keyboardActive={keysActive}
        onStep={props.images().length > 1 ? step : undefined}
        leadingControls={() => props.images().length > 1 ? <>
          <IconButton icon="chevronLeft" label="Previous image" testID="lightbox-prev" onPress={() => step(-1)} />
          <View class="px-1">
            <Type testID="lightbox-counter" role="mono" tone="muted-foreground" class="tabular-nums">
              {`${(props.index() ?? 0) + 1} / ${props.images().length}`}
            </Type>
          </View>
          <IconButton icon="chevron" label="Next image" testID="lightbox-next" onPress={() => step(1)} />
          <PillDivider />
        </> : null}
        trailingControls={() => <>
          <PillDivider />
          <If when={!!current()?.localPath && !!props.onOpenInTab}>
            <IconButton icon="file" label="Open in tab" testID="lightbox-open-tab"
              onPress={() => {
                const target = current()?.localPath;
                close();
                if (target) props.onOpenInTab?.(target);
              }} />
          </If>
          <IconButton icon="close" label="Close image preview" testID="lightbox-close" onPress={close} />
        </>}
      />
    </View>
  </If>;
}
