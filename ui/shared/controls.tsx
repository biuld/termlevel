import { Text, token, View, type JSX } from "nsh";
import { Button, Dialog, Switch, Toggle, ToggleGroup, Tooltip, type Placement } from "nsh/base";
import { Icon, type IconName } from "./icons";
import { Type } from "./type";
import { DialogKeys as NativeDialogKeys } from "termlevel/native";

const hintSurfaceClass = "rounded-(--radius-overlay) border border-border bg-popover";
const hintShadow = () => [{ x: 0, y: 2, blur: 8, color: token("panel-shadow") }];

/** A compact, opaque hint with the same surface as other popovers. */
export function Hint(props: { children: string; lines?: number; placement?: Placement }) {
  if (props.placement) {
    return <Tooltip placement={props.placement} class={`${hintSurfaceClass} px-2.5 py-1`} style={{ boxShadow: hintShadow() }}>
      <Text class="text-(length:--text-caption) text-popover-foreground"
        style={{ numberOfLines: props.lines, textOverflow: props.lines ? "ellipsis" : undefined }}>
        {props.children}
      </Text>
    </Tooltip>;
  }
  return <Text
    class={`${hintSurfaceClass} px-2.5 py-1 text-(length:--text-caption) text-popover-foreground`}
    style={{ numberOfLines: props.lines, textOverflow: props.lines ? "ellipsis" : undefined, boxShadow: hintShadow() }}
  >{props.children}</Text>;
}

/** Structured multi-row tooltip where each row styles and truncates independently. */
export function DetailHint(props: {
  title: string;
  meta?: string;
  path?: string;
  detail?: string;
  titleLines?: number;
  pathLines?: number;
  detailLines?: number;
}) {
  const pathLines = () => props.pathLines ?? 1;
  return <View
    class={`${hintSurfaceClass} max-w-80 flex-col gap-0.5 px-3 py-1.5`}
    style={{ boxShadow: hintShadow() }}
  >
    <View class="flex-row items-start justify-between gap-3">
      <Type role="caption" tone="popover-foreground" class="min-w-0 shrink font-medium"
        lines={props.titleLines ?? 1} overflow="ellipsis">{props.title}</Type>
      <If when={props.meta}>
        <Type role="caption" tone="muted-foreground" class="max-w-28 shrink-0"
          lines={1} overflow="ellipsis">{props.meta}</Type>
      </If>
    </View>
    <If when={props.path}>
      <Type role="mono" tone="muted-foreground" lines={pathLines()}
        overflow={pathLines() > 1 ? "ellipsis" : "ellipsis-middle"}>{props.path}</Type>
    </If>
    <If when={props.detail}>
      <Type role="caption" tone="muted-foreground" lines={props.detailLines ?? 1}
        overflow="ellipsis">{props.detail}</Type>
    </If>
  </View>;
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
export function RefHint(props: { label: string }) {
  return <View class="max-w-(--width-git-ref-tooltip)"><Hint>{props.label}</Hint></View>;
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
  children?: JSX.Element;
}) {
  const alert = props.role === "alertdialog" || props.description != null;
  return <Dialog testID={props.testID} open={props.open} animation="fade" role={props.role ?? "dialog"}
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
  /** Circle, so a hover fill matches a round control. */
  circle?: boolean;
  /** Override tooltip side (for example `"bottom"` on top window/header bars). */
  tooltipPlacement?: Placement;
}) {
  return <Button
    testID={props.testID}
    accessibilityLabel={props.label}
    selected={props.selected}
    onPress={props.onPress}
    disabled={props.disabled}
    tooltip={<Hint placement={props.tooltipPlacement}>{props.label}</Hint>}
    class={`h-(--height-control) w-(--height-control) shrink-0 items-center justify-center hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-ring ${props.circle ? "rounded-full" : "rounded-(--radius-control)"}`}
    classList={{ "bg-control-selected": props.selected, "opacity-40": props.disabled }}
  >
    <Icon name={props.icon} color={props.color ?? token(props.selected ? "control-selected-foreground" : "icon")} size={token("icon-size")} />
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
  return <View class="flex-row items-center gap-2" classList={{ "opacity-50": props.disabled }}>
    <View class="min-w-0 flex-1 gap-0.5">
      <Type role="body">{props.label}</Type>
      <Type role="caption">{props.detail}</Type>
      {props.extra}
    </View>
    <Switch testID={props.testID} accessibilityLabel={props.accessibilityLabel ?? props.label}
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
  return <ToggleGroup class="flex-row rounded-(--radius-tab) bg-chrome p-0.5">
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
