import { Text, token, View, type JSX } from "nsh";
import { Button } from "nsh/base";
import { Type } from "../shared/type";
import type { SearchRange } from "./types";

export function ResultButton(props: {
  testID: string; active: boolean; open: () => void; label?: string; tooltip?: JSX.Element;
  mode?: "floating" | "tab"; children: JSX.Element;
}) {
  const isTab = () => props.mode === "tab";
  return <Button testID={props.testID} onPress={props.open} accessibilityLabel={props.label}
    selected={props.active}
    tooltip={props.tooltip}
    class="h-(--height-search-row) w-full flex-row items-center gap-2.5 rounded-(--radius-tab) border px-2.5 focus-visible:ring-1 ring-ring"
    classList={{
      "bg-control-selected border-search-selection-border": props.active && !isTab(),
      "bg-tab-selected border-tab-selected-border": props.active && isTab(),
      "border-transparent hover:bg-tab-hover": !props.active && isTab(),
      "border-transparent hover:bg-control-hover": !props.active && !isTab(),
    }}>
    {props.children}
    <View class="h-5 w-6 shrink-0 items-center justify-center rounded-(--radius-control)"
      classList={{
        "border border-search-icon-border bg-search-icon-tile": props.active && !isTab(),
        "border border-border bg-sidebar": props.active && isTab(),
      }}>
      <If when={props.active}><Type role="caption" tone="foreground">↵</Type></If>
    </View>
  </Button>;
}

export function ResultIconTile(props: { mode?: "floating" | "tab"; children: JSX.Element }) {
  const isTab = () => props.mode === "tab";
  return <View testID="search-result-icon"
    class="h-(--height-tab) w-(--height-tab) shrink-0 items-center justify-center rounded-(--radius-tab) border"
    classList={{
      "border-border bg-editor-tab-bar": isTab(),
      "border-search-icon-border bg-search-icon-tile": !isTab(),
    }}>
    {props.children}
  </View>;
}

export function RowTag(props: { label: string; accent?: boolean; mode?: "floating" | "tab" }) {
  const isTab = () => props.mode === "tab";
  return <View class="shrink-0 rounded-(--radius-control) border px-1.5 py-0.5"
    classList={{
      "border-search-selection-border bg-search-scope-selected": !!props.accent && !isTab(),
      "border-tab-selected-border bg-tab-selected": !!props.accent && isTab(),
      "border-border bg-search-icon-tile": !props.accent && !isTab(),
      "border-border bg-editor-tab-bar": !props.accent && isTab(),
    }}>
    <Type role="caption" tone={props.accent ? "foreground" : "muted-foreground"}>{props.label}</Type>
  </View>;
}

export function highlightRanges(text: string, ranges: SearchRange[]) {
  const parts: JSX.Element[] = [];
  let at = 0;
  for (const range of ranges) {
    const start = Math.max(at, Math.min(text.length, range.start));
    const end = Math.max(start, Math.min(text.length, range.end));
    if (start > at) parts.push(<Text>{text.slice(at, start)}</Text>);
    if (end > start) {
      parts.push(<Text style={{ backgroundColor: token("search-match") }}>{text.slice(start, end)}</Text>);
    }
    at = end;
  }
  if (at < text.length) parts.push(<Text>{text.slice(at)}</Text>);
  return parts.length ? parts : text;
}
