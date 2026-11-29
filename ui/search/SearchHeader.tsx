import { token, View, type InputRef } from "nsh";
import { Button, Input } from "nsh/base";
import { Menu } from "nsh/desktop";
import { Hint, IconButton } from "../shared/controls";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import type { SearchDirectoryScope, SearchHostOption, SearchHostState, SearchOptions, SearchScopeTab } from "./types";

function hostDotColor(state: SearchHostState): string {
  switch (state) {
    case "connected": return token("notification-success");
    case "connecting": return token("primary");
    case "error": return token("destructive");
    default: return token("subtle-foreground");
  }
}

export function SearchHeader(props: {
  mode: "floating" | "tab";
  hosts: readonly SearchHostOption[];
  activeHostId: string;
  onSelectHost: (hostId: string) => void;
  query: string;
  onQueryChange: (value: string) => void;
  onSubmit: () => void;
  inputRef: (ref: InputRef | null) => void;
  scope: SearchScopeTab;
  onSelectScope: (scope: SearchScopeTab) => void;
  hasOutput: boolean;
  hasFileSearch: boolean;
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
  const showHosts = () => props.hosts.length > 1;
  const showDirScope = () => (props.scope === "all" || props.scope === "files" || props.scope === "text")
    && props.dirScopes.length > 0;
  const showTextOptions = () => props.scope === "text" && props.hasFileSearch;
  const showVisibilityOptions = () => (props.scope === "files" || props.scope === "text") && props.hasFileSearch;
  const showGlobRow = () => props.mode === "tab" && showTextOptions();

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

  function ScopeTab(tabProps: { value: SearchScopeTab; label: string }) {
    const active = () => props.scope === tabProps.value;
    return <Button testID={`search-scope-${tabProps.value}`} selected={active()}
      onPress={() => props.onSelectScope(tabProps.value)}
      class="h-(--height-control) items-center justify-center rounded-(--radius-control) px-2.5 hover:bg-control-hover"
      classList={{ "bg-search-scope-selected": active() }}>
      <Type role="label" tone={active() ? "foreground" : "muted-foreground"}>{tabProps.label}</Type>
    </Button>;
  }

  function OptionToggle(toggleProps: {
    active: () => boolean; label: string; testID: string; onPress: () => void; text: string;
  }) {
    return <Button testID={toggleProps.testID} accessibilityLabel={toggleProps.label}
      tooltip={<Hint>{toggleProps.label}</Hint>}
      selected={toggleProps.active()} onPress={toggleProps.onPress}
      class="h-(--height-control) min-w-(--height-control) items-center justify-center rounded-(--radius-control) px-1.5 hover:bg-control-hover"
      classList={{ "bg-control-selected": toggleProps.active() }}>
      <Type role="label" tone={toggleProps.active() ? "foreground" : "muted-foreground"}>{toggleProps.text}</Type>
    </Button>;
  }

  return <View class="gap-2 border-b border-border px-3 pb-2 pt-2.5">
    <If when={showHosts()}>
      <View testID="search-host-tabs" class="flex-row items-center gap-1">
        <Each of={[...props.hosts]} key={(host) => host.id}>{(host) => {
          const active = () => host().id === props.activeHostId;
          return <Button testID={`search-host-${host().id}`} selected={active()}
            onPress={() => props.onSelectHost(host().id)}
            class="h-6 flex-row items-center gap-1.5 rounded-(--radius-control) border px-2 hover:bg-control-hover"
            classList={{
              "border-search-selection-border bg-search-scope-selected": active(),
              "border-transparent": !active(),
            }}>
            <View class="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: hostDotColor(host().state) }} />
            <Type role="label" tone={active() ? "foreground" : "muted-foreground"} lines={1}>{host().label}</Type>
          </Button>;
        }}</Each>
      </View>
    </If>

    <View class="h-(--height-toolbar) flex-row items-center gap-1.5 rounded-(--radius-tab) border border-border bg-search-field pl-3 pr-1.5">
      <Icon name="search" size={token("icon-size")} color={token("search-icon")} />
      <Input ref={props.inputRef} testID="search-files-query"
        accessibilityLabel="Search terminals, files, text and output"
        value={props.query} autoFocus placeholder="Search everywhere" submitBehavior="submit"
        onChange={({ value }) => props.onQueryChange(value)}
        onSubmit={props.onSubmit}
        class="h-(--height-control) min-w-0 flex-1 bg-transparent px-1 text-(length:--text-title) text-foreground" />
      <If when={props.mode === "floating" && !!props.onOpenInTab}>
        <IconButton icon="maximize" label="Open in Search tab" color={token("search-icon")}
          testID="search-open-tab" onPress={() => props.onOpenInTab?.()} />
      </If>
      <If when={!!props.onClose}>
        <IconButton icon="close" label={props.mode === "tab" ? "Close Search tab" : "Close search"}
          color={token("search-icon")} testID="search-close" onPress={() => props.onClose?.()} />
      </If>
    </View>

    <View class="flex-row items-center gap-1">
      <View class="flex-row items-center gap-1">
        <ScopeTab value="all" label="All" />
        <ScopeTab value="terminals" label="Terminals" />
        <ScopeTab value="files" label="Files" />
        <ScopeTab value="text" label="Text" />
        <If when={props.hasOutput}><ScopeTab value="output" label="Output" /></If>
      </View>
      <View class="flex-1" />
      <If when={showDirScope() && !!props.activeDirScope}>
        <Button testID="search-dir-scope" accessibilityLabel="Choose search directory scope"
          disabled={props.dirScopes.length <= 1}
          onPress={openScopeMenu}
          class="h-(--height-control) max-w-[200px] flex-row items-center gap-1 rounded-(--radius-control) border border-border bg-search-icon-tile px-2 hover:bg-control-hover">
          <Icon name="folder" size={12} color={token("search-icon")} />
          <Type role="caption" tone="foreground" class="min-w-0 shrink" lines={1} overflow="ellipsis-middle">
            {props.activeDirScope?.label ?? ""}
          </Type>
          <If when={props.dirScopes.length > 1}>
            <Icon name="down" size={11} color={token("search-icon")} />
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
        <View class="h-7 flex-1 flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-search-field px-2">
          <Type role="caption" tone="muted-foreground">Include</Type>
          <Input testID="search-include-globs" value={props.includeGlobsText}
            placeholder="e.g. *.ts, src/**"
            onChange={({ value }) => props.onIncludeGlobsChange(value)}
            class="h-6 min-w-0 flex-1 bg-transparent text-(length:--text-caption) text-foreground" />
        </View>
        <View class="h-7 flex-1 flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-search-field px-2">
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
