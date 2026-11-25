import { cleanup, effect, keymap, List, Overlay, signal, Text, token, View, type ListRef, type ViewRef } from "nsh";
import { Button, Input } from "nsh/base";
import { DialogKeys, IconButton } from "../shared/controls";
import { monoFont } from "../shared/fonts";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import type { SearchMatch, SearchOptions, SearchResults, SearchTransport } from "./types";

const ROW_HEIGHT = 44;
const DEBOUNCE_MS = 150;

/**
 * Group-scoped file-content search. Double Shift and the View menu open it;
 * Enter reveals the selected match in the group's Files editor.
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
  openResult: (path: string, line: number, column: number) => void;
}) {
  const query = signal("");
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

  const available = () => !!props.groupId && !!props.transport && !!props.root;
  const reason = () => props.groupId ? "Search is unavailable in preview." : "Select a group to search its files.";
  const matches = (): SearchMatch[] => results()?.matches ?? [];

  effect(() => {
    const text = query();
    const current = options();
    const transport = props.transport;
    const root = props.root;
    const run = ++generation;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (!transport || !root || !text.trim()) {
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
        selected.set(0);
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

  function move(delta: number) {
    const count = matches().length;
    if (!count) return;
    const next = Math.max(0, Math.min(count - 1, selected() + delta));
    selected.set(next);
    list?.scrollToIndex({ index: next, viewPosition: 0.5 });
  }

  function open(index = selected()) {
    if (resultQuery() !== query()) return;
    const hit = matches()[index];
    if (!hit) return;
    props.openResult(hit.path, hit.line, hit.column);
  }

  const unbind = [
    keymap.bind("up", () => move(-1), { when: "always" }),
    keymap.bind("down", () => move(1), { when: "always" }),
    keymap.bind("pageup", () => move(-10), { when: "always" }),
    keymap.bind("pagedown", () => move(10), { when: "always" }),
  ];
  cleanup(() => unbind.forEach((remove) => remove()));

  const status = () => {
    if (error()) return error();
    if (!query().trim()) return "Search file contents in this group.";
    if (searching()) return "Searching…";
    const found = results();
    if (!found) return "";
    if (!found.matches.length) return "No matches.";
    const count = found.matches.length;
    const files = found.files;
    const base = `${count} ${count === 1 ? "match" : "matches"} in ${files} ${files === 1 ? "file" : "files"}`;
    if (found.timedOut) return `${base} · stopped after 3 s`;
    return found.truncated ? `${base} · showing the first results` : base;
  };

  const maxListHeight = Math.max(120, Math.min(420, props.windowHeight - token("height-titlebar") - 140));
  const listHeight = Math.min(maxListHeight, Math.max(ROW_HEIGHT, matches().length * ROW_HEIGHT));
  const width = Math.min(640, Math.max(320, props.windowWidth - 16));

  const row = (hit: SearchMatch, index: number) => {
    const cut = hit.path.lastIndexOf("/");
    const name = cut < 0 ? hit.path : hit.path.slice(cut + 1);
    const directory = cut < 0 ? "." : hit.path.slice(0, cut);
    return <Button testID={`search-result-${index}`} onPress={() => open(index)}
      class="h-[44px] w-full flex-row items-center gap-3 px-3"
      classList={{
        "bg-tab-selected": selected() === index,
        "hover:bg-control-hover": selected() !== index,
      }}>
      <View class="w-[200px] shrink-0 flex-col">
        <Type role="body" lines={1}>{name}</Type>
        <Type role="caption" tone="muted-foreground" lines={1}>{directory}</Type>
      </View>
      <Text class="min-w-0 flex-1 text-(length:--text-body) text-foreground"
        style={{ fontFamily: monoFont(), numberOfLines: 1 }}>{hit.text.trim()}</Text>
      <Text class="shrink-0 text-(length:--text-caption) text-muted-foreground"
        style={{ fontFamily: monoFont() }}>{hit.line}</Text>
    </Button>;
  };

  return <Overlay testID="search-panel" role="dialog" accessibilityLabel="Search files"
    anchor={props.anchor} placement="bottom" align="center" offset={8} margin={8}
    onPressOutside={props.close} onCancel={props.close}
    class="overflow-hidden rounded-(--radius-overlay) border border-border bg-popover"
    style={{ width, boxShadow: [{ x: 0, y: 8, blur: 24, color: token("panel-shadow") }] }}>
    <DialogKeys dismiss={props.close} />
    <If when={available()}>
      <View class="h-(--height-toolbar) flex-row items-center gap-2 border-b border-border px-3">
        <Icon name="search" size={15} color={token("icon")} />
        <Input testID="search-files-query" accessibilityLabel="Search file contents"
          value={query()} autoFocus placeholder="Search file contents" submitBehavior="submit"
          onChange={({ value }) => { query.set(value); selected.set(0); }}
          onSubmit={() => open()}
          class="h-(--height-control) min-w-0 flex-1 rounded-(--radius-control) border border-sidebar-border bg-sidebar px-2 text-(length:--text-body) text-foreground" />
        <Button testID="search-case" accessibilityLabel="Match case" selected={options().caseSensitive}
          onPress={() => options.update((value) => ({ ...value, caseSensitive: !value.caseSensitive }))}
          class="h-(--height-control) w-(--height-control) items-center justify-center rounded-(--radius-control) hover:bg-control-hover"
          classList={{ "bg-control-selected": options().caseSensitive }}>
          <Text class="text-(length:--text-caption) font-semibold"
            style={{ color: token(options().caseSensitive ? "control-selected-foreground" : "foreground") }}>Aa</Text>
        </Button>
        <Button testID="search-regex" accessibilityLabel="Use regular expression" selected={options().regex}
          onPress={() => options.update((value) => ({ ...value, regex: !value.regex }))}
          class="h-(--height-control) w-(--height-control) items-center justify-center rounded-(--radius-control) hover:bg-control-hover"
          classList={{ "bg-control-selected": options().regex }}>
          <Text class="text-(length:--text-caption) font-semibold"
            style={{ color: token(options().regex ? "control-selected-foreground" : "foreground") }}>.*</Text>
        </Button>
        <IconButton icon="close" label="Close search" testID="search-close" onPress={props.close} />
      </View>
      <View class="flex-row items-center gap-3 px-3 py-2">
        <Text testID="search-status" class="min-w-0 flex-1 text-(length:--text-caption) text-muted-foreground">{status()}</Text>
        <Text class="shrink-0 text-(length:--text-caption) text-subtle-foreground"
          style={{ numberOfLines: 1 }}>{props.groupTitle}</Text>
      </View>
      <If when={matches().length > 0}>
        <View class="border-t border-border" style={{ height: listHeight }}>
          <List testID="search-results" each={matches()} style={{ height: listHeight }}
            keyExtractor={(hit) => `${hit.path}:${hit.line}:${hit.column}`}
            ref={(ref) => { list = ref; }}
            contentClass="py-1">
            {(hit, index) => row(hit(), index())}
          </List>
        </View>
      </If>
    </If>
    <If when={!available()}>
      <View class="h-(--height-toolbar) flex-row items-center gap-2 border-b border-border px-3">
        <Type role="body" class="flex-1">Search files</Type>
        <IconButton icon="close" label="Close search" testID="search-close" onPress={props.close} />
      </View>
      <View class="items-center px-6 py-8">
        <Text class="text-(length:--text-body) text-muted-foreground">{reason()}</Text>
      </View>
    </If>
  </Overlay>;
}
