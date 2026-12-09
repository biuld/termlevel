import { cleanup, signal, Text, token, View, type JSX, type ScrollEvent, type StyleProp, type ViewRef, type ViewStyle } from "nsh";
import { Button, Dialog, Switch, Toggle, ToggleGroup, Tooltip, type Placement } from "nsh/base";
import { Icon, type IconName } from "./icons";
import { Type } from "./type";
import { DialogKeys as NativeDialogKeys } from "termlevel/native";

const hintSurfaceClass = "rounded-(--radius-tab) border border-border bg-popover";
const detailHintSurfaceClass = "rounded-(--radius-tooltip) border border-border bg-popover";
const hintShadow = () => [{ x: 0, y: 4, blur: 14, color: token("panel-shadow") }];

const SCROLL_TOOLTIP_COOLDOWN_MS = 200;
const tooltipScrollEpoch = signal(0);
let lastTooltipScrollAt = 0;

/**
 * Dismisses any open hover tooltip and briefly defers warm-reopen during
 * wheel / scroll motion so tooltips anchored inside scrollable trees or lists
 * never slide along with scrolling content.
 */
export function dismissTooltipsOnScroll() {
  lastTooltipScrollAt = Date.now();
  tooltipScrollEpoch.update((n) => n + 1);
}

/**
 * Returns an `onScroll` callback that dismisses tooltips only when the scroll
 * offset actually changes (ignoring initial layout offset reports).
 */
export function createScrollTooltipHandler() {
  let lastX: number | null = null;
  let lastY: number | null = null;
  return (event: ScrollEvent) => {
    const x = event.offset.x;
    const y = event.offset.y;
    if (lastX !== null && lastY !== null && (Math.abs(x - lastX) >= 0.5 || Math.abs(y - lastY) >= 0.5)) {
      dismissTooltipsOnScroll();
    }
    lastX = x;
    lastY = y;
  };
}

function ScrollDismissTooltip(props: {
  placement?: Placement;
  class?: string;
  style?: StyleProp<ViewStyle>;
  children?: JSX.Element;
}) {
  const openedAt = signal<number | null>(null);
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;

  const clearPending = () => {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
  };

  cleanup(() => {
    clearPending();
  });

  // Short-circuit before reading `tooltipScrollEpoch()` when closed so high-frequency
  // scroll updates never fan out across idle rows.
  const isOpen = () => {
    const at = openedAt();
    return at !== null && at === tooltipScrollEpoch();
  };

  return <Tooltip
    open={isOpen()}
    placement={props.placement}
    offset={6}
    margin={8}
    class={props.class}
    style={props.style}
    onOpenChange={({ open, reason }) => {
      clearPending();
      if (!open) {
        openedAt.set(null);
        return;
      }
      const epoch = tooltipScrollEpoch();
      const elapsed = Date.now() - lastTooltipScrollAt;
      if (reason === "hover" && lastTooltipScrollAt > 0 && elapsed < SCROLL_TOOLTIP_COOLDOWN_MS) {
        pendingTimer = setTimeout(() => {
          pendingTimer = null;
          if (tooltipScrollEpoch() === epoch) {
            openedAt.set(epoch);
          }
        }, SCROLL_TOOLTIP_COOLDOWN_MS - elapsed);
        return;
      }
      openedAt.set(epoch);
    }}
    onClose={() => {
      clearPending();
      openedAt.set(null);
    }}
  >
    {props.children}
  </Tooltip>;
}

/** A compact, opaque hint with the same surface as other popovers. */
export function Hint(props: { children: string; lines?: number; placement?: Placement; class?: string }) {
  return <ScrollDismissTooltip
    placement={props.placement}
    class={props.class ? `${hintSurfaceClass} px-2.5 py-1 ${props.class}` : `${hintSurfaceClass} px-2.5 py-1`}
    style={{ boxShadow: hintShadow() }}
  >
    <Text class="text-(length:--text-caption) text-popover-foreground"
      style={{ numberOfLines: props.lines, textOverflow: props.lines ? "ellipsis" : undefined }}>
      {props.children}
    </Text>
  </ScrollDismissTooltip>;
}

/** Structured multi-row tooltip where each row styles and truncates independently. */
export function DetailHint(props: {
  title: string;
  meta?: string;
  metaTone?: "muted-foreground" | "subtle-foreground" | "destructive" | "git-modified" | "git-added";
  metaDot?: string;
  metaDotHollow?: boolean;
  path?: string;
  detail?: string;
  detailTone?: "muted-foreground" | "subtle-foreground" | "destructive";
  titleLines?: number;
  pathLines?: number;
  detailLines?: number;
  placement?: Placement;
}) {
  const pathLines = () => props.pathLines ?? 1;
  return <ScrollDismissTooltip
    placement={props.placement}
    class={`${detailHintSurfaceClass} max-w-80 flex-col gap-1 px-2.5 py-2`}
    style={{ boxShadow: hintShadow() }}
  >
    <View class="flex-row items-center justify-between gap-3">
      <Type role="label" tone="popover-foreground" class="min-w-0 shrink font-medium"
        lines={props.titleLines ?? 1} overflow="ellipsis">{props.title}</Type>
      <If when={props.meta}>
        <View class="max-w-32 shrink-0 flex-row items-center gap-1.5">
          <If when={!!props.metaDot}>
            <View class="h-1.5 w-1.5 shrink-0 rounded-full" style={{
              backgroundColor: props.metaDotHollow ? "transparent" : props.metaDot,
              borderWidth: props.metaDotHollow ? 1 : 0,
              borderColor: props.metaDotHollow ? props.metaDot : "transparent",
            }} />
          </If>
          <Type role="caption" tone={props.metaTone ?? "muted-foreground"} class="min-w-0 shrink"
            lines={1} overflow="ellipsis">{props.meta}</Type>
        </View>
      </If>
    </View>
    <If when={props.path}>
      <Type role="mono" tone="muted-foreground" lines={pathLines()}
        overflow={pathLines() > 1 ? "ellipsis" : "ellipsis-middle"}>{props.path}</Type>
    </If>
    <If when={props.detail}>
      <Type role="caption" tone={props.detailTone ?? (props.path ? "subtle-foreground" : "muted-foreground")}
        lines={props.detailLines ?? 1}
        overflow="ellipsis">{props.detail}</Type>
    </If>
  </ScrollDismissTooltip>;
}

/** Bind inside the dialog's mounted scope, after terminal input handlers. */
export function DialogKeys(props: { dismiss: () => void }) {
  return <NativeDialogKeys onDismiss={() => props.dismiss()} />;
}

/** Inset field on the window floor. Same surface as a sidebar pane. */
export const fieldClass = "h-(--height-input) rounded-(--radius-control) border border-sidebar-border bg-sidebar px-3 text-(length:--text-body) text-foreground";

/** Shared resize handle styling across sidebar, files, and Git panels. */
export const resizeHandleClass = "bg-transparent group-hover:bg-sidebar-border group-active:bg-ring";

/** Resize handle with a persistent 1 px divider between same-surface split panes. */
export const splitHandleClass = "bg-border group-hover:bg-sidebar-border group-active:bg-ring";

/** Shared floating overlay surface styling. */
export const overlaySurfaceClass = "overflow-hidden rounded-(--radius-overlay) border border-border bg-popover";

/** Compact ref/path tooltip constrained to the ref-tooltip token width. */
export function RefHint(props: { label: string; placement?: Placement }) {
  return <Hint placement={props.placement} class="max-w-(--width-git-ref-tooltip)">{props.label}</Hint>;
}

/** Centered modal on NSH `Dialog`. The runtime supplies the layer; this draws the window floor. */
export function AppDialog(props: {
  testID?: string;
  open: boolean;
  label: string;
  title?: string;
  description?: string;
  role?: "dialog" | "alertdialog";
  /** Width class, for example `w-[320px]`. */
  frame: string;
  dismiss: () => void;
  closeLabel?: string;
  /** When false, children sit edge to edge under the title bar. */
  padded?: boolean;
  /** When false, opening the dialog does not auto-focus its first control. */
  autoFocus?: boolean;
  children?: JSX.Element;
}) {
  const alert = props.role === "alertdialog" || props.description != null;
  return <Dialog testID={props.testID} open={props.open} animation="fade" role={props.role ?? "dialog"}
    autoFocus={props.autoFocus}
    accessibilityLabel={props.label} accessibilityDescription={props.description}
    onOpenChange={({ open }) => { if (!open) props.dismiss(); }}
    class={`m-auto overflow-hidden rounded-(--radius-panel) border border-sidebar-border bg-chrome ${props.frame}`}
    backdropClass="bg-scrim"
    style={{ boxShadow: [{ x: 0, y: 12, blur: 32, color: token("panel-shadow") }] }}>
    <DialogKeys dismiss={props.dismiss} />
    <If when={!alert && props.title != null}>
      <View class="h-(--height-toolbar) flex-row items-center gap-2 px-2">
        <Type role="body" class="min-w-0 flex-1 px-1" lines={1}>{props.title}</Type>
        <If when={props.closeLabel != null}>
          <IconButton icon="close" label={props.closeLabel ?? ""} onPress={props.dismiss} />
        </If>
      </View>
    </If>
    <View class={alert ? "gap-3 px-4 py-4" : props.padded === false ? "" : "gap-3 px-3 pb-3"}>
      <If when={alert && props.title != null}>
        <View class="gap-1">
          <Type role="title">{props.title}</Type>
          <If when={props.description != null}>
            <Type role="body" tone="muted-foreground">{props.description}</Type>
          </If>
        </View>
      </If>
      {props.children}
    </View>
  </Dialog>;
}

/** Right-aligned actions on the window floor. */
export function DialogActions(props: { children: JSX.Element }) {
  return <View class="flex-row justify-end gap-2">{props.children}</View>;
}

export function IconButton(props: {
  icon: IconName;
  label: string;
  onPress: () => void;
  testID?: string;
  color?: string;
  selected?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  hasPopup?: boolean;
  /** Compact 22×22 pt sizing for 28 pt (`h-7`) second-layer sub-headers. */
  compact?: boolean;
  /** Circle, so a hover fill matches a round control. */
  circle?: boolean;
  /** Override tooltip side (for example `"bottom"` on top window/header bars). */
  tooltipPlacement?: Placement;
}) {
  const box = props.compact ? "h-[22px] w-[22px]" : "h-(--height-control) w-(--height-control)";
  return <Button
    testID={props.testID}
    accessibilityLabel={props.label}
    selected={props.selected}
    expanded={props.expanded}
    hasPopup={props.hasPopup}
    onPress={props.onPress}
    disabled={props.disabled}
    tooltip={<Hint placement={props.tooltipPlacement}>{props.label}</Hint>}
    class={`${box} shrink-0 items-center justify-center hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-ring ${props.circle ? "rounded-full" : "rounded-(--radius-control)"}`}
    classList={{ "bg-control-selected": props.selected, "opacity-40": props.disabled }}
  >
    <Icon name={props.icon} color={props.color ?? token(props.selected ? "control-selected-foreground" : "icon")} size={props.compact ? 14 : token("icon-size")} />
  </Button>;
}

export function Action(props: { children: JSX.Element; onPress: () => void; primary?: boolean; destructive?: boolean; disabled?: boolean; testID?: string }) {
  return <Button
    testID={props.testID}
    disabled={props.disabled}
    onPress={props.onPress}
    class="h-(--height-action) items-center justify-center rounded-(--radius-control) px-3 focus-visible:ring-2 ring-ring"
    classList={{
      "bg-tab-selected": props.primary && !props.destructive,
      "hover:bg-control-hover active:bg-control-pressed": !props.primary && !props.destructive,
      "bg-destructive": props.destructive,
      "opacity-40": props.disabled,
    }}
  >
    <Text class="text-(length:--text-body) font-medium" style={{ color: token(props.destructive ? "destructive-foreground" : props.primary ? "tab-selected-foreground" : "foreground") }}>{props.children}</Text>
  </Button>;
}

/** Label + caption + right-aligned switch row shared across Settings pages. */
export function SwitchRow(props: {
  label: string;
  detail: string;
  extra?: JSX.Element;
  testID: string;
  accessibilityLabel?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const detailRef = signal<ViewRef | null>(null);
  return <View class="flex-row items-center gap-2" classList={{ "opacity-50": props.disabled }}>
    <View class="min-w-0 flex-1 gap-0.5">
      <Type role="body">{props.label}</Type>
      <View ref={(node) => detailRef.set(node)}>
        <Type role="caption">{props.detail}</Type>
      </View>
      {props.extra}
    </View>
    <Switch testID={props.testID} accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityDescribedBy={detailRef()}
      checked={props.checked} disabled={props.disabled} onChange={({ checked }) => props.onChange(checked)}
      class="shrink-0" trackClass="h-5 w-8 rounded-full bg-muted p-0.5 checked:bg-primary transition-colors"
      thumbClass="h-4 w-4 rounded-full bg-background checked:translate-x-3 transition-transform" />
  </View>;
}

/** Segmented toggle bar used for mutually exclusive settings choices. */
export function SegmentedControl<T extends string>(props: {
  options: readonly { value: T; label: string; testID: string; accessibilityLabel: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return <ToggleGroup axis="horizontal" class="flex-row rounded-(--radius-tab) bg-chrome p-0.5">
    <Each of={props.options}>{(option) =>
      <Toggle testID={option().testID} accessibilityLabel={option().accessibilityLabel}
        pressed={props.value === option().value}
        onChange={({ pressed }) => { if (pressed) props.onChange(option().value); }}
        class="h-(--height-tab) flex-1 items-center justify-center rounded-(--radius-control) aria-pressed:bg-sidebar focus-visible:ring-2 ring-sidebar-ring">
        <Text class="font-medium" style={{
          fontSize: token("text-label"),
          lineHeight: token("leading-label"),
          color: token(props.value === option().value ? "sidebar-foreground" : "muted-foreground"),
        }}>{option().label}</Text>
      </Toggle>
    }</Each>
  </ToggleGroup>;
}
