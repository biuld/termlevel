import { token, View, type InputRef } from "nsh";
import { Button, Input } from "nsh/base";
import { Menu } from "nsh/desktop";
import { Hint, IconButton } from "../shared/controls";
import { hostIconName, hostStatusIconColor, LOCAL_HOST_ICON } from "../shared/host-icons";
import { Icon, type IconName } from "../shared/icons";
import { Type } from "../shared/type";
import { scopeDisplayLabel } from "./extra-rows";
import type { SearchDirectoryScope, SearchHistoryEntry, SearchHostOption, SearchOptions, SearchScopeTab } from "./types";

function resolveHostIcon(host: SearchHostOption): IconName {
  return host.icon ?? (host.isLocal ? LOCAL_HOST_ICON : hostIconName("server"));
}

function resolveHostIconColor(host: SearchHostOption): string {
  if (host.state === "connected" && host.daemonStale) return token("git-modified");
  return hostStatusIconColor(host.state);
}

export function SearchHeader(props: {
  mode: "floating" | "tab";
  hosts: readonly SearchHostOption[];
  activeHostId: string;
  onSelectHost: (hostId: string) => void;
  query: string;
  onQueryChange: (value: string) => void;
  onCompositionChange?: (composing: boolean) => void;
  onSubmit: () => void;
  inputRef: (ref: InputRef | null) => void;
  scope: SearchScopeTab;
  onSelectScope: (scope: SearchScopeTab) => void;
  hasOutput: boolean;
  hasFileSearch: boolean;
  hasSymbolSearch?: boolean;
  hasActions?: boolean;
  historyEntries?: readonly SearchHistoryEntry[];
  onSelectHistory?: (entry: SearchHistoryEntry) => void;
  onClearHistory?: () => void;
  dirScopes: readonly SearchDirectoryScope[];
  activeDirScope: SearchDirectoryScope | undefined;
  onSelectDirScope: (scopeId: string) => void;
  options: SearchOptions;
  onToggleOption: (key: "caseSensitive" | "regex" | "wholeWord" | "includeHidden" | "includeIgnored") => void;
  includeGlobsText: string;
  excludeGlobsText: string;
  onIncludeGlobsChange: (value: string) => void;
  onExcludeGlobsChange: (value: string) => void;
  onOpenInTab?: () => void;
  onClose?: () => void;
}) {
  const isTab = () => props.mode === "tab";
  const showHosts = () => props.hosts.length > 1;
  const showDirScope = () => (props.scope === "all" || props.scope === "files" || props.scope === "symbols" || props.scope === "text")
    && props.dirScopes.length > 0;
  const showTextOptions = () => props.scope === "text" && props.hasFileSearch;
  const showVisibilityOptions = () => (props.scope === "files" || props.scope === "symbols" || props.scope === "text") && props.hasFileSearch;
  const showGlobRow = () => isTab() && showTextOptions();

  function openScopeMenu() {
    if (props.dirScopes.length <= 1) return;
    const primary = props.dirScopes.filter((item) => item.kind !== "group" || item.id === props.dirScopes[0]?.id);
    const otherGroups = props.dirScopes.filter((item) => !primary.includes(item));
    const toMenuItem = (item: SearchDirectoryScope) => ({
      label: item.detail ? `${item.label} · ${item.detail}` : item.label,
      checked: item.id === props.activeDirScope?.id,
      onSelect: () => props.onSelectDirScope(item.id),
    });
    const items = [
      ...primary.map(toMenuItem),
      ...(otherGroups.length > 0 ? [{ type: "separator" as const }, ...otherGroups.map(toMenuItem)] : []),
    ];
    void Menu.popup(items);
  }

  function openHistoryMenu() {
    const entries = props.historyEntries ?? [];
    if (entries.length === 0) return;
    const items = [
      ...entries.slice(0, 15).map((entry) => ({
        label: `${entry.query}  [${scopeDisplayLabel(entry.scope)}]`,
        onSelect: () => props.onSelectHistory?.(entry),
      })),
      ...(props.onClearHistory
        ? [{ type: "separator" as const }, { label: "Clear search history", destructive: true, onSelect: () => props.onClearHistory?.() }]
        : []),
    ];
    void Menu.popup(items);
  }

  function ScopeTab(tabProps: { value: SearchScopeTab; label: string }) {
    const active = () => props.scope === tabProps.value;
    return <Button testID={`search-scope-${tabProps.value}`} selected={active()}
      onPress={() => props.onSelectScope(tabProps.value)}
      class="h-(--height-control) items-center justify-center rounded-(--radius-control) px-2.5"
      classList={{
        "hover:bg-tab-hover": isTab(),
        "hover:bg-control-hover": !isTab(),
        "bg-tab-selected": isTab() && active(),
        "bg-search-scope-selected": !isTab() && active(),
      }}>
      <Type role="label" tone={active() ? "foreground" : "muted-foreground"}>{tabProps.label}</Type>
    </Button>;
  }

  function OptionToggle(toggleProps: {
    active: () => boolean; label: string; testID: string; onPress: () => void; text: string;
  }) {
    return <Button testID={toggleProps.testID} accessibilityLabel={toggleProps.label}
      tooltip={<Hint>{toggleProps.label}</Hint>}
      selected={toggleProps.active()} onPress={toggleProps.onPress}
      class="h-(--height-control) min-w-(--height-control) items-center justify-center rounded-(--radius-control) px-1.5"
      classList={{
        "hover:bg-tab-hover": isTab(),
        "hover:bg-control-hover": !isTab(),
        "bg-tab-selected": isTab() && toggleProps.active(),
        "bg-control-selected": !isTab() && toggleProps.active(),
      }}>
      <Type role="label" tone={toggleProps.active() ? "foreground" : "muted-foreground"}>{toggleProps.text}</Type>
    </Button>;
  }

  return <View class="gap-2 border-b border-border px-3 pb-2 pt-2.5"
    classList={{ "bg-editor-tab-bar": isTab() }}>
    <If when={showHosts()}>
      <View testID="search-host-tabs" class="flex-row items-center gap-1">
        <Each of={[...props.hosts]} key={(host) => host.id}>{(host) => {
          const active = () => host().id === props.activeHostId;
          return <Button testID={`search-host-${host().id}`} selected={active()}
            onPress={() => props.onSelectHost(host().id)}
            class="h-6 flex-row items-center gap-1.5 rounded-(--radius-control) border px-2"
            classList={{
              "hover:bg-tab-hover": isTab(),
              "hover:bg-control-hover": !isTab(),
              "border-tab-selected-border bg-tab-selected": isTab() && active(),
              "border-search-selection-border bg-search-scope-selected": !isTab() && active(),
              "border-transparent": !active(),
            }}>
            <View testID={`search-host-icon-${host().id}`}
              style={{ opacity: host().state === "disconnected" ? 0.65 : 1 }}>
              <Icon name={resolveHostIcon(host())} size={12} color={resolveHostIconColor(host())} />
            </View>
            <Type role="label" tone={active() ? "foreground" : "muted-foreground"} lines={1}>{host().label}</Type>
          </Button>;
        }}</Each>
      </View>
    </If>

    <View class="flex-row items-center gap-1.5 rounded-(--radius-tab) border border-border pl-3 pr-1.5"
      classList={{
        "h-(--height-input) bg-sidebar": isTab(),
        "h-(--height-toolbar) bg-search-field": !isTab(),
      }}>
      <Icon name="search" size={token("icon-size")} color={token(isTab() ? "icon" : "search-icon")} />
      <Input ref={props.inputRef} testID="search-files-query"
        accessibilityLabel="Search terminals, files, text, output and actions"
        value={props.query} autoFocus placeholder={props.scope === "actions" ? "Search actions…" : "Search everywhere (type > for actions)"} submitBehavior="submit"
        onCompositionChange={({ composing }) => props.onCompositionChange?.(composing)}
        onChange={({ value }) => props.onQueryChange(value)}
        onSubmit={props.onSubmit}
        class="h-(--height-control) min-w-0 flex-1 bg-transparent px-1 text-foreground"
        classList={{
          "text-(length:--text-body)": isTab(),
          "text-(length:--text-title)": !isTab(),
        }} />
      <If when={(props.historyEntries?.length ?? 0) > 0 && !!props.onSelectHistory}>
        <IconButton icon="history" label="Search history (⌥↑ / ⌥↓)"
          color={token(isTab() ? "icon" : "search-icon")}
          testID="search-history-button" onPress={openHistoryMenu} />
      </If>
      <If when={!isTab() && !!props.onOpenInTab}>
        <IconButton icon="maximize" label="Open in Search tab" color={token("search-icon")}
          testID="search-open-tab" onPress={() => props.onOpenInTab?.()} />
      </If>
      <If when={!!props.onClose}>
        <IconButton icon="close" label={isTab() ? "Close Search tab" : "Close search"}
          color={token(isTab() ? "icon" : "search-icon")} testID="search-close" onPress={() => props.onClose?.()} />
      </If>
    </View>

    <View class="flex-row items-center gap-1">
      <View class="flex-row items-center gap-1">
        <ScopeTab value="all" label="All" />
        <ScopeTab value="terminals" label="Terminals" />
        <ScopeTab value="files" label="Files" />
        <If when={!!props.hasSymbolSearch}><ScopeTab value="symbols" label="Symbols" /></If>
        <ScopeTab value="text" label="Text" />
        <If when={props.hasOutput}><ScopeTab value="output" label="Output" /></If>
        <If when={!!props.hasActions}><ScopeTab value="actions" label="Actions" /></If>
      </View>
      <View class="flex-1" />
      <If when={showDirScope() && !!props.activeDirScope}>
        <Button testID="search-dir-scope" accessibilityLabel="Choose search directory scope"
          disabled={props.dirScopes.length <= 1}
          onPress={openScopeMenu}
          class="h-(--height-control) max-w-[200px] flex-row items-center gap-1 rounded-(--radius-control) border border-border px-2"
          classList={{
            "bg-sidebar hover:bg-tab-hover": isTab(),
            "bg-search-icon-tile hover:bg-control-hover": !isTab(),
          }}>
          <Icon name="folder" size={12} color={token(isTab() ? "icon" : "search-icon")} />
          <Type role="caption" tone="foreground" class="min-w-0 shrink" lines={1} overflow="ellipsis-middle">
            {props.activeDirScope?.label ?? ""}
          </Type>
          <If when={props.dirScopes.length > 1}>
            <Icon name="down" size={11} color={token(isTab() ? "icon" : "search-icon")} />
          </If>
        </Button>
      </If>
      <If when={showTextOptions()}>
        <OptionToggle active={() => props.options.caseSensitive} label="Match case" testID="search-case"
          onPress={() => props.onToggleOption("caseSensitive")} text="Aa" />
        <OptionToggle active={() => props.options.regex} label="Use regular expression" testID="search-regex"
          onPress={() => props.onToggleOption("regex")} text=".*" />
        <OptionToggle active={() => props.options.wholeWord} label="Match whole word" testID="search-whole-word"
          onPress={() => props.onToggleOption("wholeWord")} text="ab" />
      </If>
      <If when={showVisibilityOptions()}>
        <OptionToggle active={() => props.options.includeHidden} label="Include hidden files" testID="search-hidden"
          onPress={() => props.onToggleOption("includeHidden")} text="dot" />
        <OptionToggle active={() => props.options.includeIgnored} label="Include ignored files" testID="search-ignored"
          onPress={() => props.onToggleOption("includeIgnored")} text="git" />
      </If>
    </View>

    <If when={showGlobRow()}>
      <View class="flex-row items-center gap-2">
        <View class="h-7 flex-1 flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-sidebar px-2">
          <Type role="caption" tone="muted-foreground">Include</Type>
          <Input testID="search-include-globs" value={props.includeGlobsText}
            placeholder="e.g. *.ts, src/**"
            onChange={({ value }) => props.onIncludeGlobsChange(value)}
            class="h-6 min-w-0 flex-1 bg-transparent text-(length:--text-caption) text-foreground" />
        </View>
        <View class="h-7 flex-1 flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-sidebar px-2">
          <Type role="caption" tone="muted-foreground">Exclude</Type>
          <Input testID="search-exclude-globs" value={props.excludeGlobsText}
            placeholder="e.g. *.lock, dist/**"
            onChange={({ value }) => props.onExcludeGlobsChange(value)}
            class="h-6 min-w-0 flex-1 bg-transparent text-(length:--text-caption) text-foreground" />
        </View>
      </View>
    </If>
  </View>;
}
