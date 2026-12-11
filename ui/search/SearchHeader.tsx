import { token, View, type InputRef } from "nsh";
import { Button, Input } from "nsh/base";
import { Menu } from "nsh/desktop";
import { DetailHint, Hint, IconButton } from "../shared/controls";
import { hostIconName, hostStatusIconColor, LOCAL_HOST_ICON } from "../shared/host-icons";
import { Icon, type IconName } from "../shared/icons";
import { Type } from "../shared/type";
import { scopeDisplayLabel } from "./extra-rows";
import { COMPACT_HEADER_WIDTH_THRESHOLD } from "./panel-size";
import type { SearchDirectoryScope, SearchHistoryEntry, SearchHostOption, SearchOptions, SearchScopeTab } from "./types";

function resolveHostIcon(host: SearchHostOption): IconName {
  return host.icon ?? (host.isLocal ? LOCAL_HOST_ICON : hostIconName("server"));
}

function hostTabTooltipMeta(state: SearchHostOption["state"]): string {
  switch (state) {
    case "connected": return "Connected";
    case "connecting": return "Connecting…";
    case "error": return "Error";
    default: return "Disconnected";
  }
}

function hostTabTooltipDetail(host: SearchHostOption): string | undefined {
  if (host.state === "connected" && host.daemonStale) {
    return host.isLocal
      ? "Older termleveld running — restart in Settings → Hosts."
      : "Older termleveld running — update termleveld on this host.";
  }
  if (host.state === "disconnected") return "Disconnected — select to connect.";
  return undefined;
}

export function SearchHeader(props: {
  mode: "floating" | "tab";
  width?: number;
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
  const hasScopeControls = () => (showDirScope() && !!props.activeDirScope) || showVisibilityOptions();
  const stackScopeControls = () => props.width != null && props.width < COMPACT_HEADER_WIDTH_THRESHOLD;
  const showGlobRow = () => isTab() && showTextOptions();
  const hasTrailingInputActions = () => ((props.historyEntries?.length ?? 0) > 0 && !!props.onSelectHistory)
    || (!isTab() && !!props.onOpenInTab)
    || !!props.onClose;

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
      class="h-(--height-control) items-center justify-center rounded-(--radius-control) px-2"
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
      class="h-6 min-w-6 shrink-0 items-center justify-center rounded-(--radius-control) px-1.5 focus-visible:ring-2 ring-ring"
      classList={{
        "hover:bg-tab-hover": isTab() && !toggleProps.active(),
        "hover:bg-control-hover": !isTab() && !toggleProps.active(),
        "bg-tab-selected": isTab() && toggleProps.active(),
        "bg-control-selected": !isTab() && toggleProps.active(),
      }}>
      <Type role="caption" family="mono" tone={toggleProps.active() ? "foreground" : "muted-foreground"}>
        {toggleProps.text}
      </Type>
    </Button>;
  }

  function VisibilityToggle(toggleProps: {
    active: () => boolean;
    icon: () => IconName;
    title: string;
    includedDetail: string;
    excludedDetail: string;
    accessibilityLabel: string;
    testID: string;
    onPress: () => void;
  }) {
    const iconColor = () => token(toggleProps.active() ? "primary" : "muted-foreground");
    return <Button testID={toggleProps.testID} accessibilityLabel={toggleProps.accessibilityLabel}
      tooltip={<DetailHint
        title={toggleProps.title}
        meta={toggleProps.active() ? "Included" : "Excluded"}
        metaDot={iconColor()}
        metaDotHollow={!toggleProps.active()}
        detail={toggleProps.active() ? toggleProps.includedDetail : toggleProps.excludedDetail}
      />}
      selected={toggleProps.active()} onPress={toggleProps.onPress}
      class="h-full w-[26px] shrink-0 items-center justify-center focus-visible:ring-2 ring-ring"
      classList={{
        "hover:bg-tab-hover": isTab() && !toggleProps.active(),
        "hover:bg-control-hover": !isTab() && !toggleProps.active(),
        "bg-tab-selected": isTab() && toggleProps.active(),
        "bg-control-selected": !isTab() && toggleProps.active(),
      }}>
      <Icon name={toggleProps.icon()} size={14} color={iconColor()} />
    </Button>;
  }

  function ScopeControls(controlProps: { stacked: boolean }) {
    return <>
      <If when={showDirScope() && !!props.activeDirScope}>
        <Button testID="search-dir-scope" accessibilityLabel="Choose search directory scope"
          disabled={props.dirScopes.length <= 1}
          onPress={openScopeMenu}
          class="h-(--height-control) min-w-0 shrink flex-row items-center gap-1 rounded-(--radius-control) border border-border px-2"
          classList={{
            "max-w-[220px]": !controlProps.stacked,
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
      <If when={controlProps.stacked}>
        <View class="flex-1" />
      </If>
      <If when={showVisibilityOptions()}>
        <View class="h-(--height-control) shrink-0 flex-row items-center overflow-hidden rounded-(--radius-control) border border-border"
          classList={{
            "bg-sidebar": isTab(),
            "bg-search-icon-tile": !isTab(),
          }}>
          <VisibilityToggle
            active={() => props.options.includeHidden}
            icon={() => props.options.includeHidden ? "eye" : "eyeOff"}
            title="Hidden files"
            includedDetail="Searching dotfiles and hidden folders."
            excludedDetail="Dotfiles and hidden folders are skipped."
            accessibilityLabel="Include hidden files"
            testID="search-hidden"
            onPress={() => props.onToggleOption("includeHidden")}
          />
          <View class="h-3.5 w-px shrink-0 bg-border" />
          <VisibilityToggle
            active={() => props.options.includeIgnored}
            icon={() => "fileIgnored"}
            title="Ignored files"
            includedDetail="Searching paths matched by .gitignore."
            excludedDetail="Paths matched by .gitignore are skipped."
            accessibilityLabel="Include ignored files"
            testID="search-ignored"
            onPress={() => props.onToggleOption("includeIgnored")}
          />
        </View>
      </If>
    </>;
  }

  return <View class="gap-2 border-b border-border px-3 pb-2 pt-2.5"
    classList={{ "bg-editor-tab-bar": isTab() }}>
    <If when={showHosts()}>
      <View testID="search-host-tabs" class="flex-row items-center gap-1">
        <Each of={[...props.hosts]} key={(host) => host.id}>{(host) => {
          const active = () => host().id === props.activeHostId;
          const iconColor = () => hostStatusIconColor(host().state);
          return <Button testID={`search-host-${host().id}`} selected={active()}
            tooltip={<DetailHint
              title={host().label}
              meta={hostTabTooltipMeta(host().state)}
              metaDot={iconColor()}
              metaDotHollow={host().state === "disconnected"}
              detail={hostTabTooltipDetail(host())}
            />}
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
              <Icon name={resolveHostIcon(host())} size={12} color={iconColor()} />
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
      <If when={showTextOptions()}>
        <View class="shrink-0 flex-row items-center gap-0.5">
          <OptionToggle active={() => props.options.caseSensitive} label="Match case" testID="search-case"
            onPress={() => props.onToggleOption("caseSensitive")} text="Aa" />
          <OptionToggle active={() => props.options.wholeWord} label="Match whole word" testID="search-whole-word"
            onPress={() => props.onToggleOption("wholeWord")} text="ab" />
          <OptionToggle active={() => props.options.regex} label="Use regular expression" testID="search-regex"
            onPress={() => props.onToggleOption("regex")} text=".*" />
        </View>
        <If when={hasTrailingInputActions()}>
          <View class="h-3.5 w-px shrink-0 bg-border" />
        </If>
      </If>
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

    <View class="flex-row items-center justify-between gap-2">
      <View class="shrink-0 flex-row items-center gap-0.5">
        <ScopeTab value="all" label="All" />
        <ScopeTab value="terminals" label="Terminals" />
        <ScopeTab value="files" label="Files" />
        <If when={!!props.hasSymbolSearch}><ScopeTab value="symbols" label="Symbols" /></If>
        <ScopeTab value="text" label="Text" />
        <If when={props.hasOutput}><ScopeTab value="output" label="Output" /></If>
        <If when={!!props.hasActions}><ScopeTab value="actions" label="Actions" /></If>
      </View>
      <If when={!stackScopeControls() && hasScopeControls()}>
        <View testID="search-scope-controls" class="min-w-0 shrink flex-row items-center gap-1.5">
          <ScopeControls stacked={false} />
        </View>
      </If>
    </View>

    <If when={stackScopeControls() && hasScopeControls()}>
      <View testID="search-scope-controls" class="flex-row items-center gap-1.5">
        <ScopeControls stacked={true} />
      </View>
    </If>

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
