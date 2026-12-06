import { computed, effect, Scroll, signal, Text, token, View, type ViewRef } from "nsh";
import { Button, Input } from "nsh/base";
import type { FileSymbolSpan } from "../../search/types";
import { DialogKeys, IconButton } from "../../shared/controls";
import { interfaceFont, monoFont } from "../../shared/fonts";
import { pathBasename } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import { symbolKindBadge } from "./symbol-nav";
import {
  allParentSymbolIds,
  buildSymbolTree,
  filterSymbolTree,
  findActiveSymbolNodeId,
  flattenSymbolTree,
} from "./symbol-tree";

/**
 * 4th sidebar tab in the unified group Editor: renders the active source or
 * Markdown file's symbol/heading hierarchy as an expandable, filterable tree
 * synchronized with the editor's active line.
 */
export function OutlineSidebar(props: {
  activeFilePath: () => string | null;
  isVirtualTab?: () => boolean;
  currentLine: () => number;
  symbols: () => readonly FileSymbolSpan[];
  loading: () => boolean;
  onSelect: (symbol: FileSymbolSpan, anchor?: string) => void;
}) {
  const filterOpen = signal(false);
  const filterQuery = signal("");
  const collapsed = signal<ReadonlySet<string>>(new Set());

  const fileTitle = computed(() => {
    const path = props.activeFilePath();
    return path ? pathBasename(path, path) : "Outline";
  });

  // Reset collapse state when switching to a different file.
  let seenFile: string | null = null;
  effect(() => {
    const path = props.activeFilePath();
    if (path !== seenFile) {
      seenFile = path;
      collapsed.set(new Set());
    }
  });

  const tree = computed(() => buildSymbolTree(props.symbols()));
  const hasQuery = () => filterOpen() && filterQuery().trim().length > 0;
  const filtered = computed(() => filterSymbolTree(tree(), hasQuery() ? filterQuery() : ""));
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
  const activeId = computed(() => {
    const line = props.currentLine();
    return line > 0 ? findActiveSymbolNodeId(tree(), line) : null;
  });

  const closeFilter = () => {
    filterOpen.set(false);
    filterQuery.set("");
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

  return <View testID="outline-sidebar" class="min-h-0 flex-1 flex-col">
    <View testID="outline-subheader" class="h-7 shrink-0 flex-row items-center gap-0.5 border-b border-border px-2">
      <If when={!filterOpen()}>
        <Type testID="outline-file-title" role="caption" family="mono" tone="foreground"
          class="min-w-0 flex-1 pl-0.5" lines={1} overflow="ellipsis-middle">
          {fileTitle()}
        </Type>
        <View class="shrink-0 flex-row items-center gap-0.5">
          <IconButton compact icon="search" label="Filter symbols" testID="outline-filter-toggle" tooltipPlacement="bottom"
            disabled={props.symbols().length === 0}
            onPress={() => filterOpen.set(true)} />
          <IconButton compact icon="collapseAll"
            label={allCollapsed() ? "Expand all symbols" : "Collapse all symbols"}
            testID="outline-collapse-all"
            tooltipPlacement="bottom"
            disabled={parentIds().length === 0}
            onPress={toggleCollapseAll} />
        </View>
      </If>
      <If when={filterOpen()}>
        <DialogKeys dismiss={closeFilter} />
        <View class="h-[22px] min-w-0 flex-1 flex-row items-center gap-1 rounded-(--radius-control) border border-border bg-search-field px-1.5">
          <Icon name="search" size={12} color={token("muted-foreground")} />
          <Input testID="outline-tree-filter" value={filterQuery()}
            onChange={({ value }) => filterQuery.set(value)}
            placeholder="Filter symbols…"
            accessibilityLabel="Filter symbols"
            autoFocus
            class="h-full min-w-0 flex-1 bg-transparent text-(length:--text-caption) text-foreground"
            style={{ fontFamily: interfaceFont() }} />
          <If when={!!filterQuery()}>
            <Button testID="outline-filter-clear" accessibilityLabel="Clear filter"
              class="h-4 w-4 shrink-0 items-center justify-center rounded-(--radius-control) hover:bg-control-hover"
              onPress={() => filterQuery.set("")}>
              <Icon name="close" size={10} color={token("muted-foreground")} />
            </Button>
          </If>
        </View>
        <IconButton compact icon="close" label="Hide filter" testID="outline-filter-toggle" onPress={closeFilter} />
      </If>
    </View>

    <If when={!props.activeFilePath()}>
      <View class="flex-1 items-center justify-center gap-1.5 px-4">
        <Icon name="outline" size={18} color={token("muted-foreground")} />
        <Type role="body" tone="muted-foreground" class="text-center">
          {props.isVirtualTab?.()
            ? "Outline is available for source and Markdown files."
            : "Open a file to inspect its symbols."}
        </Type>
      </View>
    </If>

    <If when={!!props.activeFilePath() && props.loading() && props.symbols().length === 0}>
      <View class="flex-1 items-center justify-center px-4">
        <Type role="body" tone="muted-foreground">Indexing symbols…</Type>
      </View>
    </If>

    <If when={!!props.activeFilePath() && !props.loading() && rows().length === 0}>
      <View class="flex-1 items-center justify-center gap-1.5 px-4">
        <Icon name="outline" size={18} color={token("muted-foreground")} />
        <Type role="body" tone="muted-foreground" class="text-center">
          {props.symbols().length === 0 ? "No symbols found for this file." : "No matching symbols."}
        </Type>
      </View>
    </If>

    <If when={!!props.activeFilePath() && rows().length > 0}>
      <Scroll testID="outline-symbol-list" class="min-h-0 flex-1" contentClass="py-1" scrollbar={true}>
        <Each of={rows()} key={(row) => row.id}>{(row, idx) => {
          let rowNode: ViewRef | undefined;
          const isActive = () => activeId() === row().id;
          effect(() => {
            if (isActive()) rowNode?.reveal({ vertical: "nearest", animated: false });
          });
          const badge = () => symbolKindBadge(row().node.symbol.kind);
          const guides = () => Array.from({ length: row().depth }, (_, level) => level);
          return <View
            ref={(ref) => { rowNode = ref; }}
            testID={`outline-symbol-row-${idx()}`}
            class="relative mx-1 h-(--height-tree-row) flex-row items-center gap-1 rounded-(--radius-tab) pr-2 hover:bg-tab-hover"
            classList={{ "bg-tab-selected": isActive() }}
            style={{ paddingLeft: 6 + row().depth * 12 }}>
            <Each of={guides()}>{(level) =>
              <View class="absolute bottom-0 top-0 w-px bg-sidebar-border/60"
                style={{ left: 10 + level() * 12, pointerEvents: "none" }} />
            }</Each>
            <If when={row().hasChildren}>
              <View role="button"
                testID={`outline-symbol-toggle-${idx()}`}
                accessibilityLabel={row().expanded ? "Collapse symbol" : "Expand symbol"}
                class="h-4 w-4 shrink-0 items-center justify-center rounded-(--radius-control) hover:bg-control-hover"
                style={{ cursor: "pointer" }}
                onPress={() => {
                  if (!hasQuery()) toggleCollapse(row().id);
                }}>
                <Icon name={row().expanded ? "down" : "chevron"} size={9} color={token("subtle-foreground")} />
              </View>
            </If>
            <If when={!row().hasChildren}>
              <View class="w-4 shrink-0" />
            </If>
            <View role="button"
              class="h-full min-w-0 flex-1 flex-row items-center gap-1.5"
              style={{ cursor: "pointer" }}
              onPress={() => props.onSelect(row().node.symbol, row().node.anchor)}>
              <View class="w-10 shrink-0 items-center justify-center rounded-(--radius-control) bg-chrome px-1 py-px">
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
                color: token("subtle-foreground"),
                numberOfLines: 1,
              }}>
                {`:${row().node.symbol.line}`}
              </Text>
            </View>
          </View>;
        }}</Each>
      </Scroll>
    </If>
  </View>;
}
