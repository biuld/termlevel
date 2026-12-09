import { token, View } from "nsh";
import { IconButton } from "../shared/controls";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import { highlightRanges, ResultButton, ResultIconTile, RowTag } from "./row-chrome";
import type { SearchActionMatch, SearchHistoryEntry, SearchScopeTab } from "./types";

const SCOPE_LABELS: Record<SearchScopeTab, string> = {
  all: "All",
  terminals: "Terminals",
  files: "Files",
  symbols: "Symbols",
  text: "Text",
  output: "Output",
  actions: "Actions",
};

export function scopeDisplayLabel(scope: SearchScopeTab): string {
  return SCOPE_LABELS[scope] ?? scope;
}

export function ActionResultRow(props: {
  match: SearchActionMatch;
  index: number;
  badge?: string;
  active: boolean;
  mode?: "floating" | "tab";
  open: () => void;
}) {
  const action = () => props.match.action;
  const detail = () => action().detail
    ? `${action().category} · ${action().detail}`
    : action().category;
  const label = () => [action().title, action().category, action().stateLabel, action().shortcut]
    .filter(Boolean).join(", ");
  return <ResultButton testID={`search-action-${action().id}`} open={props.open} active={props.active}
    mode={props.mode} label={label()}>
    <ResultIconTile mode={props.mode}>
      <Icon name={action().icon ?? "arrow"} size={token("icon-size")}
        color={token(props.mode === "tab" ? "icon" : "search-icon")} />
    </ResultIconTile>
    <View class="min-w-0 flex-1 flex-col gap-0.5">
      <View class="min-w-0 flex-row items-center gap-1.5">
        <Type role="body" class="min-w-0 shrink font-semibold" lines={1}>
          {highlightRanges(action().title, props.match.ranges)}
        </Type>
        <If when={!!props.badge}><RowTag label={props.badge!} accent mode={props.mode} /></If>
        <If when={!!action().stateLabel}><RowTag label={action().stateLabel!} mode={props.mode} /></If>
      </View>
      <Type role="caption" lines={1} overflow="ellipsis-middle">{detail()}</Type>
    </View>
    <If when={!!action().shortcut}>
      <View class="shrink-0 rounded-(--radius-control) border px-1.5 py-0.5"
        classList={{
          "border-search-icon-border bg-search-icon-tile": props.mode !== "tab",
          "border-border bg-editor-tab-bar": props.mode === "tab",
        }}>
        <Type role="mono" tone="muted-foreground">{action().shortcut!}</Type>
      </View>
    </If>
  </ResultButton>;
}

export function HistoryResultRow(props: {
  entry: SearchHistoryEntry;
  index: number;
  active: boolean;
  mode?: "floating" | "tab";
  open: () => void;
  onRemove?: () => void;
}) {
  const flags = () => [
    props.entry.caseSensitive ? "Aa" : "",
    props.entry.regex ? ".*" : "",
    props.entry.wholeWord ? "ab" : "",
  ].filter(Boolean).join(" ");
  const scopeTag = () => scopeDisplayLabel(props.entry.scope);
  const label = () => `Recent search: ${props.entry.query} (${scopeTag()})`;

  return <View class="w-full flex-row items-center gap-1">
    <View class="min-w-0 flex-1">
      <ResultButton testID={`search-history-${props.index}`} open={props.open} active={props.active}
        mode={props.mode} label={label()}>
        <ResultIconTile mode={props.mode}>
          <Icon name="history" size={token("icon-size")}
            color={token(props.mode === "tab" ? "icon" : "search-icon")} />
        </ResultIconTile>
        <View class="min-w-0 flex-1 flex-col gap-0.5">
          <Type role="body" class="font-semibold" lines={1}>{props.entry.query}</Type>
          <Type role="caption" lines={1}>
            {flags() ? `Recent search · ${flags()}` : "Recent search"}
          </Type>
        </View>
        <RowTag label={scopeTag()} mode={props.mode} />
      </ResultButton>
    </View>
    <If when={!!props.onRemove}>
      <IconButton icon="close" label={`Remove "${props.entry.query}" from search history`}
        testID={`search-history-remove-${props.index}`}
        color={token(props.mode === "tab" ? "icon" : "search-icon")}
        onPress={() => props.onRemove?.()} />
    </If>
  </View>;
}
