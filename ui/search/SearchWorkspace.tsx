import { cleanup, computed, effect, keymap, List, signal, Text, token, View, type InputRef, type ListRef } from "nsh";
import { Action, createScrollTooltipHandler, dismissTooltipsOnScroll } from "../shared/controls";
import { errorMessage } from "../shared/format";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import type { WorkingIndicatorKind } from "../shared/WorkingIndicator";
import { buildSearchRows } from "./aggregator";
import { mergeOpenFilePathHits, parseGlobs, preferPrefixesForScope } from "./open-files";
import { PREVIEW_WIDTH_THRESHOLD } from "./panel-size";
import { createPathStreamLane, createQueryLane, createStreamLane } from "./query-lane";
import { SearchRowView } from "./result-rows";
import { sameDirScope, sameSearchHost, sameStringList, sameTerminalHits, type Row } from "./rows";
import { SearchFooter, formatSearchStatus } from "./SearchFooter";
import { SearchHeader } from "./SearchHeader";
import { SearchPreviewPane } from "./SearchPreviewPane";
import type {
  OutputTransport, RecentFileHit, SearchDirectoryScope, SearchHandoffState,
  SearchHostOption, SearchOptions, SearchPreviewTransport, SearchScopeTab,
  SearchTransport, TerminalHit, TerminalStatusInfo,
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
  const measuredWidth = signal(props.containerWidth ?? 620);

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
  const filesTabActive = computed(() => scope() === "all" || scope() === "files");
  const textTabActive = computed(() => scope() === "all" || scope() === "text");
  const outputTabActive = computed(() => scope() === "all" || scope() === "output");

  const textSkippedShort = computed(() => {
    const trimmed = query().trim();
    return scope() === "all" && !options().regex && trimmed.length > 0 && trimmed.length < 2;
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

  // Lane 1: Terminals (0ms synchronous, scoped to active host).
  const terminals = computed(() =>
    scope() === "all" || scope() === "terminals"
      ? props.searchTerminals(activeHostId(), query())
      : [],
  { equals: sameTerminalHits });

  const preferPrefixes = computed(
    () => preferPrefixesForScope(activeDirScope(), dirScopes()),
    { equals: sameStringList },
  );

  // Lane 2: Files & Folders streaming path search (80ms local / 120ms remote, shared background scan + Stop).
  const pathLane = createPathStreamLane(() => {
    const text = query().trim();
    const transport = activeTransport();
    const root = activeDirRoot();
    const flags = options();
    const prefixes = preferPrefixes();
    if (!text || !filesTabActive() || !hasPathSearch() || !transport || !root) return;
    const reqOpts = {
      includeHidden: flags.includeHidden,
      includeIgnored: flags.includeIgnored,
      limit: props.mode === "tab" ? 150 : 50,
      includeDirs: true,
      ...(prefixes.length ? { preferPrefixes: prefixes } : {}),
    };
    if (transport.queryPathsStream) {
      return { start: (handlers) => transport.queryPathsStream!(root, text, reqOpts, handlers) };
    }
    return {
      start: (handlers) => {
        let cancelled = false;
        const started = transport.queryPathsCancelable
          ? transport.queryPathsCancelable(root, text, reqOpts)
          : { promise: transport.queryPaths!(root, text, reqOpts), cancel: () => {} };
        void started.promise.then((res) => {
          if (!cancelled) handlers.onChunk({ ...res, done: true });
        }).catch((failure: unknown) => {
          if (!cancelled) handlers.onError(errorMessage(failure));
        });
        return { cancel: () => { cancelled = true; started.cancel(); } };
      },
    };
  }, {
    debounceMs: () => isRemoteHost() ? 120 : 80,
  });

  // Lane 3: Text content search (150ms local / 250ms remote, throttled streaming + Stop).
  const textLane = createStreamLane(() => {
    const text = query();
    const transport = activeTransport();
    const root = activeDirRoot();
    const flags = options();
    const inc = parseGlobs(includeGlobsText());
    const exc = parseGlobs(excludeGlobsText());
    if (!text.trim() || !textTabActive() || !hasFileSearch() || !transport || !root || textSkippedShort()) return;
    const reqOpts: SearchOptions = {
      ...flags,
      includeGlobs: inc.length ? inc : undefined,
      excludeGlobs: exc.length ? exc : undefined,
      maxMatches: props.mode === "tab" ? 2000 : 500,
      maxFiles: props.mode === "tab" ? 500 : 200,
      timeoutMs: props.mode === "tab" ? 60_000 : 15_000,
    };
    if (transport.queryStream) {
      return {
        start: (handlers) => transport.queryStream!(root, text, reqOpts, handlers),
      };
    }
    return {
      start: (handlers) => {
        let cancelled = false;
        void transport.query(root, text, reqOpts).then((res) => {
          if (cancelled) return;
          handlers.onChunk({
            matches: res.matches,
            done: true,
            files: res.files,
            truncated: res.truncated,
            timedOut: res.timedOut,
          });
        }).catch((failure: unknown) => {
          if (!cancelled) handlers.onError(errorMessage(failure));
        });
        return { cancel: () => { cancelled = true; } };
      },
    };
  }, {
    debounceMs: () => isRemoteHost() ? 250 : 150,
  });

  // Lane 4: Terminal Output search (120ms local / 180ms remote, active host only).
  const outputLane = createQueryLane(() => {
    const text = query().trim();
    const transport = activeOutput();
    const hid = activeHostId();
    if (!text || !outputTabActive() || !transport) return;
    return () => transport.query(text, hid);
  }, {
    debounceMs: () => isRemoteHost() ? 180 : 120,
    cancel: () => activeOutput()?.cancel(activeHostId()),
  });

  const outputHits = computed(() =>
    outputLane.result()?.matches.flatMap((hit) => {
      const terminal = props.describeTerminal(hit.sessionId);
      return terminal ? [{ hit, terminal }] : [];
    }) ?? [],
  );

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
    hasOutput: !!activeOutput(),
    textSkippedShort: textSkippedShort(),
    terminals: terminals(),
    recentFiles: recentFiles(),
    pathHits: mergedPathHits(),
    pathPending: pathLane.pending(),
    pathError: pathLane.error(),
    pathTruncated: !!pathLane.result()?.truncated,
    pathTimedOut: !!pathLane.result()?.timedOut,
    pathScanned: pathLane.result()?.scanned ?? 0,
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

  function activateRow(id = selected()) {
    const row = rows().find((item) => item.id === id);
    if (!row || row.kind === "header" || row.kind === "hint" || opening()) return;
    openError.set("");
    const hid = activeHostId();
    const dir = activeDirScope();
    if (row.kind === "terminal") props.onOpenTerminal(row.hit.id);
    else if (row.kind === "recent-file") props.onOpenFile(hid, dir, row.file.path, 1, 1);
    else if (row.kind === "path") {
      if (row.match.isDir && props.onOpenDir) props.onOpenDir(hid, dir, row.match.path);
      else props.onOpenFile(hid, dir, row.match.path, 1, 1);
    } else if (row.kind === "file") props.onOpenFile(hid, dir, row.match.path, row.match.line, row.match.column);
    else if (row.kind === "more") chooseScope(row.scope);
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

  const unbind = [
    keymap.bind("up", () => { if (!composing()) move(-1); }, { when: "always" }),
    keymap.bind("down", () => { if (!composing()) move(1); }, { when: "always" }),
    keymap.bind("pageup", () => { if (!composing()) move(-10); }, { when: "always" }),
    keymap.bind("pagedown", () => { if (!composing()) move(10); }, { when: "always" }),
    ...(props.mode === "floating" && props.onOpenInTab
      ? [keymap.bind("mod+enter", () => { if (!composing()) triggerOpenInTab(); }, { when: "always" })]
      : []),
  ];
  cleanup(() => unbind.forEach((remove) => remove()));

  const groupSuffix = () => hasFileSearch() && (filesTabActive() || textTabActive()) && scopeLabel()
    ? ` · ${scopeLabel()}` : "";
  const status = computed(() => formatSearchStatus({
    openError: openError(),
    hostDisconnected: hostDisconnected(),
    daemonStale: !!activeHost()?.daemonStale,
    hostLabel: activeHost()?.label ?? "Remote host",
    scope: scope(),
    query: query(),
    hasOutput: !!activeOutput(),
    hasFileSearch: hasFileSearch(),
    groupSuffix: groupSuffix(),
    terminalCount: terminals().length,
    pathResults: pathLane.result() ? { ...pathLane.result()!, matches: mergedPathHits() } : (mergedPathHits().length ? { matches: mergedPathHits(), scanned: 0, truncated: false, timedOut: false } : null),
    pathPending: pathLane.pending(),
    pathError: pathLane.error(),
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
    onChooseScope={chooseScope} />;

  const rowHeight = token("height-search-row");
  const sectionHeight = token("height-control");
  const contentHeight = () => rows().reduce(
    (sum, row) => sum + (row.kind === "header" || row.kind === "more" || row.kind === "hint" ? sectionHeight : rowHeight), 0,
  ) + 12;
  const floatingListHeight = () => {
    const cap = props.maxListHeight ?? props.listHeightCap ?? token("height-search-results-max");
    return Math.min(cap, Math.max(rowHeight, contentHeight()));
  };

  return <View class="min-h-0 min-w-0 flex-1 flex-col"
    onLayout={({ bounds }) => { if (measuredWidth() !== bounds.size.width) measuredWidth.set(bounds.size.width); }}>
    <SearchHeader mode={props.mode} hosts={props.hosts} activeHostId={activeHostId()}
      onSelectHost={(hid) => { activeHostId.set(hid); resetSelection(); input?.focus(); }}
      query={query()} onQueryChange={(value) => { query.set(value); resetSelection(); }}
      onCompositionChange={(active) => { composing.set(active); props.onCompositionChange?.(active); }}
      onSubmit={() => { if (!composing()) activateRow(); }} inputRef={(node) => { input = node; }}
      scope={scope()} onSelectScope={chooseScope}
      hasOutput={!!activeOutput()} hasFileSearch={hasFileSearch()}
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

    <If when={hostDisconnected()}>
      <View testID="search-host-disconnected" class="flex-1 items-center justify-center gap-3 px-6 py-8">
        <Icon name="plug" size={22} color={token("search-icon")} />
        <Type role="body" class="font-semibold">{`${activeHost()?.label ?? "Remote host"} is disconnected`}</Type>
        <Type role="caption" tone="muted-foreground">Connect to search terminals, files and output on this host.</Type>
        <If when={!!props.onConnectHost}>
          <Action primary testID="search-connect-host" onPress={() => props.onConnectHost?.(activeHostId())}>Connect</Action>
        </If>
      </View>
    </If>

    <If when={!hostDisconnected()}>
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

    <SearchFooter mode={props.mode} status={status()} showStatus={rows().length > 0 || hostDisconnected()}
      isError={!!openError()} streaming={pathLane.pending() || textLane.pending()}
      onStop={() => { pathLane.stop(); textLane.stop(); }}
      width={effectiveWidth()} canOpenInTab={!!props.onOpenInTab} />
  </View>;
}
