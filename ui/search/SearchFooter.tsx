import { Text, token, View } from "nsh";
import { Button } from "nsh/base";
import { Type } from "../shared/type";
import type { PathSearchResults, SearchResults, SearchScopeTab, SymbolSearchResults } from "./types";

export interface SearchStatusInput {
  openError: string;
  hostDisconnected: boolean;
  daemonStale?: boolean;
  hostIsLocal?: boolean;
  hostLabel: string;
  scope: SearchScopeTab;
  query: string;
  hasOutput: boolean;
  hasFileSearch: boolean;
  hasSymbolSearch?: boolean;
  hasActions?: boolean;
  actionPrefixActive?: boolean;
  groupSuffix: string;
  terminalCount: number;
  actionCount?: number;
  pathResults: PathSearchResults | null;
  pathPending: boolean;
  pathError: string;
  symbolResults?: SymbolSearchResults | null;
  symbolPending?: boolean;
  symbolError?: string;
  textResults: SearchResults | null;
  textPending: boolean;
  textError: string;
  outputCount: number;
  outputPending: boolean;
  outputError: string;
  outputPartial: boolean;
}

export function formatSearchStatus(input: SearchStatusInput): string {
  if (input.openError) return input.openError;
  if (input.hostDisconnected && input.scope !== "actions" && !input.actionPrefixActive) {
    return `${input.hostLabel || "Remote host"} is disconnected.`;
  }
  if (input.scope === "output" && !input.hasOutput) return "Terminal output is unavailable in preview.";
  const staleSuffix = input.daemonStale
    ? (input.hostIsLocal === false
      ? " · Older termleveld running (update termleveld on host)"
      : " · Older termleveld running (restart in Settings → Hosts)")
    : "";
  if (input.scope === "actions" || (input.scope === "all" && input.actionPrefixActive && input.hasActions)) {
    const count = input.actionCount ?? 0;
    const term = input.query.trim().replace(/^>\s*/, "");
    if (!term) return count > 0 ? `${count} ${count === 1 ? "action" : "actions"} · Search workspace commands` : "No actions available.";
    return count > 0 ? `${count} ${count === 1 ? "action" : "actions"}` : "No matching actions.";
  }
  if (!input.query.trim()) {
    if (input.scope === "output") return `Search the buffer of open terminals on this host.${staleSuffix}`;
    if (input.scope === "terminals") return `Search open terminals on this host.${staleSuffix}`;
    if (input.scope === "files") {
      return (input.hasFileSearch ? `Search file and folder names.${input.groupSuffix}` : "Select a group to search files.") + staleSuffix;
    }
    if (input.scope === "symbols") {
      return (input.hasSymbolSearch ? `Search functions, types, structs and classes.${input.groupSuffix}` : "Select a group to search symbols.") + staleSuffix;
    }
    if (input.scope === "text") {
      return (input.hasFileSearch ? `Search file contents.${input.groupSuffix}` : "Select a group to search file contents.") + staleSuffix;
    }
    return (input.hasFileSearch
      ? `Search terminals, files, ${input.hasSymbolSearch ? "symbols, " : ""}text${input.hasOutput ? " and output" : ""}.${input.groupSuffix}`
      : `Search terminals${input.hasOutput ? " and output" : ""}.`) + staleSuffix;
  }

  const parts: string[] = [];
  const pathCount = input.pathResults?.matches.length ?? 0;
  const symbolCount = input.symbolResults?.matches.length ?? 0;
  const textCount = input.textResults?.matches.length ?? 0;
  if (input.terminalCount) parts.push(`${input.terminalCount} ${input.terminalCount === 1 ? "terminal" : "terminals"}`);
  if (pathCount) parts.push(`${pathCount} ${pathCount === 1 ? "path" : "paths"}`);
  if (symbolCount) parts.push(`${symbolCount} ${symbolCount === 1 ? "symbol" : "symbols"}`);
  if (textCount && input.textResults) {
    parts.push(`${textCount} ${textCount === 1 ? "match" : "matches"} in ${input.textResults.files} ${input.textResults.files === 1 ? "file" : "files"}`);
  }
  if (input.outputCount) parts.push(`${input.outputCount} output ${input.outputCount === 1 ? "match" : "matches"}`);
  if (input.actionCount) parts.push(`${input.actionCount} ${input.actionCount === 1 ? "action" : "actions"}`);
  if (input.pathPending) {
    parts.push(input.pathResults?.scanned
      ? `Scanning (${input.pathResults.scanned.toLocaleString()})…`
      : "Scanning…");
  } else if (input.pathResults?.timedOut) {
    parts.push("Path scan stopped at safety limit");
  } else if (input.pathResults?.truncated) {
    parts.push("Path scan limited");
  }
  if (input.symbolPending) {
    parts.push(input.symbolResults?.scanned
      ? `Indexing symbols (${input.symbolResults.scanned.toLocaleString()})…`
      : "Indexing symbols…");
  } else if (input.symbolResults?.timedOut) {
    parts.push("Symbol index stopped at safety limit");
  } else if (input.symbolResults?.truncated) {
    parts.push("Symbol index limited");
  }
  if (input.textPending) parts.push("Streaming…");
  else if (input.textResults?.timedOut) parts.push("Scan stopped at time limit");
  else if (input.textResults?.truncated) parts.push("Results limited");
  if (input.outputPartial) parts.push("Output scan limited");
  if (parts.length) return parts.join(" · ") + input.groupSuffix + staleSuffix;
  if (input.textPending || input.pathPending || input.symbolPending || input.outputPending || input.textError || input.pathError || input.symbolError || input.outputError) {
    return "";
  }
  if (input.scope === "terminals") return "No terminals." + staleSuffix;
  if (input.scope === "output") return "No matches in terminal buffers." + staleSuffix;
  if ((input.scope === "files" || input.scope === "symbols" || input.scope === "text") && !input.hasFileSearch) return "Select a group to search files." + staleSuffix;
  return `No matches.${input.groupSuffix}${staleSuffix}`;
}

export function SearchFooter(props: {
  mode: "floating" | "tab";
  status: string;
  showStatus: boolean;
  isError: boolean;
  streaming: boolean;
  onStop: () => void;
  width: number;
  canOpenInTab: boolean;
  hasHistory?: boolean;
}) {
  const isTab = () => props.mode === "tab";
  return <View class="shrink-0 flex-row items-center gap-2.5 border-t border-border px-3"
    classList={{
      "h-(--height-statusbar) bg-editor-statusbar": isTab(),
      "h-(--height-toolbar) bg-search-surface": !isTab(),
    }}>
    <Text testID="search-status" class="min-w-0 flex-1 text-(length:--text-caption)"
      style={{ numberOfLines: 1, color: token(props.isError ? "destructive" : "muted-foreground") }}>
      {props.showStatus ? props.status : ""}
    </Text>
    <If when={props.streaming}>
      <Button testID="search-stop" onPress={props.onStop}
        class="shrink-0 items-center justify-center rounded-(--radius-control) border border-border px-2"
        classList={{
          "h-5 bg-sidebar hover:bg-tab-hover": isTab(),
          "h-6 bg-search-icon-tile hover:bg-control-hover": !isTab(),
        }}>
        <Type role="caption" tone="foreground">Stop</Type>
      </Button>
    </If>
    <If when={!isTab() && props.width >= 480}>
      <Shortcut keys="↑ ↓" label="Navigate" />
      <Shortcut keys="↵" label="Open" />
      <If when={props.canOpenInTab}>
        <Shortcut keys="⌘↵" label="Tab" />
      </If>
      <If when={!!props.hasHistory && props.width >= 580}>
        <Shortcut keys="⌥↑↓" label="History" />
      </If>
      <Shortcut keys="Esc" label="Close" />
    </If>
  </View>;
}

function Shortcut(props: { keys: string; label: string }) {
  return <View class="shrink-0 flex-row items-center gap-1">
    <View class="rounded-(--radius-control) border border-search-icon-border bg-search-icon-tile px-1 py-0.5">
      <Type role="caption" tone="foreground">{props.keys}</Type>
    </View>
    <Type role="caption">{props.label}</Type>
  </View>;
}
