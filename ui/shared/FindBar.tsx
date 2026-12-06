import { signal, token, View, type InputRef, type JSX } from "nsh";
import { Input } from "nsh/base";
import { DialogKeys, Hint, IconButton } from "./controls";
import { interfaceFont } from "./fonts";
import { Icon } from "./icons";
import { Type } from "./type";

export interface FloatingFindBarTestIDs {
  root: string;
  input: string;
  count: string;
  previous: string;
  next: string;
  close: string;
}

export interface FloatingFilterBarTestIDs {
  root: string;
  input: string;
  count: string;
  close: string;
}

/**
 * Shared floating top-right find bar overlay used by both Terminal and Editor
 * panes. Clamps to the active pane's width and supports optional leading
 * controls, match-option toggles, and an expandable second row (e.g. Replace).
 */
export function FloatingFindBar(props: {
  paneWidth: number;
  maxWidth: number;
  query: string;
  placeholder: string;
  accessibilityLabel: string;
  countText: string;
  noMatches?: boolean;
  canNavigate: boolean;
  autoFocus?: boolean;
  inputRef?: (ref: InputRef | null) => void;
  testIDs: FloatingFindBarTestIDs;
  leading?: JSX.Element | null;
  options?: JSX.Element | null;
  extraRow?: JSX.Element | null;
  onQuery: (value: string) => void;
  onInputFocus?: () => void;
  onInputBlur?: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
}) {
  const composing = signal(false);
  const inset = token("gap-pane");
  const width = () => props.paneWidth > 0
    ? Math.min(props.maxWidth, Math.max(0, props.paneWidth - 2 * inset))
    : props.maxWidth;

  return <View testID={props.testIDs.root} role="search" accessibilityLabel={props.accessibilityLabel}
    class="absolute flex-col gap-1 rounded-(--radius-dialog) border border-border bg-popover p-1"
    style={{
      top: inset,
      right: inset,
      width: width(),
      zIndex: 10,
      boxShadow: [{ x: 0, y: 2, blur: 8, color: token("panel-shadow") }],
    }}>
    <DialogKeys dismiss={() => { if (!composing()) props.onClose(); }} />
    <View class="h-[28px] flex-row items-center gap-0.5">
      {props.leading}
      <View class="h-(--height-control) min-w-0 flex-1 flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-search-field px-2">
        <Icon name="search" size={token("icon-size")} color={token("icon")} />
        <Input ref={(node) => { props.inputRef?.(node); }} testID={props.testIDs.input}
          accessibilityLabel={props.accessibilityLabel} value={props.query}
          autoFocus={props.autoFocus} placeholder={props.placeholder} submitBehavior="submit"
          onFocus={() => props.onInputFocus?.()}
          onBlur={() => props.onInputBlur?.()}
          onCompositionChange={({ composing: active }) => composing.set(active)}
          onChange={({ value }) => props.onQuery(value)}
          onSubmit={() => { if (!composing()) props.onNext(); }}
          class="h-full min-w-0 flex-1 bg-transparent text-(length:--text-body) text-foreground"
          style={{ fontFamily: interfaceFont() }} />
        <If when={!!props.countText}>
          <Type testID={props.testIDs.count} role="caption"
            tone={props.noMatches ? "destructive" : "muted-foreground"}
            class="max-w-[45%] shrink-0 tabular-nums" lines={1}>{props.countText}</Type>
        </If>
      </View>
      {props.options}
      <IconButton icon="up" label="Previous match" testID={props.testIDs.previous}
        disabled={!props.canNavigate} onPress={props.onPrevious} />
      <IconButton icon="down" label="Next match" testID={props.testIDs.next}
        disabled={!props.canNavigate} onPress={props.onNext} />
      <View class="h-4 w-px shrink-0 bg-border" />
      <IconButton icon="close" label="Close find" testID={props.testIDs.close} onPress={props.onClose} />
    </View>
    {props.extraRow}
  </View>;
}

/**
 * Shared floating top-right filter bar overlay for filterable lists (e.g. Git
 * History commits). Reuses the exact popover chrome, border, shadow and width
 * clamping of `FloatingFindBar` without prev/next match navigation buttons.
 */
export function FloatingFilterBar(props: {
  paneWidth: number;
  maxWidth: number;
  query: string;
  placeholder: string;
  accessibilityLabel: string;
  countText: string;
  countTooltip?: string;
  noMatches?: boolean;
  autoFocus?: boolean;
  testIDs: FloatingFilterBarTestIDs;
  onQuery: (value: string) => void;
  onClose: () => void;
}) {
  const composing = signal(false);
  const inset = token("gap-pane");
  const width = () => props.paneWidth > 0
    ? Math.min(props.maxWidth, Math.max(0, props.paneWidth - 2 * inset))
    : props.maxWidth;

  return <View testID={props.testIDs.root} role="search" accessibilityLabel={props.accessibilityLabel}
    class="absolute flex-col gap-1 rounded-(--radius-dialog) border border-border bg-popover p-1"
    style={{
      top: inset,
      right: inset,
      width: width(),
      zIndex: 10,
      boxShadow: [{ x: 0, y: 2, blur: 8, color: token("panel-shadow") }],
    }}>
    <DialogKeys dismiss={() => { if (!composing()) props.onClose(); }} />
    <View class="h-[28px] flex-row items-center gap-0.5">
      <View class="h-(--height-control) min-w-0 flex-1 flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-search-field px-2">
        <Icon name="search" size={token("icon-size")} color={token("icon")} />
        <Input testID={props.testIDs.input} accessibilityLabel={props.accessibilityLabel}
          value={props.query} autoFocus={props.autoFocus} placeholder={props.placeholder}
          onCompositionChange={({ composing: active }) => composing.set(active)}
          onChange={({ value }) => props.onQuery(value)}
          class="h-full min-w-0 flex-1 bg-transparent text-(length:--text-body) text-foreground"
          style={{ fontFamily: interfaceFont() }} />
        <If when={!!props.countText}>
          <Type testID={props.testIDs.count} role="caption"
            tone={props.noMatches ? "destructive" : "muted-foreground"}
            tooltip={props.countTooltip ? <Hint>{props.countTooltip}</Hint> : undefined}
            class="max-w-[45%] shrink-0 tabular-nums" lines={1}>{props.countText}</Type>
        </If>
      </View>
      <View class="h-4 w-px shrink-0 bg-border" />
      <IconButton icon="close" label="Close search" testID={props.testIDs.close} onPress={props.onClose} />
    </View>
  </View>;
}
