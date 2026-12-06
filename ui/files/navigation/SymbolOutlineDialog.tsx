import { computed, effect, Scroll, signal, Text, token, View } from "nsh";
import { Input } from "nsh/base";
import type { FileSymbolSpan } from "../../search/types";
import { AppDialog } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { Type } from "../../shared/type";
import { filterFileSymbols, symbolKindBadge } from "./symbol-nav";

/** Quick picker (`⌘⇧O`) for jumping to tree-sitter symbols in the active source file. */
export function SymbolOutlineDialog(props: {
  open: () => boolean;
  fileName: () => string;
  symbols: () => readonly FileSymbolSpan[];
  loading: () => boolean;
  onSelect: (symbol: FileSymbolSpan) => void;
  onClose: () => void;
}) {
  const query = signal("");
  const selectedIndex = signal(0);

  const filtered = computed(() => filterFileSymbols(props.symbols(), query()));

  effect(() => {
    if (props.open()) {
      query.set("");
      selectedIndex.set(0);
    }
  });

  effect(() => {
    const len = filtered().length;
    if (selectedIndex() >= len) selectedIndex.set(Math.max(0, len - 1));
  });

  const dismiss = () => {
    query.set("");
    props.onClose();
  };

  const commit = (sym?: FileSymbolSpan) => {
    const target = sym ?? filtered()[selectedIndex()];
    if (!target) return;
    query.set("");
    props.onSelect(target);
    props.onClose();
  };

  return <AppDialog open={props.open()} label="Go to symbol in file"
    title={props.fileName() ? `Symbols in ${props.fileName()}` : "Go to symbol"}
    frame="w-[460px]" dismiss={dismiss}>
    <View captureKeys={["up", "down", "enter"]}
      onKeyDown={(event) => {
        const list = filtered();
        if (event.key === "ArrowDown") {
          if (list.length > 0) selectedIndex.set((selectedIndex() + 1) % list.length);
        } else if (event.key === "ArrowUp") {
          if (list.length > 0) selectedIndex.set((selectedIndex() - 1 + list.length) % list.length);
        } else if (event.key === "Enter") {
          commit();
        }
      }}
      class="gap-2">
      <Input testID="symbol-outline-input" value={query()}
        onChange={({ value }) => { query.set(value); selectedIndex.set(0); }}
        onSubmit={() => commit()}
        placeholder="Filter symbols…"
        accessibilityLabel="Filter file symbols"
        autoFocus
        class="h-(--height-input) rounded-(--radius-control) border border-sidebar-border bg-sidebar px-3 text-(length:--text-body)" />
      <View class="h-[280px] overflow-hidden rounded-(--radius-control) border border-border bg-sidebar">
        <If when={props.loading() && props.symbols().length === 0}>
          <View class="flex-1 items-center justify-center">
            <Type role="body" tone="muted-foreground">Indexing symbols…</Type>
          </View>
        </If>
        <If when={!props.loading() && filtered().length === 0}>
          <View class="flex-1 items-center justify-center px-4">
            <Type role="body" tone="muted-foreground" class="text-center">
              {props.symbols().length === 0 ? "No symbols found for this file." : "No matching symbols."}
            </Type>
          </View>
        </If>
        <If when={filtered().length > 0}>
          <Scroll testID="symbol-outline-list" class="min-h-0 flex-1" scrollbar={true}>
            <Each of={filtered()}>{(sym, idx) => {
              const badge = () => symbolKindBadge(sym().kind);
              return <View testID={`symbol-outline-row-${idx()}`} role="button"
                class="h-[30px] flex-row items-center gap-2 px-2.5 hover:bg-tab-hover"
                classList={{ "bg-tab-selected": selectedIndex() === idx() }}
                onPress={() => commit(sym())}>
                <View class="w-9 shrink-0 items-center justify-center rounded-(--radius-control) bg-chrome px-1 py-0.5">
                  <Text style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: token(badge().tone) }}>
                    {badge().short}
                  </Text>
                </View>
                <Type role="body" class="min-w-0 shrink" lines={1}>{sym().name}</Type>
                <If when={!!sym().container}>
                  <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1" lines={1}>
                    {sym().container}
                  </Type>
                </If>
                <If when={!sym().container}><View class="flex-1" /></If>
                <Text class="shrink-0 tabular-nums" style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: token("muted-foreground") }}>
                  {`:${sym().line}`}
                </Text>
              </View>;
            }}</Each>
          </Scroll>
        </If>
      </View>
    </View>
  </AppDialog>;
}
