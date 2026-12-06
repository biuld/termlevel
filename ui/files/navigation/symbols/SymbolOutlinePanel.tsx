import { computed, effect, Overlay, Scroll, signal, Text, token, untracked, View, windowSize, type ViewRef } from "nsh";
import { Button, Input } from "nsh/base";
import type { FileSymbolSpan } from "../../../search/types";
import { DialogKeys, IconButton, overlaySurfaceClass } from "../../../shared/controls";
import { interfaceFont, monoFont } from "../../../shared/fonts";
import { Icon } from "../../../shared/icons";
import { Type } from "../../../shared/type";
import { symbolKindBadge } from "./nav";
import {
  allParentSymbolIds,
  buildSymbolTree,
  filterSymbolTree,
  findActiveSymbolNodeId,
  flattenSymbolTree,
  type FlatSymbolTreeRow,
} from "./tree";

const PANEL_WIDTH = 480;
const ROW_HEIGHT = 28;
const MAX_LIST_HEIGHT = 340;

/**
 * Floating scrim-less Symbol Outline panel (`⌘⇧O` or clicking the breadcrumb symbol).
 * Renders the active file's symbols as an expandable, keyboard-navigable tree.
 */
export function SymbolOutlinePanel(props: {
  open: () => boolean;
  fileName: () => string;
  currentLine?: () => number;
  symbols: () => readonly FileSymbolSpan[];
  loading: () => boolean;
  onSelect: (symbol: FileSymbolSpan, anchor?: string) => void;
  onClose: () => void;
}) {
  const query = signal("");
  const selectedIndex = signal(0);
  const collapsed = signal<ReadonlySet<string>>(new Set());

  const tree = computed(() => buildSymbolTree(props.symbols()));
  const filtered = computed(() => filterSymbolTree(tree(), query()));
  const hasQuery = () => query().trim().length > 0;
  const rows = computed(() =>
    flattenSymbolTree(filtered().roots, collapsed(), {
      forceExpandAll: hasQuery(),
      matchedIds: filtered().matchedIds,
    }),
  );
  const parentIds = computed(() => allParentSymbolIds(tree()));
  const allCollapsed = computed(() => {
    const parents = parentIds();
    return parents.length > 0 && parents.every((id) => collapsed().has(id));
  });

  effect(() => {
    if (!props.open()) return;
    untracked(() => {
      query.set("");
      collapsed.set(new Set());
      const currentLine = props.currentLine?.() ?? 0;
      const flat = flattenSymbolTree(tree(), new Set());
      const activeId = currentLine > 0 ? findActiveSymbolNodeId(tree(), currentLine) : null;
      const idx = activeId ? flat.findIndex((r) => r.id === activeId) : 0;
      selectedIndex.set(idx >= 0 ? idx : 0);
    });
  });

  effect(() => {
    const len = rows().length;
    if (selectedIndex() >= len) selectedIndex.set(Math.max(0, len - 1));
  });

  const dismiss = () => {
    query.set("");
    props.onClose();
  };

  const toggleCollapse = (id: string) => {
    collapsed.update((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleCollapseAll = () => {
    if (allCollapsed()) collapsed.set(new Set());
    else collapsed.set(new Set(parentIds()));
  };

  const commit = (row?: FlatSymbolTreeRow) => {
    const target = row ?? rows()[selectedIndex()];
    if (!target) return;
    query.set("");
    props.onSelect(target.node.symbol, target.node.anchor);
    props.onClose();
  };

  const handleKeyDown = (event: { key: string }) => {
    const list = rows();
    if (list.length === 0) return;
    const idx = selectedIndex();
    const cur = list[idx];
    if (event.key === "ArrowDown") {
      selectedIndex.set((idx + 1) % list.length);
    } else if (event.key === "ArrowUp") {
      selectedIndex.set((idx - 1 + list.length) % list.length);
    } else if (event.key === "ArrowRight" && cur && cur.hasChildren && !hasQuery()) {
      if (!cur.expanded) toggleCollapse(cur.id);
      else if (idx + 1 < list.length) selectedIndex.set(idx + 1);
    } else if (event.key === "ArrowLeft" && cur && !hasQuery()) {
      if (cur.hasChildren && cur.expanded) {
        toggleCollapse(cur.id);
      } else if (cur.parentId) {
        const parentIdx = list.findIndex((r) => r.id === cur.parentId);
        if (parentIdx >= 0) selectedIndex.set(parentIdx);
      }
    } else if (event.key === "Enter") {
      commit();
    }
  };

  const panelWidth = () => Math.min(PANEL_WIDTH, Math.max(280, windowSize().width - 16));
  const panelLeft = () => Math.max(8, Math.round((windowSize().width - panelWidth()) / 2));
  const panelTop = () => Math.max(52, Math.min(96, Math.round(windowSize().height * 0.12)));
  const listHeight = computed(() => {
    const maxAvail = Math.max(160, Math.min(MAX_LIST_HEIGHT, windowSize().height - panelTop() - 120));
    const count = rows().length;
    if (count === 0) return 120;
    return Math.min(maxAvail, count * ROW_HEIGHT + 8);
  });

  return <If when={props.open()}>
    <Overlay testID="symbol-outline-panel" role="dialog" accessibilityLabel="Go to symbol in file"
      onPressOutside={dismiss} onCancel={dismiss}
      class={`overflow-hidden ${overlaySurfaceClass}`}
      style={{
        width: panelWidth(),
        left: panelLeft(),
        top: panelTop(),
        boxShadow: [{ x: 0, y: 12, blur: 32, color: token("panel-shadow") }],
      }}>
      <DialogKeys dismiss={dismiss} />
      <View class="h-9 shrink-0 flex-row items-center gap-1.5 border-b border-border px-3">
        <Icon name="outline" size={14} color={token("muted-foreground")} />
        <Type role="label" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">
          {props.fileName() ? `Symbols in ${props.fileName()}` : "Symbols"}
        </Type>
        <If when={parentIds().length > 0 && !hasQuery()}>
          <IconButton icon="collapseAll"
            label={allCollapsed() ? "Expand all symbols" : "Collapse all symbols"}
            testID="symbol-outline-collapse-all"
            onPress={toggleCollapseAll} />
        </If>
        <IconButton icon="close" label="Close symbols" testID="symbol-outline-close" onPress={dismiss} />
      </View>

      <View captureKeys={["up", "down", "left", "right", "enter"]} onKeyDown={handleKeyDown} class="flex-col">
        <View class="border-b border-border px-2.5 py-2">
          <View class="h-7 flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-search-field px-2">
            <Icon name="search" size={12} color={token("search-icon")} />
            <Input testID="symbol-outline-input" value={query()}
              onChange={({ value }) => { query.set(value); selectedIndex.set(0); }}
              onSubmit={() => commit()}
              placeholder="Filter symbols…"
              accessibilityLabel="Filter file symbols"
              autoFocus
              class="h-full min-w-0 flex-1 bg-transparent text-(length:--text-body) text-foreground"
              style={{ fontFamily: interfaceFont() }} />
            <If when={!!query()}>
              <Button accessibilityLabel="Clear symbol filter"
                onPress={() => { query.set(""); selectedIndex.set(0); }}
                class="h-5 w-5 shrink-0 items-center justify-center rounded-(--radius-control) hover:bg-control-hover">
                <Icon name="close" size={10} color={token("search-icon")} />
              </Button>
            </If>
          </View>
        </View>

        <View style={{ height: listHeight() }} class="flex-col bg-popover">
          <If when={props.loading() && props.symbols().length === 0}>
            <View class="flex-1 items-center justify-center">
              <Type role="body" tone="muted-foreground">Indexing symbols…</Type>
            </View>
          </If>
          <If when={!props.loading() && rows().length === 0}>
            <View class="flex-1 items-center justify-center px-4">
              <Type role="body" tone="muted-foreground" class="text-center">
                {props.symbols().length === 0 ? "No symbols found for this file." : "No matching symbols."}
              </Type>
            </View>
          </If>
          <If when={rows().length > 0}>
            <Scroll testID="symbol-outline-list" class="min-h-0 flex-1" contentClass="py-1" scrollbar={true}>
              <Each of={rows()} key={(row) => row.id}>{(row, idx) => {
                let rowNode: ViewRef | undefined;
                const isSelected = () => selectedIndex() === idx();
                effect(() => {
                  if (isSelected()) rowNode?.reveal({ vertical: "nearest", animated: false });
                });
                const badge = () => symbolKindBadge(row().node.symbol.kind);
                const guides = () => Array.from({ length: row().depth }, (_, level) => level);
                return <View
                  ref={(ref) => { rowNode = ref; }}
                  testID={`symbol-outline-row-${idx()}`}
                  class="relative mx-1 h-[28px] flex-row items-center gap-1 rounded-(--radius-control) pr-2.5 hover:bg-tab-hover"
                  classList={{ "bg-tab-selected": isSelected() }}
                  style={{ paddingLeft: 6 + row().depth * 14 }}>
                  <Each of={guides()}>{(level) =>
                    <View class="absolute bottom-0 top-0 w-px bg-sidebar-border/60"
                      style={{ left: 11 + level() * 14, pointerEvents: "none" }} />
                  }</Each>
                  <If when={row().hasChildren}>
                    <View role="button"
                      testID={`symbol-outline-toggle-${idx()}`}
                      accessibilityLabel={row().expanded ? "Collapse symbol" : "Expand symbol"}
                      class="h-4 w-4 shrink-0 items-center justify-center rounded-(--radius-control) hover:bg-control-hover"
                      style={{ cursor: "pointer" }}
                      onPress={() => {
                        if (!hasQuery()) toggleCollapse(row().id);
                      }}>
                      <Icon name={row().expanded ? "down" : "chevron"} size={10} color={token("subtle-foreground")} />
                    </View>
                  </If>
                  <If when={!row().hasChildren}>
                    <View class="w-4 shrink-0" />
                  </If>
                  <View role="button"
                    class="h-full min-w-0 flex-1 flex-row items-center gap-1.5"
                    style={{ cursor: "pointer" }}
                    onPress={() => commit(row())}>
                    <View class="w-11 shrink-0 items-center justify-center rounded-(--radius-control) bg-chrome px-1.5 py-0.5">
                      <Text style={{
                        fontFamily: monoFont(),
                        fontSize: token("text-caption"),
                        color: token(badge().tone),
                        numberOfLines: 1,
                      }}>
                        {badge().short}
                      </Text>
                    </View>
                    <Type role="body"
                      tone={row().matched ? "foreground" : "muted-foreground"}
                      class="min-w-0 flex-1"
                      lines={1}>
                      {row().node.symbol.name}
                    </Type>
                    <Text class="shrink-0 tabular-nums" style={{
                      fontFamily: monoFont(),
                      fontSize: token("text-caption"),
                      color: token("muted-foreground"),
                      numberOfLines: 1,
                    }}>
                      {`:${row().node.symbol.line}`}
                    </Text>
                  </View>
                </View>;
              }}</Each>
            </Scroll>
          </If>
        </View>
      </View>
    </Overlay>
  </If>;
}
