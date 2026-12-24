import { token, View, type JSX } from "nsh";
import { Button, Popover } from "nsh/base";
import { DialogKeys, Hint, overlaySurfaceClass } from "../../../shared/controls";
import { Icon, type IconName } from "../../../shared/icons";
import { Type } from "../../../shared/type";

export function FilterChip(props: {
  testID: string;
  label: string;
  accessibilityLabel: string;
  tooltip?: string;
  icon?: IconName;
  primary?: boolean;
  active: boolean;
  open?: boolean;
  chevron?: boolean;
  disabled?: boolean;
  onPress?: () => void;
}) {
  const highlighted = () => props.active || !!props.open;
  return <Button testID={props.testID} accessibilityLabel={props.accessibilityLabel}
    selected={props.active}
    disabled={props.disabled}
    tooltip={props.tooltip ? <Hint placement="bottom">{props.tooltip}</Hint> : undefined}
    onPress={props.onPress}
    class="h-[22px] max-w-[190px] shrink flex-row items-center gap-1 rounded-(--radius-control) border px-2 focus-visible:ring-1 ring-sidebar-ring"
    classList={{
      "border-primary/40 bg-primary/15": props.active,
      "border-border bg-control-hover": !props.active && !!props.open,
      "border-transparent hover:border-border/70 hover:bg-control-hover active:bg-control-pressed": !highlighted(),
      "opacity-40": !!props.disabled,
    }}>
    <If when={!!props.icon}>
      <Icon name={props.icon!} size={11}
        color={token(props.active ? "primary" : props.primary ? "icon-active" : "icon")} />
    </If>
    <Type role="caption"
      tone={props.active || props.primary || props.open ? "foreground" : "muted-foreground"}
      class="min-w-0 shrink font-medium" lines={1} overflow="ellipsis-middle">
      {props.label}
    </Type>
    <If when={props.chevron !== false}>
      <Icon name="down" size={9} color={token(highlighted() ? "foreground" : "subtle-foreground")} />
    </If>
  </Button>;
}

export function FilterPopover(props: {
  open: () => boolean;
  setOpen: (open: boolean) => void;
  widthClass: string;
  trigger: JSX.Element;
  children: JSX.Element;
}) {
  return <Popover open={props.open()} onOpenChange={({ open }) => props.setOpen(open)}
    placement="bottom" align="start" offset={5} margin={8}
    popupClass={`${props.widthClass} ${overlaySurfaceClass}`}
    popupStyle={{ boxShadow: [{ x: 0, y: 10, blur: 28, color: token("panel-shadow") }] }}
    trigger={props.trigger}>
    <View class="flex-col">
      <DialogKeys dismiss={() => props.setOpen(false)} />
      {props.children}
    </View>
  </Popover>;
}

export function PopoverRow(props: {
  testID: string;
  label: string;
  accessibilityLabel?: string;
  icon?: IconName;
  badge?: string;
  badgeMono?: boolean;
  active: boolean;
  onPress: () => void;
}) {
  return <Button testID={props.testID}
    accessibilityLabel={props.accessibilityLabel ?? props.label}
    selected={props.active}
    onPress={props.onPress}
    class="h-[28px] w-full flex-row items-center gap-2 rounded-(--radius-tab) border px-2 focus-visible:ring-1 ring-ring"
    classList={{
      "bg-control-selected border-search-selection-border": props.active,
      "border-transparent hover:bg-control-hover active:bg-control-pressed": !props.active,
    }}>
    <If when={!!props.icon}>
      <Icon name={props.icon!} size={12} color={token(props.active ? "primary" : "search-icon")} />
    </If>
    <Type role="body" tone={props.active ? "foreground" : "muted-foreground"}
      class={`min-w-0 flex-1 ${props.active ? "font-medium" : ""}`} lines={1} overflow="ellipsis-middle">
      {props.label}
    </Type>
    <If when={!!props.badge}>
      <View class="shrink-0 rounded-(--radius-control) border border-border/80 bg-search-surface px-1.5 py-px">
        <Type role="caption" family={props.badgeMono ? "mono" : "ui"} tone="subtle-foreground">
          {props.badge!}
        </Type>
      </View>
    </If>
    <If when={props.active}>
      <Icon name="check" size={12} color={token("primary")} />
    </If>
  </Button>;
}
