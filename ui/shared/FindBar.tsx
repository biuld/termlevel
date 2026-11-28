import { token, View, type InputRef, type JSX } from "nsh";
import { Input } from "nsh/base";
import { DialogKeys, IconButton } from "./controls";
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
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
}) {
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
    <DialogKeys dismiss={props.onClose} />
    <View class="h-[28px] flex-row items-center gap-0.5">
      {props.leading}
      <View class="h-(--height-control) min-w-0 flex-1 flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-search-field px-2">
        <Icon name="search" size={token("icon-size")} color={token("icon")} />
        <Input ref={(node) => { props.inputRef?.(node); }} testID={props.testIDs.input}
          accessibilityLabel={props.accessibilityLabel} value={props.query}
          autoFocus={props.autoFocus} placeholder={props.placeholder} submitBehavior="submit"
          onChange={({ value }) => props.onQuery(value)} onSubmit={props.onNext}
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
