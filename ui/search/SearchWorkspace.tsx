import { cleanup, computed, effect, keymap, List, signal, Text, token, View, type InputRef, type ListRef } from "nsh";
import { Action, createScrollTooltipHandler, dismissTooltipsOnScroll } from "../shared/controls";
import { errorMessage } from "../shared/format";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import type { WorkingIndicatorKind } from "../shared/WorkingIndicator";
import { matchSearchActions, parseActionPrefix } from "./actions";
import { buildSearchRows } from "./aggregator";
import { createHistoryCursor, resolveHistoryScope } from "./history";
import { mergeOpenFilePathHits, preferPrefixesForScope } from "./open-files";
import { DEFAULT_PANEL_WIDTH, PREVIEW_WIDTH_THRESHOLD } from "./panel-size";
import { SearchRowView } from "./result-rows";
import { sameDirScope, sameSearchHost, sameStringList, type Row } from "./rows";
import { createSearchLanes } from "./search-lanes";
import { SearchFooter, formatSearchStatus } from "./SearchFooter";
import { SearchHeader } from "./SearchHeader";
import { SearchPreviewPane } from "./SearchPreviewPane";
import type {
  OutputTransport, RecentFileHit, SearchActionItem, SearchDirectoryScope,
  SearchHandoffState, SearchHistoryEntry, SearchHistoryStore, SearchHostOption,
  SearchOptions, SearchPreviewTransport, SearchScopeTab, SearchTransport,
  TerminalHit, TerminalStatusInfo,
} from "./types";

export interface SearchWorkspaceProps {
  mode: "floating" | "tab";
  hosts: readonly SearchHostOption[];
  initialHostId: string;
  initialState?: SearchHandoffState | null;
  dirScopesForHost: (hostId: string) => SearchDirectoryScope[];
  recentFilesForScope: (hostId: string, scope: SearchDirectoryScope | undefined) => RecentFileHit[];
  transportForHost: (hostId: string) => SearchTransport | undefined;
  previewForHost?: (hostId: string) => SearchPreviewTransport | undefined;
  outputForHost?: (hostId: string) => OutputTransport | undefined;
  searchTerminals: (hostId: string, query: string) => TerminalHit[];
  describeTerminal: (id: string) => TerminalHit | undefined;
  terminalStatus?: (id: string) => TerminalStatusInfo | undefined;
  actions?: () => readonly SearchActionItem[];
  history?: SearchHistoryStore;
  indicator: WorkingIndicatorKind;
  containerWidth?: number;
  maxListHeight?: number;
  listHeightCap?: number;
  onConnectHost?: (hostId: string) => void;
  onOpenTerminal: (id: string) => void;
  onOpenFile: (hostId: string, scope: SearchDirectoryScope | undefined, path: string, line: number, column: number) => void;
  onOpenDir?: (hostId: string, scope: SearchDirectoryScope | undefined, path: string) => void;
  onOpenInTab?: (handoff: SearchHandoffState, targetGroupId?: string) => void;
  onStateChange?: (handoff: SearchHandoffState) => void;
  onCompositionChange?: (composing: boolean) => void;
  keysActive?: () => boolean;
  onClose?: () => void;
}

export function SearchWorkspace(props: SearchWorkspaceProps) {
  const initial = props.initialState;
  const activeHostId = signal(initial?.hostId || props.initialHostId || "local");
  const selectedScopeByHost = signal<Record<string, string>>(
    initial?.scopeId ? { [initial.hostId]: initial.scopeId } : {},
  );
  const query = signal(initial?.query ?? "");
  const scope = signal<SearchScopeTab>(initial?.tab ?? "all");
  const options = signal<SearchOptions>(initial?.options ?? {
    regex: false,
    caseSensitive: false,
    wholeWord: false,
    includeHidden: false,
    includeIgnored: false,
  });
  const includeGlobsText = signal(initial?.includeGlobsText ?? "");
  const excludeGlobsText = signal(initial?.excludeGlobsText ?? "");
  const selected = signal("");
  const userNavigated = signal(false);
  const opening = signal(false);
  const composing = signal(false);
  const openError = signal("");
  const measuredWidth = signal(props.containerWidth ?? DEFAULT_PANEL_WIDTH);

  let disposed = false;
  let list: ListRef | null = null;
  let input: InputRef | null = null;
  cleanup(() => { disposed = true; });

  const effectiveWidth = () => props.containerWidth ?? measuredWidth();
  const showPreview = () => effectiveWidth() > PREVIEW_WIDTH_THRESHOLD;

  const activeHost = computed(
    () => props.hosts.find((host) => host.id === activeHostId()) ?? props.hosts[0],
    { equals: sameSearchHost },
  );
  const isRemoteHost = computed(() => !(activeHost()?.isLocal ?? true));
  const hostDisconnected = computed(() => {
    const st = activeHost()?.state;
    return !activeHost()?.isLocal && (st === "disconnected" || st === "error");
  });

  const dirScopes = computed(() => props.dirScopesForHost(activeHostId()));
  const activeDirScope = computed(() => {
    const listScopes = dirScopes();
    const chosenId = selectedScopeByHost()[activeHostId()];
    return listScopes.find((item) => item.id === chosenId) ?? listScopes[0];
  }, { equals: sameDirScope });
  const activeDirRoot = computed(() => activeDirScope()?.root ?? "");
  const activeTransport = computed(() => hostDisconnected() ? undefined : props.transportForHost(activeHostId()));
  const activeOutput = computed(() => hostDisconnected() ? undefined : props.outputForHost?.(activeHostId()));
  const activePreview = computed(() => hostDisconnected() ? undefined : props.previewForHost?.(activeHostId()));

  const scopeLabel = () => {
    const dir = activeDirScope()?.label ?? "";
    const host = activeHost();
    if (!dir) return host && !host.isLocal ? host.label : "";
    return host && !host.isLocal ? `${dir} · ${host.label}` : dir;
  };

  const hasFileSearch = computed(() => !hostDisconnected() && !!activeDirRoot() && !!activeTransport());
  const hasPathSearch = computed(() => hasFileSearch()
    && (!!activeTransport()?.queryPathsStream || !!activeTransport()?.queryPathsCancelable || !!activeTransport()?.queryPaths));
  const hasSymbolSearch = computed(() => hasFileSearch() && !!activeTransport()?.querySymbolsStream);
  const allActions = computed(() => props.actions ? props.actions() : []);
  const hasActions = computed(() => allActions().length > 0);
  const actionPrefix = computed(() =>
    scope() === "all" && hasActions() ? parseActionPrefix(query()) : { active: false, term: query().trim() },
  );
  const actionsModeActive = computed(() => scope() === "actions" || actionPrefix().active);
  const actionHits = computed(() => {
    if (!hasActions()) return [];
    const prefix = actionPrefix();
    if (scope() === "actions") return matchSearchActions(allActions(), parseActionPrefix(query()).term);
    if (prefix.active) return matchSearchActions(allActions(), prefix.term);
    return scope() === "all" && query().trim().length >= 2 ? matchSearchActions(allActions(), query()) : [];
  });
  const historyEntries = computed(() => props.history?.entries() ?? []);
  const historyCursor = createHistoryCursor(historyEntries, query, (next) => { query.set(next); resetSelection(); });

  const textSkippedShort = computed(() => {
    const trimmed = query().trim();
    return scope() === "all" && !actionPrefix().active && !options().regex && trimmed.length > 0 && trimmed.length < 2;
  });

  // Persist live state into parent Search Tab when mounted as a tab.
  effect(() => {
    if (!props.onStateChange) return;
    props.onStateChange({
      hostId: activeHostId(),
      scopeId: activeDirScope()?.id,
      tab: scope(),
      query: query(),
      options: options(),
      includeGlobsText: includeGlobsText(),
      excludeGlobsText: excludeGlobsText(),
    });
  });

  const preferPrefixes = computed(
    () => preferPrefixesForScope(activeDirScope(), dirScopes()),
    { equals: sameStringList },
  );

  const {
    filesTabActive, symbolsTabActive, textTabActive,
    terminals, pathLane, symbolLane, textLane, outputLane, outputHits,
  } = createSearchLanes({
    mode: props.mode,
    activeHostId,
    isRemoteHost,
    activeDirRoot,
    activeTransport,
    activeOutput,
    scope,
    query,
    options,
    includeGlobsText,
    excludeGlobsText,
    preferPrefixes,
    hasFileSearch,
    hasPathSearch,
    hasSymbolSearch,
    textSkippedShort,
    pauseFileAndOutputLanes: actionsModeActive,
    searchTerminals: props.searchTerminals,
    describeTerminal: props.describeTerminal,
  });

  const recentFiles = computed(() =>
    props.recentFilesForScope(activeHostId(), activeDirScope()),
  );
  const mergedPathHits = computed(() =>
    mergeOpenFilePathHits(query(), recentFiles(), pathLane.result()?.matches ?? []),
  );

  const aggregated = computed(() => buildSearchRows({
    scope: scope(),
    query: query(),
    scopeLabel: scopeLabel(),
    hasFileSearch: hasFileSearch(),
    hasPathSearch: hasPathSearch(),
    hasSymbolSearch: hasSymbolSearch(),
    hasOutput: !!activeOutput(),
    hasActions: hasActions(),
    actionPrefixActive: actionPrefix().active,
    textSkippedShort: textSkippedShort(),
    terminals: terminals(),
    recentFiles: recentFiles(),
    history: historyEntries(),
    actionHits: actionHits(),
    pathHits: mergedPathHits(),
    pathPending: pathLane.pending(),
    pathError: pathLane.error(),
    pathTruncated: !!pathLane.result()?.truncated,
    pathTimedOut: !!pathLane.result()?.timedOut,
    pathScanned: pathLane.result()?.scanned ?? 0,
    symbolHits: symbolLane.result()?.matches ?? [],
    symbolPending: symbolLane.pending(),
    symbolError: symbolLane.error(),
    symbolTruncated: !!symbolLane.result()?.truncated,
    symbolTimedOut: !!symbolLane.result()?.timedOut,
    symbolScanned: symbolLane.result()?.scanned ?? 0,
    hasNarrowerScope: preferPrefixes().length > 0,
    textHits: textLane.result()?.matches ?? [],
    textPending: textLane.pending(),
    textError: textLane.error(),
    outputHits: outputHits(),
    outputPending: outputLane.pending(),
    outputError: outputLane.error(),
    outputPartial: !!outputLane.result()?.partial,
  }));

  const rows = () => aggregated().rows;
  const selectedRow = computed(() => rows().find((row) => row.id === selected()));

  // Preserve selection as parallel lanes stream in; snap once to Best Match if user hasn't navigated.
  effect(() => {
    const all = rows();
    const best = aggregated().bestMatchId;
    const id = selected();
    if (!userNavigated() && best && all.some((row) => row.id === best)) {
      if (id !== best) selected.set(best);
      return;
    }
    if (id && all.some((row) => row.kind !== "header" && row.kind !== "hint" && row.id === id)) return;
    selected.set(all.find((row) => row.kind !== "header" && row.kind !== "hint")?.id ?? "");
  });

  function resetSelection() {
    openError.set("");
    userNavigated.set(false);
    selected.set("");
    list?.scrollToOffset({ offset: 0, animated: false });
  }

  function chooseScope(next: SearchScopeTab) {
    if (scope() === next) return;
    scope.set(next);
    resetSelection();
    input?.focus();
  }

  function move(delta: number) {
    const all = rows();
    const selectable = all.flatMap((row, index) => (row.kind === "header" || row.kind === "hint") ? [] : [index]);
    if (!selectable.length) return;
    const current = selectable.findIndex((index) => all[index].id === selected());
    const next = Math.max(0, Math.min(selectable.length - 1, Math.max(0, current) + delta));
    const index = selectable[next];
    userNavigated.set(true);
    selected.set(all[index].id);
    list?.scrollToIndex({ index, viewPosition: 0.5 });
  }

  function recordSearchQuery() {
    const prefix = actionPrefix();
    props.history?.record({
      query: prefix.active ? prefix.term : query(),
      scope: prefix.active ? "actions" : scope(),
      options: options(),
    });
  }

  function applyHistoryEntry(entry: SearchHistoryEntry) {
    historyCursor.reset();
    const targetScope = resolveHistoryScope(entry.scope, {
      output: !!activeOutput(),
      symbols: hasSymbolSearch(),
      actions: hasActions(),
    });
    scope.set(targetScope);
    if (targetScope === "text") {
      options.update((prev) => ({
        ...prev,
        caseSensitive: !!entry.caseSensitive,
        regex: !!entry.regex,
        wholeWord: !!entry.wholeWord,
      }));
    }
    query.set(entry.query);
    resetSelection();
    input?.focus();
  }

  function activateRow(id = selected()) {
    const row = rows().find((item) => item.id === id);
    if (!row || row.kind === "header" || row.kind === "hint" || opening()) {
      if (query().trim()) recordSearchQuery();
      return;
    }
    openError.set("");
    if (row.kind === "history") {
      applyHistoryEntry(row.entry);
      return;
    }
    if (row.kind === "more") {
      chooseScope(row.scope);
      return;
    }
    if (query().trim()) recordSearchQuery();
    const hid = activeHostId();
    const dir = activeDirScope();
    if (row.kind === "action") {
      if (props.mode === "floating") props.onClose?.();
      row.match.action.run();
    } else if (row.kind === "terminal") props.onOpenTerminal(row.hit.id);
    else if (row.kind === "recent-file") props.onOpenFile(hid, dir, row.file.path, 1, 1);
    else if (row.kind === "path") {
      if (row.match.isDir && props.onOpenDir) props.onOpenDir(hid, dir, row.match.path);
      else props.onOpenFile(hid, dir, row.match.path, 1, 1);
    } else if (row.kind === "symbol") props.onOpenFile(hid, dir, row.match.path, row.match.line, row.match.column);
    else if (row.kind === "file") props.onOpenFile(hid, dir, row.match.path, row.match.line, row.match.column);
    else if (row.kind === "output" && activeOutput()) {
      opening.set(true);
      void activeOutput()!.open(row.hit).then(() => {
        if (!disposed) props.onOpenTerminal(row.hit.sessionId);
      }).catch((failure: unknown) => {
        if (!disposed) openError.set(errorMessage(failure));
      }).finally(() => { if (!disposed) opening.set(false); });
    }
  }

  function triggerOpenInTab() {
    if (!props.onOpenInTab) return;
    if (query().trim()) recordSearchQuery();
    props.onOpenInTab({
      hostId: activeHostId(),
      scopeId: activeDirScope()?.id,
      tab: scope(),
      query: query(),
      options: options(),
      includeGlobsText: includeGlobsText(),
      excludeGlobsText: excludeGlobsText(),
    }, activeDirScope()?.groupId);
  }

  const canHandleKeys = () => !composing() && (props.keysActive ? props.keysActive() : true);
  const unbind = [
    keymap.bind("up", () => { if (canHandleKeys()) move(-1); }, { when: "always" }),
    keymap.bind("down", () => { if (canHandleKeys()) move(1); }, { when: "always" }),
    keymap.bind("alt+up", () => { if (canHandleKeys()) historyCursor.step(-1); }, { when: "always" }),
    keymap.bind("alt+down", () => { if (canHandleKeys()) historyCursor.step(1); }, { when: "always" }),
    keymap.bind("pageup", () => { if (canHandleKeys()) move(-10); }, { when: "always" }),
    keymap.bind("pagedown", () => { if (canHandleKeys()) move(10); }, { when: "always" }),
    ...(props.mode === "floating" && props.onOpenInTab
      ? [keymap.bind("mod+enter", () => { if (canHandleKeys()) triggerOpenInTab(); }, { when: "always" })]
      : []),
  ];
  cleanup(() => unbind.forEach((remove) => remove()));

  const groupSuffix = () => hasFileSearch() && (filesTabActive() || symbolsTabActive() || textTabActive()) && scopeLabel()
    ? ` · ${scopeLabel()}` : "";
  const status = computed(() => formatSearchStatus({
    openError: openError(),
    hostDisconnected: hostDisconnected(),
    daemonStale: !!activeHost()?.daemonStale,
    hostIsLocal: (activeHost()?.id ?? "local") === "local",
    hostLabel: activeHost()?.label ?? "Remote host",
    scope: scope(),
    query: query(),
    hasOutput: !!activeOutput(),
    hasFileSearch: hasFileSearch(),
    hasSymbolSearch: hasSymbolSearch(),
    hasActions: hasActions(),
    actionPrefixActive: actionPrefix().active,
    groupSuffix: groupSuffix(),
    terminalCount: terminals().length,
    actionCount: actionHits().length,
    pathResults: pathLane.result() ? { ...pathLane.result()!, matches: mergedPathHits() } : (mergedPathHits().length ? { matches: mergedPathHits(), scanned: 0, truncated: false, timedOut: false } : null),
    pathPending: pathLane.pending(),
    pathError: pathLane.error(),
    symbolResults: symbolLane.result(),
    symbolPending: symbolLane.pending(),
    symbolError: symbolLane.error(),
    textResults: textLane.result(),
    textPending: textLane.pending(),
    textError: textLane.error(),
    outputCount: outputHits().length,
    outputPending: outputLane.pending(),
    outputError: outputLane.error(),
    outputPartial: !!outputLane.result()?.partial,
  }));

  const renderRow = (item: () => Row) => <SearchRowView
    mode={props.mode}
    item={item}
    selectedId={selected}
    query={query}
    indicator={props.indicator}
    terminalStatus={props.terminalStatus}
    onActivate={(id) => { selected.set(id); activateRow(id); }}
    onChooseScope={chooseScope}
    onClearHistory={props.history ? () => props.history?.clear() : undefined}
    onRemoveHistory={props.history ? (entry) => props.history?.remove(entry.query, entry.scope) : undefined} />;

  const rowHeight = token("height-search-row");
  const sectionHeight = token("height-control");
  const contentHeight = () => rows().reduce(
    (sum, row) => sum + (row.kind === "header" || row.kind === "more" || row.kind === "hint" ? sectionHeight : rowHeight), 0,
  ) + 12;
  const floatingListHeight = () => Math.min(props.maxListHeight ?? props.listHeightCap ?? token("height-search-results-max"), Math.max(rowHeight, contentHeight()));

  return <View class="min-h-0 min-w-0 flex-1 flex-col"
    onLayout={({ bounds }) => { if (measuredWidth() !== bounds.size.width) measuredWidth.set(bounds.size.width); }}>
    <SearchHeader mode={props.mode} width={effectiveWidth()} hosts={props.hosts} activeHostId={activeHostId()}
      onSelectHost={(hid) => { activeHostId.set(hid); resetSelection(); input?.focus(); }}
      query={query()} onQueryChange={(value) => { historyCursor.reset(); query.set(value); resetSelection(); }}
      onCompositionChange={(active) => { composing.set(active); props.onCompositionChange?.(active); }}
      onSubmit={() => { if (!composing()) activateRow(); }} inputRef={(node) => { input = node; }}
      scope={scope()} onSelectScope={chooseScope}
      hasOutput={!!activeOutput()} hasFileSearch={hasFileSearch()} hasSymbolSearch={hasSymbolSearch()}
      hasActions={hasActions()}
      historyEntries={historyEntries()}
      onSelectHistory={props.history ? applyHistoryEntry : undefined}
      onClearHistory={props.history ? () => props.history?.clear() : undefined}
      dirScopes={dirScopes()} activeDirScope={activeDirScope()}
      onSelectDirScope={(scopeId) => {
        selectedScopeByHost.update((prev) => ({ ...prev, [activeHostId()]: scopeId }));
        resetSelection();
      }}
      options={options()}
      onToggleOption={(key) => options.update((prev) => ({ ...prev, [key]: !prev[key] }))}
      includeGlobsText={includeGlobsText()} excludeGlobsText={excludeGlobsText()}
      onIncludeGlobsChange={(value) => includeGlobsText.set(value)}
      onExcludeGlobsChange={(value) => excludeGlobsText.set(value)}
      onOpenInTab={props.onOpenInTab ? triggerOpenInTab : undefined}
      onClose={props.onClose} />

    <If when={hostDisconnected() && !actionsModeActive()}>
      <View testID="search-host-disconnected" class="flex-1 items-center justify-center gap-3 px-6 py-8">
        <Icon name="plug" size={22} color={token("search-icon")} />
        <Type role="body" class="font-semibold">{`${activeHost()?.label ?? "Remote host"} is disconnected`}</Type>
        <Type role="caption" tone="muted-foreground">Connect to search terminals, files and output on this host.</Type>
        <If when={!!props.onConnectHost}>
          <Action primary testID="search-connect-host" onPress={() => props.onConnectHost?.(activeHostId())}>Connect</Action>
        </If>
      </View>
    </If>

    <If when={!hostDisconnected() || actionsModeActive()}>
      <View class="min-h-0 flex-1 flex-row"
        style={props.mode === "floating" && props.maxListHeight != null ? { height: props.maxListHeight } : undefined}>
        <View class="min-h-0 min-w-0 flex-1 flex-col">
          <If when={rows().length > 0}>
            <View class="min-h-0 flex-1"
              style={props.mode === "floating" && props.maxListHeight == null ? { height: floatingListHeight() } : undefined}>
              <List testID="search-results" each={rows()}
                class="min-h-0 flex-1"
                style={props.mode === "floating" && props.maxListHeight == null ? { height: floatingListHeight() } : undefined}
                keyExtractor={(item) => item.id}
                ref={(ref) => { list = ref; }}
                onWheel={dismissTooltipsOnScroll}
                onScroll={createScrollTooltipHandler()}
                contentClass="px-2 py-1.5">
                {renderRow}
              </List>
            </View>
          </If>
          <If when={rows().length === 0}>
            <View class="min-h-(--height-search-empty) flex-1 items-center justify-center gap-2 px-6">
              <Icon name="search" size={20} color={token("search-icon")} />
              <Text testID="search-empty" class="text-center text-(length:--text-caption)"
                style={{ color: token(openError() ? "destructive" : "muted-foreground") }}>{status()}</Text>
            </View>
          </If>
        </View>

        <If when={showPreview()}>
          <View class="min-h-0 shrink-0" style={{ width: "44%", minWidth: 320 }}>
            <SearchPreviewPane mode={props.mode} row={selectedRow()} hostId={activeHostId()} isRemote={isRemoteHost()}
              root={activeDirRoot()} preview={activePreview()} terminalStatus={props.terminalStatus}
              onActivate={() => activateRow()} />
          </View>
        </If>
      </View>
    </If>

    <SearchFooter mode={props.mode} status={status()} showStatus={rows().length > 0 || (hostDisconnected() && !actionsModeActive())}
      isError={!!openError()} streaming={pathLane.pending() || symbolLane.pending() || textLane.pending()}
      onStop={() => { pathLane.stop(); symbolLane.stop(); textLane.stop(); }}
      width={effectiveWidth()} canOpenInTab={!!props.onOpenInTab} hasHistory={historyEntries().length > 0} />
  </View>;
}
