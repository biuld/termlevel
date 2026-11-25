import { cleanup, effect, keymap, List, Overlay, signal, Text, token, View, type JSX, type ListRef, type ViewRef } from "nsh";
import { Button, Input } from "nsh/base";
import { DialogKeys, IconButton } from "../shared/controls";
import { monoFont } from "../shared/fonts";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import type { SearchMatch, SearchOptions, SearchRange, SearchResults, SearchTransport, TerminalHit } from "./types";

const ROW_HEIGHT = 40;
const HEADER_HEIGHT = 26;
const EMPTY_HEIGHT = 112;
const DEBOUNCE_MS = 150;

type Scope = "all" | "terminals" | "files";

type Row =
  | { kind: "header"; label: string; count: number }
  | { kind: "terminal"; hit: TerminalHit }
  | { kind: "file"; match: SearchMatch; index: number };

/**
 * Search Everywhere. Terminals across the workspace and file contents in the
 * selected group share one query and one result list; Enter switches to the
 * chosen terminal or reveals the chosen line in Files.
 */
export function SearchPanel(props: {
  anchor: ViewRef;
  groupId: string;
  root: string;
  groupTitle: string;
  transport?: SearchTransport;
  windowHeight: number;
  windowWidth: number;
  close: () => void;
  searchTerminals: (query: string) => TerminalHit[];
  openTerminal: (id: string) => void;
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
  const results = signal<SearchResults | null>(null);
  const resultQuery = signal("");
  const error = signal("");
  const searching = signal(false);
  const selected = signal(0);
  let list: ListRef | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;

  const matches = (): SearchMatch[] => scope() === "terminals" ? [] : results()?.matches ?? [];
  const terminalHits = (): TerminalHit[] => scope() === "files" ? [] : props.searchTerminals(query());
  const rows = (): Row[] => {
    const terminals = terminalHits();
    const files = matches();
    const all: Row[] = [];
    if (terminals.length) {
      all.push({
        kind: "header",
        label: query().trim() ? "Terminals" : "Recent terminals",
        count: terminals.length,
      });
      for (const hit of terminals) all.push({ kind: "terminal", hit });
    }
    if (files.length) {
      all.push({ kind: "header", label: "Files", count: files.length });
      files.forEach((match, index) => all.push({ kind: "file", match, index }));
    }
    return all;
  };
  const fileSearch = () => !!props.groupId && !!props.transport && !!props.root;
  const fileNote = () => props.groupId ? "File contents are unavailable in preview." : "Select a group to search file contents.";

  effect(() => {
    const text = query();
    const view = scope();
    const current = options();
    const transport = props.transport;
    const root = props.root;
    const run = ++generation;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (view === "terminals" || !transport || !root || !text.trim()) {
      searching.set(false);
      results.set(null);
      resultQuery.set("");
      error.set("");
      return;
    }
    searching.set(true);
    timer = setTimeout(() => {
      timer = undefined;
      void transport.query(root, text, current).then((found) => {
        if (run !== generation) return;
        results.set(found);
        resultQuery.set(text);
        error.set("");
        list?.scrollToOffset({ offset: 0, animated: false });
      }).catch((failure: unknown) => {
        if (run !== generation) return;
        results.set(null);
        resultQuery.set("");
        error.set(failure instanceof Error ? failure.message : String(failure));
      }).finally(() => {
        if (run === generation) searching.set(false);
      });
    }, DEBOUNCE_MS);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
  });
  cleanup(() => { generation++; });

  // A header is never the selection; keep the cursor on a result.
  effect(() => {
    const all = rows();
    if (!all.length) return;
    const current = all[selected()];
    if (current && current.kind !== "header") return;
    const first = all.findIndex((row) => row.kind !== "header");
    if (first >= 0) selected.set(first);
  });

  function move(delta: number) {
    const selectable = rows()
      .map((row, index) => row.kind === "header" ? -1 : index)
      .filter((index) => index >= 0);
    if (!selectable.length) return;
    const current = selectable.indexOf(selected());
    const next = Math.max(0, Math.min(selectable.length - 1, (current < 0 ? 0 : current) + delta));
    selected.set(selectable[next]);
    list?.scrollToIndex({ index: selectable[next], viewPosition: 0.5 });
  }

  function open(index = selected()) {
    const row = rows()[index];
    if (!row || row.kind === "header") return;
    if (row.kind === "terminal") {
      props.openTerminal(row.hit.id);
      return;
    }
    if (resultQuery() !== query()) return;
    props.openResult(row.match.path, row.match.line, row.match.column);
  }

  function chooseScope(next: Scope) {
    if (scope() === next) return;
    scope.set(next);
    selected.set(0);
  }

  const unbind = [
    keymap.bind("up", () => move(-1), { when: "always" }),
    keymap.bind("down", () => move(1), { when: "always" }),
    keymap.bind("pageup", () => move(-10), { when: "always" }),
    keymap.bind("pagedown", () => move(10), { when: "always" }),
  ];
  cleanup(() => unbind.forEach((remove) => remove()));

  const emptyHint = () => {
    if (scope() === "terminals") return "Search terminals.";
    if (scope() === "files") return fileSearch() ? "Search file contents in this group." : fileNote();
    return fileSearch() ? "Search terminals and file contents." : `Search terminals. ${fileNote()}`;
  };
  const groupSuffix = () => fileSearch() && scope() !== "terminals" ? ` · ${props.groupTitle}` : "";

  const status = () => {
    if (error()) return error();
    const terminals = terminalHits().length;
    const found = results();
    const files = matches().length;
    if (!query().trim()) return `${emptyHint()}${groupSuffix()}`;
    if (searching()) {
      const base = terminals
        ? `${terminals} ${terminals === 1 ? "terminal" : "terminals"} · searching…`
        : "Searching…";
      return `${base}${groupSuffix()}`;
    }
    if (!terminals && !files) {
      if (scope() === "terminals") return "No terminals.";
      if (scope() === "files") return fileSearch() ? `No matches.${groupSuffix()}` : fileNote();
      return fileSearch() ? `No matches.${groupSuffix()}` : `No terminals. ${fileNote()}`;
    }
    const parts: string[] = [];
    if (terminals) parts.push(`${terminals} ${terminals === 1 ? "terminal" : "terminals"}`);
    if (files) {
      const inFiles = found?.files ?? 0;
      parts.push(`${files} ${files === 1 ? "match" : "matches"} in ${inFiles} ${inFiles === 1 ? "file" : "files"}`);
    }
    let text = parts.join(" · ");
    if (scope() !== "terminals" && !fileSearch()) text += ` · ${fileNote()}`;
    else if (found?.timedOut) text += " · stopped after 3 s";
    else if (found?.truncated) text += " · showing the first results";
    return `${text}${groupSuffix()}`;
  };

  const emptyTitle = () => error() ? "Search failed" : searching() ? "Searching" : "Search everywhere";

  const highlight = (text: string, ranges: SearchRange[]) => {
    if (!ranges.length) return text;
    const parts: JSX.Element[] = [];
    let at = 0;
    ranges.forEach((range, index) => {
      const start = Math.max(0, Math.min(range.start, text.length));
      const end = Math.max(start, Math.min(range.end, text.length));
      if (start > at) parts.push(<Text>{text.slice(at, start)}</Text>);
      if (end > start) {
        parts.push(<Text style={{ backgroundColor: token("search-match") }}>{text.slice(start, end)}</Text>);
      }
      at = Math.max(at, end);
    });
    if (at < text.length) parts.push(<Text>{text.slice(at)}</Text>);
    return parts.length ? parts : text;
  };

  const maxListHeight = Math.max(120, Math.min(420, props.windowHeight - token("height-titlebar") - 180));
  const contentHeight = () => rows().reduce((sum, row) => sum + (row.kind === "header" ? HEADER_HEIGHT : ROW_HEIGHT), 0) + 8;
  const listHeight = () => Math.min(maxListHeight, Math.max(ROW_HEIGHT, contentHeight()));
  const width = Math.min(660, Math.max(320, props.windowWidth - 16));

  const scopeTab = (value: Scope, label: string) => {
    const active = scope() === value;
    return <Button testID={`search-scope-${value}`} selected={active} onPress={() => chooseScope(value)}
      class="h-6 items-center justify-center rounded-(--radius-control) px-2.5 hover:bg-control-hover"
      classList={{ "bg-tab-selected": active }}>
      <Text class="text-(length:--text-caption) font-medium"
        style={{ color: token(active ? "tab-selected-foreground" : "muted-foreground") }}>{label}</Text>
    </Button>;
  };

  const toggle = (active: boolean, label: string, testID: string, press: () => void, text: string) =>
    <Button testID={testID} accessibilityLabel={label} selected={active} onPress={press}
      class="h-6 w-6 items-center justify-center rounded-(--radius-control) hover:bg-control-hover"
      classList={{ "bg-control-selected": active }}>
      <Text class="text-(length:--text-caption) font-semibold"
        style={{ color: token(active ? "control-selected-foreground" : "foreground") }}>{text}</Text>
    </Button>;

  const row = (item: Row, index: number) => {
    if (item.kind === "header") {
      return <View class="h-[26px] flex-row items-center gap-2 px-4 pt-1">
        <Type role="caption" tone="subtle-foreground" class="font-semibold">{item.label}</Type>
        <Text class="text-(length:--text-caption) text-subtle-foreground">{item.count}</Text>
      </View>;
    }
    const active = selected() === index;
    const iconColor = token(active ? "tab-selected-foreground" : "icon");
    if (item.kind === "terminal") {
      return <View class="px-1">
        <Button testID={`search-terminal-${item.hit.id}`} onPress={() => open(index)}
          accessibilityLabel={`${item.hit.title}, ${item.hit.state}, ${item.hit.detail}`}
          class="h-[40px] w-full flex-row items-center gap-3 rounded-(--radius-control) px-2"
          classList={{ "bg-tab-selected": active, "hover:bg-control-hover": !active }}>
          <View class="w-[210px] shrink-0 flex-row items-center gap-2">
            <View class="relative">
              <Icon name="terminal" size={14} color={iconColor} />
              <View style={{
                position: "absolute", right: -1, bottom: -1, width: 6, height: 6, borderRadius: 3,
                backgroundColor: item.hit.color, borderWidth: 1,
                borderColor: token(active ? "tab-selected" : "popover"),
              }} />
            </View>
            <View class="min-w-0 flex-1 flex-col">
              <Type role="body" lines={1}>{item.hit.title}</Type>
              <Type role="caption" tone="muted-foreground" lines={1}>{item.hit.detail}</Type>
            </View>
          </View>
          <If when={item.hit.state !== "running" && item.hit.state !== "idle"}>
            <Type role="caption" tone="subtle-foreground" class="shrink-0" lines={1}>
              {item.hit.state === "hostError" ? "host error" : item.hit.state}
            </Type>
          </If>
        </Button>
      </View>;
    }
    const hit = item.match;
    const cut = hit.path.lastIndexOf("/");
    const name = cut < 0 ? hit.path : hit.path.slice(cut + 1);
    const directory = cut < 0 ? "." : hit.path.slice(0, cut);
    // Keep the row on the code and shift the ranges with the trimmed prefix.
    const lead = hit.text.length - hit.text.trimStart().length;
    const text = hit.text.slice(lead).trimEnd();
    const ranges = hit.ranges
      .map((range) => ({ start: Math.max(0, range.start - lead), end: Math.max(0, range.end - lead) }))
      .filter((range) => range.end > 0 && range.start < text.length);
    return <View class="px-1">
      <Button testID={`search-result-${item.index}`} onPress={() => open(index)}
        class="h-[40px] w-full flex-row items-center gap-3 rounded-(--radius-control) px-2"
        classList={{ "bg-tab-selected": active, "hover:bg-control-hover": !active }}>
        <View class="w-[210px] shrink-0 flex-row items-center gap-2">
          <Icon name="file" size={14} color={iconColor} />
          <View class="min-w-0 flex-1 flex-col">
            <Type role="body" lines={1}>{name}</Type>
            <Type role="caption" tone="muted-foreground" lines={1}>{directory}</Type>
          </View>
        </View>
        <Text class="min-w-0 flex-1 text-(length:--text-body) text-foreground"
          style={{ fontFamily: monoFont(), numberOfLines: 1 }}>{highlight(text, ranges)}</Text>
        <Text class="shrink-0 text-(length:--text-caption) text-muted-foreground"
          style={{ fontFamily: monoFont() }}>{hit.line}</Text>
      </Button>
    </View>;
  };

  return <Overlay testID="search-panel" role="dialog" accessibilityLabel="Search everywhere"
    anchor={props.anchor} placement="bottom" align="center" offset={8} margin={8}
    onPressOutside={props.close} onCancel={props.close}
    class="overflow-hidden rounded-(--radius-overlay) border border-border bg-popover"
    style={{ width, boxShadow: [{ x: 0, y: 8, blur: 24, color: token("panel-shadow") }] }}>
    <DialogKeys dismiss={props.close} />
    <View class="h-[52px] flex-row items-center gap-3 border-b border-border px-4">
      <Icon name="search" size={16} color={token("icon")} />
      <Input testID="search-files-query" accessibilityLabel="Search terminals and file contents"
        value={query()} autoFocus placeholder="Search everywhere" submitBehavior="submit"
        onChange={({ value }) => { query.set(value); selected.set(0); }}
        onSubmit={() => open()}
        class="h-(--height-control) min-w-0 flex-1 bg-transparent px-1 text-(length:--text-body) text-foreground" />
      <IconButton icon="close" label="Close search" testID="search-close" onPress={props.close} />
    </View>
    <View class="h-8 flex-row items-center gap-1 border-b border-border px-3">
      {scopeTab("all", "All")}
      {scopeTab("terminals", "Terminals")}
      {scopeTab("files", "Files")}
      <View class="flex-1" />
      <If when={scope() !== "terminals"}>
        <View class="mx-1 h-4 w-px" style={{ backgroundColor: token("border") }} />
        {toggle(options().caseSensitive, "Match case", "search-case",
          () => options.update((value) => ({ ...value, caseSensitive: !value.caseSensitive })), "Aa")}
        {toggle(options().regex, "Use regular expression", "search-regex",
          () => options.update((value) => ({ ...value, regex: !value.regex })), ".*")}
      </If>
    </View>
    <If when={rows().length > 0}>
      <View style={{ height: listHeight() }}>
        <List testID="search-results" each={rows()} style={{ height: listHeight() }}
          keyExtractor={(item) => item.kind === "header" ? `header:${item.label}`
            : item.kind === "terminal" ? `terminal:${item.hit.id}`
            : `file:${item.match.path}:${item.match.line}:${item.match.column}`}
          ref={(ref) => { list = ref; }}
          contentClass="py-1">
          {(item, index) => row(item(), index())}
        </List>
      </View>
    </If>
    <If when={rows().length === 0}>
      <View class="items-center justify-center gap-2 px-6" style={{ height: EMPTY_HEIGHT }}>
        <View class="h-10 w-10 items-center justify-center rounded-full bg-muted">
          <Icon name="search" size={20} color={token("muted-foreground")} />
        </View>
        <Text class="text-(length:--text-body) text-foreground">{emptyTitle()}</Text>
        <Text testID="search-empty" class="text-center text-(length:--text-caption)"
          style={{ color: token(error() ? "destructive" : "muted-foreground") }}>{searching() && !error() ? "" : status()}</Text>
      </View>
    </If>
    <View class="h-8 flex-row items-center gap-3 border-t border-border px-4">
      <Text testID="search-status" class="min-w-0 flex-1 text-(length:--text-caption) text-muted-foreground"
        style={{ color: token(error() ? "destructive" : "muted-foreground") }}>{rows().length > 0 ? status() : ""}</Text>
      <If when={props.windowWidth >= 520}>
        <Type role="caption" tone="subtle-foreground" class="shrink-0">↑↓ Navigate · ↵ Open · Esc Close</Type>
      </If>
    </View>
  </Overlay>;
}
