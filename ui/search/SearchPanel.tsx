import { cleanup, computed, effect, keymap, List, Overlay, signal, Text, token, View, type InputRef, type ListRef } from "nsh";
import { Button, Input } from "nsh/base";
import { createScrollTooltipHandler, DialogKeys, dismissTooltipsOnScroll, IconButton, overlaySurfaceClass } from "../shared/controls";
import { errorMessage } from "../shared/format";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import type { OutputTransport, SearchOptions, SearchTransport, TerminalHit } from "./types";
import { createQueryLane } from "./query-lane";
import { groupBy, previewRows, type Row, type Scope } from "./rows";
import type { WorkingIndicatorKind } from "../shared/WorkingIndicator";
import { FileResultRow, OutputResultRow, PathResultRow, ResultSection, TerminalResultRow } from "./result-rows";

const ALL_LIMIT = 4;

export function SearchPanel(props: {
  groupId: string;
  root: string;
  groupTitle: string;
  hostLabel?: string;
  transport?: SearchTransport;
  output?: OutputTransport;
  describeTerminal: (id: string) => TerminalHit | undefined;
  windowHeight: number;
  windowWidth: number;
  close: () => void;
  searchTerminals: (query: string) => TerminalHit[];
  openTerminal: (id: string) => void;
  indicator: WorkingIndicatorKind;
  openResult: (path: string, line: number, column: number) => void;
}) {
  const query = signal("");
  const scope = signal<Scope>("all");
  const options = signal<SearchOptions>({
    regex: false,
    caseSensitive: false,
    wholeWord: false,
    includeHidden: false,
    includeIgnored: false,
  });
  const selected = signal("");
  const opening = signal(false);
  const openError = signal("");
  const panelHeight = signal(0);
  let disposed = false;
  let list: ListRef | null = null;
  let input: InputRef | null = null;
  cleanup(() => { disposed = true; });

  const groupLabel = () => props.hostLabel ? `${props.groupTitle} · ${props.hostLabel}` : props.groupTitle;
  const fileSearch = () => !!props.groupId && !!props.transport && !!props.root;
  const pathSearch = () => fileSearch() && !!props.transport?.queryPaths;
  const fileScope = computed(() => scope() === "all" || scope() === "files");
  const outputScope = computed(() => scope() === "all" || scope() === "output");
  const fileNote = () => props.groupId ? "File contents are unavailable in preview." : "Select a group to search file contents.";
  const file = createQueryLane(() => {
    const text = query();
    const transport = props.transport;
    const root = props.root;
    const flags = options();
    if (!text.trim() || !fileScope() || !fileSearch() || !transport) return;
    return () => transport.query(root, text, flags);
  });
  const pathHits = createQueryLane(() => {
    const text = query();
    const queryPaths = props.transport?.queryPaths;
    const root = props.root;
    const flags = options();
    if (!text.trim() || !fileScope() || !pathSearch() || !queryPaths) return;
    return () => queryPaths(root, text, {
      includeHidden: flags.includeHidden,
      includeIgnored: flags.includeIgnored,
      limit: 50,
    });
  });
  const output = createQueryLane(() => {
    const text = query().trim();
    const transport = props.output;
    if (!text || !outputScope() || !transport) return;
    return () => transport.query(text);
  }, { cancel: () => props.output?.cancel() });

  const terminals = computed(() => scope() === "all" || scope() === "terminals" ? props.searchTerminals(query()) : []);
  const outputHits = computed(() => output.result()?.matches.flatMap(hit => {
    const terminal = props.describeTerminal(hit.sessionId);
    return terminal ? [{ hit, terminal }] : [];
  }) ?? []);

  const rows = computed((): Row[] => {
    const all: Row[] = [];
    const mixed = scope() === "all";
    const tabHits = terminals();
    const typed = !!query().trim();
    const header = (id: string, label: string, note: string) => all.push({ kind: "header", id, label, note });
    const more = (nextScope: Exclude<Scope, "all">, label: string) => all.push({ kind: "more", id: `more:${nextScope}`, scope: nextScope, label });
    if (tabHits.length) {
      const shown = mixed && typed ? tabHits.slice(0, ALL_LIMIT) : tabHits;
      header("terminals", typed ? "Terminals" : "Recent terminals", String(shown.length));
      for (const hit of shown) all.push({ kind: "terminal", id: `terminal:${hit.id}`, hit });
      if (shown.length < tabHits.length) more("terminals", "Show more terminals");
    }

    if (typed && outputScope() && props.output) {
      const hits = outputHits();
      const shown = mixed ? previewRows(groupBy(hits, ({ hit }) => hit.sessionId), ALL_LIMIT) : hits;
      if (shown.length || output.pending() || output.error() || output.result()?.partial) {
        const note = output.error() || (output.pending() ? "Searching…" : output.result()?.partial ? `${shown.length} shown · limited scan` : String(shown.length));
        header("output", "Output · Open terminals", note);
      }
      for (const { hit, terminal } of shown) all.push({ kind: "output", id: `output:${hit.id}`, hit, terminal });
      if (shown.length < hits.length) more("output", "Show more output matches");
    }

    if (typed && fileScope() && pathSearch()) {
      const hits = pathHits.result()?.matches ?? [];
      const shown = mixed ? hits.slice(0, ALL_LIMIT) : hits;
      if (shown.length || pathHits.error()) {
        const note = pathHits.error() || String(shown.length);
        header("paths", `File names · ${groupLabel()}`, note);
      }
      for (let index = 0; index < shown.length; index++) {
        const match = shown[index];
        all.push({ kind: "path", id: `pathhit:${match.path}`, match, index });
      }
      if (shown.length < hits.length) more("files", "Show more file names");
    }

    if (typed && fileScope() && fileSearch()) {
      const hits = file.result()?.matches.map((match, index) => ({ match, index })) ?? [];
      const groups = groupBy(hits, ({ match }) => match.path);
      const shown = mixed ? previewRows(groups, ALL_LIMIT) : [...groups.values()].flat();
      if (shown.length || file.pending() || file.error()) {
        const note = file.error() || (file.pending() ? "Searching…" : String(shown.length));
        header("files", `Files · ${groupLabel()}`, note);
      }
      let previousPath: string | undefined;
      for (const { match, index } of shown) {
        const grouped = !mixed && (groups.get(match.path)?.length ?? 0) > 1;
        if (grouped && match.path !== previousPath) header(`path:${match.path}`, match.path, "");
        all.push({ kind: "file", id: `file:${match.path}:${match.line}:${match.column}`, match, index, grouped });
        previousPath = match.path;
      }
      if (shown.length < hits.length) more("files", "Show more file matches");
    }
    return all;
  });

  // A late result from another source can insert rows ahead of the selection.
  effect(() => {
    const all = rows();
    const id = selected();
    if (id && all.some(row => row.kind !== "header" && row.id === id)) return;
    selected.set(all.find(row => row.kind !== "header")?.id ?? "");
  });

  function move(delta: number) {
    const all = rows();
    const selectable = all.flatMap((row, index) => row.kind === "header" ? [] : [index]);
    if (!selectable.length) return;
    const current = selectable.findIndex(index => all[index].id === selected());
    const next = Math.max(0, Math.min(selectable.length - 1, Math.max(0, current) + delta));
    const index = selectable[next];
    selected.set(all[index].id);
    list?.scrollToIndex({ index, viewPosition: 0.5 });
  }

  function open(id = selected()) {
    const row = rows().find(row => row.id === id);
    if (!row || row.kind === "header" || opening()) return;
    openError.set("");
    if (row.kind === "terminal") props.openTerminal(row.hit.id);
    else if (row.kind === "path") props.openResult(row.match.path, 1, 1);
    else if (row.kind === "file") props.openResult(row.match.path, row.match.line, row.match.column);
    else if (row.kind === "more") chooseScope(row.scope);
    else if (row.kind === "output" && props.output) {
      opening.set(true);
      void props.output.open(row.hit).then(() => {
        if (!disposed) props.openTerminal(row.hit.sessionId);
      }).catch((failure: unknown) => {
        if (!disposed) openError.set(errorMessage(failure));
      }).finally(() => { if (!disposed) opening.set(false); });
    }
  }

  function resetSelection() {
    openError.set("");
    selected.set("");
    list?.scrollToOffset({ offset: 0, animated: false });
  }
  function chooseScope(next: Scope) {
    if (scope() === next) return;
    scope.set(next);
    resetSelection();
    input?.focus();
  }

  const unbind = [
    keymap.bind("up", () => move(-1), { when: "always" }),
    keymap.bind("down", () => move(1), { when: "always" }),
    keymap.bind("pageup", () => move(-10), { when: "always" }),
    keymap.bind("pagedown", () => move(10), { when: "always" }),
  ];
  cleanup(() => unbind.forEach((remove) => remove()));

  const groupSuffix = () => fileSearch() && fileScope() ? ` · ${groupLabel()}` : "";
  const status = computed(() => {
    if (openError()) return openError();
    if (scope() === "output" && !props.output) return "Terminal output is unavailable in preview.";
    if (!query().trim()) {
      if (scope() === "output") return "Search the buffer of every open terminal.";
      if (scope() === "terminals") return "Search terminals.";
      if (scope() === "files") return fileSearch() ? `Search file contents in this group.${groupSuffix()}` : fileNote();
      const sources = props.output ? "terminals, output and file contents" : "terminals and file contents";
      return fileSearch() ? `Search ${sources}.${groupSuffix()}` : `Search terminals${props.output ? " and output" : ""}. ${fileNote()}`;
    }
    const fileResults = file.result();
    const pathResults = pathHits.result();
    const outputResults = output.result();
    const tabs = terminals().length;
    const pathCount = pathResults?.matches.length ?? 0;
    const files = fileResults?.matches.length ?? 0;
    const hits = outputHits().length;
    const parts: string[] = [];
    if (tabs) parts.push(`${tabs} ${tabs === 1 ? "terminal" : "terminals"}`);
    if (pathCount) parts.push(`${pathCount} ${pathCount === 1 ? "file name" : "file names"}`);
    if (files && fileResults) parts.push(`${files} ${files === 1 ? "match" : "matches"} in ${fileResults.files} ${fileResults.files === 1 ? "file" : "files"}`);
    if (hits) parts.push(`${hits} output ${hits === 1 ? "match" : "matches"}`);
    if (fileResults?.timedOut) parts.push("File scan stopped after 3 s");
    else if (fileResults?.truncated) parts.push("File results limited");
    if (outputResults?.partial) parts.push("Output scan limited");
    if (parts.length) return parts.join(" · ") + groupSuffix();
    if (file.pending() || pathHits.pending() || output.pending() || file.error() || pathHits.error() || output.error()) return "";
    if (scope() === "terminals") return "No terminals.";
    if (scope() === "output") return "No matches in terminal buffers.";
    if (scope() === "files" && !fileSearch()) return fileNote();
    return `No matches.${groupSuffix()}`;
  });

  const rowHeight = token("height-search-row");
  const sectionHeight = token("height-control");
  const maxListHeight = () => Math.max(rowHeight, Math.min(token("height-search-results-max"), props.windowHeight - token("height-titlebar") - 150));
  const contentHeight = () => rows().reduce((sum, row) => sum + (row.kind === "header" || row.kind === "more" ? sectionHeight : rowHeight), 0) + 12;
  const listHeight = () => Math.min(maxListHeight(), Math.max(rowHeight, contentHeight()));
  const width = () => Math.min(token("width-search-panel"), Math.max(0, props.windowWidth - 16));
  const estimatedHeight = () => (rows().length ? listHeight() : token("height-search-empty")) + 120;

  function ScopeTab(tabProps: { value: Scope; label: string }) {
    const active = () => scope() === tabProps.value;
    return <Button testID={`search-scope-${tabProps.value}`} selected={active()} onPress={() => chooseScope(tabProps.value)}
      class="h-(--height-control) items-center justify-center rounded-(--radius-control) px-2.5 hover:bg-control-hover"
      classList={{ "bg-search-scope-selected": active() }}>
      <Type role="label" tone={active() ? "foreground" : "muted-foreground"}>{tabProps.label}</Type>
    </Button>;
  }

  function OptionToggle(toggleProps: { active: () => boolean; label: string; testID: string; onPress: () => void; text: string }) {
    return <Button testID={toggleProps.testID} accessibilityLabel={toggleProps.label} selected={toggleProps.active()} onPress={toggleProps.onPress}
      class="h-(--height-control) w-(--height-control) items-center justify-center rounded-(--radius-control) hover:bg-control-hover"
      classList={{ "bg-control-selected": toggleProps.active() }}>
      <Type role="label" tone="foreground">{toggleProps.text}</Type>
    </Button>;
  }

  // List calls the renderer once per cell. Read its accessors in the row's bindings
  // so a mounted result updates when its terminal reports new metadata.
  const renderRow = (item: () => Row) => {
    const header = () => { const current = item(); return current.kind === "header" ? current : undefined; };
    const terminal = () => { const current = item(); return current.kind === "terminal" ? current : undefined; };
    const pathItem = () => { const current = item(); return current.kind === "path" ? current : undefined; };
    const fileItem = () => { const current = item(); return current.kind === "file" ? current : undefined; };
    const outputItem = () => { const current = item(); return current.kind === "output" ? current : undefined; };
    const more = () => { const current = item(); return current.kind === "more" ? current : undefined; };
    const active = () => selected() === item().id;
    const activate = () => open(item().id);
    return <>
      <If when={header()}>{(value) =>
        <ResultSection label={value().label} note={value().note}
          filePath={value().id.startsWith("path:") ? value().id.slice(5) : undefined} />
      }</If>
      <If when={terminal()}>{(value) =>
        <TerminalResultRow hit={value().hit} active={active()} query={query()}
          indicator={props.indicator} open={activate} />
      }</If>
      <If when={pathItem()}>{(value) =>
        <PathResultRow match={value().match} index={value().index} active={active()} open={activate} />
      }</If>
      <If when={fileItem()}>{(value) =>
        <FileResultRow match={value().match} index={value().index}
          active={active()} grouped={value().grouped} open={activate} />
      }</If>
      <If when={outputItem()}>{(value) =>
        <OutputResultRow hit={value().hit} terminal={value().terminal} active={active()} open={activate} />
      }</If>
      <If when={more()}>{(value) =>
        <Button selected={active()} onPress={activate} class="h-(--height-control) flex-row items-center px-3 rounded-(--radius-tab) hover:bg-control-hover"
          classList={{ "bg-control-selected": active() }}>
          <Type role="label">{value().label}</Type>
        </Button>
      }</If>
    </>;
  };

  return <Overlay testID="search-panel" role="dialog" accessibilityLabel="Search everywhere"
    onPressOutside={props.close} onCancel={props.close}
    onLayout={({ bounds }) => panelHeight.set(bounds.size.height)}
    class={overlaySurfaceClass}
    style={{
      width: width(), left: (props.windowWidth - width()) / 2,
      top: Math.max(8, (props.windowHeight - (panelHeight() || estimatedHeight())) / 2),
      boxShadow: [{ x: 0, y: 12, blur: 32, color: token("panel-shadow") }],
    }}>
    <DialogKeys dismiss={props.close} />
    <View class="gap-2 border-b border-border px-3 pb-2 pt-3">
      <View class="h-(--height-toolbar) flex-row items-center gap-2 rounded-(--radius-tab) border border-border bg-search-field pl-3 pr-1.5">
        <Icon name="search" size={token("icon-size")} color={token("search-icon")} />
        <Input ref={node => { input = node; }} testID="search-files-query" accessibilityLabel="Search terminals, files and output"
          value={query()} autoFocus placeholder="Search everywhere" submitBehavior="submit"
          onChange={({ value }) => { query.set(value); resetSelection(); }}
          onSubmit={() => open()}
          class="h-(--height-control) min-w-0 flex-1 bg-transparent px-1 text-(length:--text-title) text-foreground" />
        <IconButton icon="close" label="Close search" color={token("search-icon")} testID="search-close" onPress={props.close} />
      </View>
      <View class="flex-row items-center gap-1">
        <View class="flex-row gap-1">
          <ScopeTab value="all" label="All" />
          <ScopeTab value="terminals" label="Terminals" />
          <ScopeTab value="files" label="Files" />
          <If when={!!props.output}><ScopeTab value="output" label="Output" /></If>
        </View>
        <View class="flex-1" />
        <If when={fileScope() && fileSearch()}>
          <OptionToggle active={() => options().caseSensitive} label="Match case in files" testID="search-case"
            onPress={() => options.update((value) => ({ ...value, caseSensitive: !value.caseSensitive }))} text="Aa" />
          <OptionToggle active={() => options().regex} label="Use regular expression in files" testID="search-regex"
            onPress={() => options.update((value) => ({ ...value, regex: !value.regex }))} text=".*" />
        </If>
      </View>
    </View>
    <If when={rows().length > 0}>
      <View style={{ height: listHeight() }}>
        <List testID="search-results" each={rows()} style={{ height: listHeight() }}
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
      <View class="h-(--height-search-empty) items-center justify-center gap-2 px-6">
        <Icon name="search" size={20} color={token("search-icon")} />
        <Text testID="search-empty" class="text-center text-(length:--text-caption)"
          style={{ color: token(openError() ? "destructive" : "muted-foreground") }}>{status()}</Text>
      </View>
    </If>
    <View class="h-(--height-toolbar) flex-row items-center gap-3 border-t border-border bg-search-surface px-3">
      <Text testID="search-status" class="min-w-0 flex-1 text-(length:--text-caption)"
        style={{ numberOfLines: 1, color: token(openError() ? "destructive" : "muted-foreground") }}>{rows().length > 0 ? status() : ""}</Text>
      <If when={width() >= 440}>
        <Shortcut keys="↑ ↓" label="Navigate" />
        <Shortcut keys="↵" label="Open" />
        <Shortcut keys="Esc" label="Close" />
      </If>
    </View>
  </Overlay>;
}

function Shortcut(props: { keys: string; label: string }) {
  return <View class="shrink-0 flex-row items-center gap-1">
    <View class="rounded-(--radius-control) border border-search-icon-border bg-search-icon-tile px-1 py-0.5">
      <Type role="caption" tone="foreground">{props.keys}</Type>
    </View>
    <Type role="caption">{props.label}</Type>
  </View>;
}
