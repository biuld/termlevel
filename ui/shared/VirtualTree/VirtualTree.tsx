import {
  cleanup,
  computed,
  effect,
  keymap,
  List,
  Scroll,
  signal,
  token,
  untracked,
  View,
  type JSX,
  type ListRef,
  type ScrollRef,
  type ViewRef,
} from "nsh";
import type { TreeEntry, TreeItem } from "nsh/base";
import {
  accessibleRowLabel,
  clampHorizontalScrollOffset,
  clampOffsetAfterShrink,
  computeHorizontalRevealOffset,
  flattenTree,
  type FlatTreeData,
  type FlatTreeRow,
  type VirtualTreeRef,
  type VirtualTreeRevealOptions,
} from "./model";

/**
 * Virtualized tree built on NSH's own-viewport `<List>` with exact row-height
 * estimation, avoiding `nsh/base` `Tree`'s `viewport="parent"` + 50 pt default
 * estimate desync and negative `ScrollBy` overscroll on macOS.
 *
 * When `estimateRowWidth` is supplied, wraps the virtualized vertical `<List>`
 * in a horizontal `<Scroll>` so deeply nested trees remain readable and reveal
 * targets horizontally when opened or located.
 */
export function VirtualTree(props: {
  ref?: (ref: VirtualTreeRef | null) => void;
  testID?: string;
  class?: string;
  listClass?: string;
  accessibilityLabel?: string;
  items: readonly TreeItem[];
  expanded: readonly string[];
  selected: string | null;
  disabled?: boolean;
  rowHeight?: number;
  itemClass?: string;
  estimateRowWidth?: (entry: TreeEntry) => number;
  estimateRowIndent?: (entry: TreeEntry) => number;
  renderItem: (entry: TreeEntry) => JSX.Element;
  onExpandedChange?: (event: { expanded: string[] }) => void;
  onSelectedChange?: (event: { selected: string }) => void;
  onAction?: (event: { id: string }) => void;
}) {
  const focused = signal(false);
  const cursorId = signal<string | null>(null);
  const viewportWidth = signal(0);
  const viewportHeightSignal = signal(0);
  let rootRef: ViewRef | null = null;
  let listRef: ListRef | null = null;
  let hScrollRef: ScrollRef | null = null;
  let trackedScrollY = 0;
  let trackedScrollX = 0;
  let viewportHeight = 0;
  let prevRows: FlatTreeRow[] = [];
  let prevRowMap = new Map<string, FlatTreeRow>();
  let pendingReveal: { id: string; viewPosition: number; animated: boolean } | null = null;
  let viewableRange: { first: number; last: number } | null = null;

  const rowHeight = () => props.rowHeight ?? token("height-tree-row");
  const paddingY = 4;
  const horizontalEnabled = !!props.estimateRowWidth;

  const flat = computed<FlatTreeData>(() => {
    const next = flattenTree(props.items, props.expanded, prevRowMap);
    const nextMap = new Map<string, FlatTreeRow>();
    for (const row of next.rows) nextMap.set(row.entry.id, row);
    prevRowMap = nextMap;
    return next;
  });

  const rows = () => flat().rows;

  const horizontalContentWidth = computed(() => {
    const estimate = props.estimateRowWidth;
    if (!estimate) return 0;
    let maxW = viewportWidth();
    for (const row of rows()) {
      const w = estimate(row.entry);
      if (w > maxW) maxW = w;
    }
    return Math.ceil(maxW);
  });

  const activeCursorId = computed(() => {
    const data = flat();
    const sel = props.selected;
    if (sel && data.indexById.has(sel)) return sel;
    const cur = cursorId();
    if (cur && data.indexById.has(cur)) return cur;
    return data.rows.find((row) => !row.entry.disabled)?.entry.id ?? null;
  });

  function revealRowHorizontally(entry: TreeEntry, animated: boolean) {
    const estimate = props.estimateRowWidth;
    const hRef = hScrollRef;
    if (!estimate || !hRef) return;
    const vpW = untracked(viewportWidth);
    const cW = untracked(horizontalContentWidth);
    const rowIndent = props.estimateRowIndent ? props.estimateRowIndent(entry) : 8 + entry.depth * 14;
    const rowRight = estimate(entry);
    const targetX = computeHorizontalRevealOffset({
      rowIndent,
      rowRight,
      scrollX: trackedScrollX,
      contentWidth: cW,
      viewportWidth: vpW,
    });
    if (targetX !== null) {
      trackedScrollX = targetX;
      hRef.scrollTo({ x: targetX, animated });
    }
  }

  function scrollIndexIntoView(index: number, viewPosition: number, animated: boolean) {
    const ref = listRef;
    if (!ref) return;
    const h = rowHeight();
    const list = untracked(rows);
    const count = list.length;
    if (index < 0 || index >= count) return;
    const maxOffset = Math.max(0, count * h + paddingY * 2 - viewportHeight);
    const desired = paddingY + index * h - viewPosition * Math.max(0, viewportHeight - h);
    trackedScrollY = Math.max(0, Math.min(desired, maxOffset));
    ref.scrollToIndex({ index, viewPosition, animated });
    revealRowHorizontally(list[index].entry, animated);
  }

  function ensureRowVisible(index: number) {
    const list = untracked(rows);
    if (index >= 0 && index < list.length) {
      revealRowHorizontally(list[index].entry, false);
    }
    if (viewableRange && index >= viewableRange.first && index <= viewableRange.last) return;
    const viewPosition = viewableRange && index < viewableRange.first ? 0 : 1;
    scrollIndexIntoView(index, viewPosition, false);
  }

  function toggleExpanded(id: string, open: boolean) {
    const current = props.expanded;
    const isOpen = current.includes(id);
    if (isOpen === open) return;
    const next = open ? [...current, id] : current.filter((item) => item !== id);
    props.onExpandedChange?.({ expanded: next });
  }

  function selectRow(row: FlatTreeRow, byKey: boolean) {
    if (props.disabled || row.entry.disabled) return;
    cursorId.set(row.entry.id);
    props.onSelectedChange?.({ selected: row.entry.id });
    if (byKey) {
      const idx = untracked(flat).indexById.get(row.entry.id);
      if (idx !== undefined) ensureRowVisible(idx);
    }
  }

  function stepEnabled(direction: 1 | -1) {
    const list = untracked(rows);
    if (list.length === 0) return;
    const cur = untracked(activeCursorId);
    const curIdx = cur ? (untracked(flat).indexById.get(cur) ?? -1) : -1;
    let idx = curIdx === -1 ? (direction > 0 ? 0 : list.length - 1) : curIdx + direction;
    while (idx >= 0 && idx < list.length) {
      if (!list[idx].entry.disabled) {
        selectRow(list[idx], true);
        return;
      }
      idx += direction;
    }
  }

  function jumpEdge(first: boolean) {
    const list = untracked(rows);
    if (first) {
      const target = list.find((row) => !row.entry.disabled);
      if (target) selectRow(target, true);
    } else {
      for (let i = list.length - 1; i >= 0; i--) {
        if (!list[i].entry.disabled) {
          selectRow(list[i], true);
          return;
        }
      }
    }
  }

  function currentRow(): FlatTreeRow | null {
    const cur = untracked(activeCursorId);
    if (!cur) return null;
    const data = untracked(flat);
    const idx = data.indexById.get(cur);
    return idx !== undefined ? data.rows[idx] : null;
  }

  // Guard against negative scroll offsets when rows above the viewport collapse,
  // clamp horizontal scroll when wide deep folders collapse, and flush pending reveals.
  effect(() => {
    const data = flat();
    const next = data.rows;
    const clampTo = clampOffsetAfterShrink(
      prevRows,
      data.indexById,
      next.length,
      trackedScrollY,
      viewportHeight,
      rowHeight(),
      paddingY,
    );
    prevRows = next;
    if (clampTo !== null && listRef) {
      trackedScrollY = clampTo;
      listRef.scrollToOffset({ offset: clampTo, animated: false });
    }
    if (horizontalEnabled && hScrollRef) {
      const clampX = clampHorizontalScrollOffset(
        trackedScrollX,
        horizontalContentWidth(),
        viewportWidth(),
      );
      if (clampX !== null) {
        trackedScrollX = clampX;
        hScrollRef.scrollTo({ x: clampX, animated: false });
      }
    }
    if (pendingReveal) {
      const idx = data.indexById.get(pendingReveal.id);
      if (idx !== undefined) {
        const req = pendingReveal;
        pendingReveal = null;
        scrollIndexIntoView(idx, req.viewPosition, req.animated);
      }
    }
  });

  // Keyboard navigation when the tree holds keyboard focus.
  effect(() => {
    if (!focused() || props.disabled) return;
    const opts = { when: "notEditing" as const, forFocus: true };
    const unbind = [
      keymap.bind("down", () => stepEnabled(1), { ...opts, repeat: true }),
      keymap.bind("up", () => stepEnabled(-1), { ...opts, repeat: true }),
      keymap.bind("home", () => jumpEdge(true), opts),
      keymap.bind("end", () => jumpEdge(false), opts),
      keymap.bind("right", () => {
        const row = currentRow();
        if (!row || row.entry.disabled) return;
        if (!row.entry.folder) return;
        if (!row.expanded) {
          toggleExpanded(row.entry.id, true);
        } else {
          const data = untracked(flat);
          const idx = data.indexById.get(row.entry.id);
          if (idx !== undefined) {
            const next = data.rows[idx + 1];
            if (next && next.parentId === row.entry.id && !next.entry.disabled) {
              selectRow(next, true);
            }
          }
        }
      }, { ...opts, repeat: true }),
      keymap.bind("left", () => {
        const row = currentRow();
        if (!row || row.entry.disabled) return;
        if (row.entry.folder && row.expanded) {
          toggleExpanded(row.entry.id, false);
        } else if (row.parentId) {
          const data = untracked(flat);
          const pIdx = data.indexById.get(row.parentId);
          if (pIdx !== undefined && !data.rows[pIdx].entry.disabled) {
            selectRow(data.rows[pIdx], true);
          }
        }
      }, { ...opts, repeat: true }),
      keymap.bind("space", () => {
        const row = currentRow();
        if (row && row.entry.folder && !row.entry.disabled) {
          toggleExpanded(row.entry.id, !row.expanded);
        }
      }, opts),
      keymap.bind("enter", () => {
        const row = currentRow();
        if (!row || row.entry.disabled) return;
        if (row.entry.folder) toggleExpanded(row.entry.id, !row.expanded);
        else props.onAction?.({ id: row.entry.id });
      }, opts),
    ];
    cleanup(() => { for (const remove of unbind) remove(); });
  });

  const api: VirtualTreeRef = {
    focus() {
      rootRef?.focus();
    },
    revealItem(id: string, options?: VirtualTreeRevealOptions) {
      const viewPosition = options?.viewPosition ?? 0.5;
      const animated = options?.animated ?? false;
      const data = untracked(flat);
      const existing = data.indexById.get(id);
      if (existing !== undefined) {
        if (listRef) {
          pendingReveal = null;
          scrollIndexIntoView(existing, viewPosition, animated);
        } else {
          pendingReveal = { id, viewPosition, animated };
        }
        return;
      }
      const ancestors = data.ancestorsById.get(id);
      if (!ancestors) return;
      const current = props.expanded;
      const missing = ancestors.filter((ancestor) => !current.includes(ancestor));
      if (missing.length > 0) {
        pendingReveal = { id, viewPosition, animated };
        props.onExpandedChange?.({ expanded: [...current, ...missing] });
      }
    },
  };

  let published = false;
  cleanup(() => {
    pendingReveal = null;
    if (published) props.ref?.(null);
    published = false;
    rootRef = null;
    listRef = null;
    hScrollRef = null;
  });

  const rowItemClass = () => props.itemClass ?? "mx-1 rounded-(--radius-tab) hover:bg-tab-hover selected:bg-tab-selected";

  const renderList = () => <List
    ref={(el) => {
      listRef = el;
      if (el && pendingReveal) {
        const idx = untracked(flat).indexById.get(pendingReveal.id);
        if (idx !== undefined) {
          const req = pendingReveal;
          pendingReveal = null;
          scrollIndexIntoView(idx, req.viewPosition, req.animated);
        }
      }
    }}
    class="min-h-0 flex-1"
    contentClass={props.listClass ?? "py-1"}
    each={rows()}
    keyExtractor={(row) => row.entry.id}
    estimatedItemSize={rowHeight()}
    onScroll={({ offset }) => { trackedScrollY = offset.y; }}
    onScrollEnd={({ offset }) => { trackedScrollY = offset.y; }}
    onViewableItemsChange={({ viewableItems }) => {
      if (viewableItems.length === 0) {
        viewableRange = null;
      } else {
        let first = Infinity;
        let last = -1;
        for (const item of viewableItems) {
          if (item.index < first) first = item.index;
          if (item.index > last) last = item.index;
        }
        viewableRange = first <= last ? { first, last } : null;
      }
    }}>
    {(row) => {
      const isDisabled = () => !!props.disabled || row().entry.disabled;
      const isSelected = () => props.selected === row().entry.id;
      return <View
        role="treeitem"
        accessibilityLabel={accessibleRowLabel(row().entry.label)}
        accessibilityLevel={row().entry.depth + 1}
        accessibilityState={{
          selected: isSelected(),
          disabled: isDisabled(),
          expanded: row().entry.folder ? row().expanded : undefined,
        }}
        disabled={isDisabled()}
        class={rowItemClass()}
        onPress={(event) => {
          const current = row();
          if (props.disabled || current.entry.disabled) return;
          cursorId.set(current.entry.id);
          props.onSelectedChange?.({ selected: current.entry.id });
          if (current.entry.folder) {
            toggleExpanded(current.entry.id, !current.expanded);
          }
          if (!untracked(focused)) rootRef?.focus();
          if (event.clickCount === 2) {
            props.onAction?.({ id: current.entry.id });
          }
        }}>
        {() => props.renderItem(row().entry)}
      </View>;
    }}
  </List>;

  return <View
    ref={(el) => {
      rootRef = el;
      if (!published) {
        published = true;
        props.ref?.(api);
      }
    }}
    testID={props.testID}
    role="tree"
    accessibilityLabel={props.accessibilityLabel}
    accessibilityState={{ disabled: !!props.disabled }}
    focusable={!props.disabled}
    onFocus={() => focused.set(true)}
    onBlur={() => focused.set(false)}
    onLayout={({ bounds }) => {
      viewportHeight = bounds.size.height;
      viewportHeightSignal.set(bounds.size.height);
      viewportWidth.set(bounds.size.width);
    }}
    class={`min-h-0 flex-1 flex-col ${props.class ?? ""}`}>
    {horizontalEnabled
      ? <Scroll
          ref={(el) => { hScrollRef = el; }}
          testID={props.testID ? `${props.testID}-hscroll` : undefined}
          horizontal={true}
          scrollbar={true}
          bounces={false}
          class="min-h-0 flex-1"
          contentClass="h-full"
          onScroll={({ offset }) => { trackedScrollX = offset.x; }}
          onScrollEnd={({ offset }) => { trackedScrollX = offset.x; }}>
          <View
            class="flex-col"
            style={{
              width: horizontalContentWidth() > 0 ? horizontalContentWidth() : undefined,
              minWidth: "100%",
              height: viewportHeightSignal() > 0 ? viewportHeightSignal() : "100%",
            }}>
            {renderList()}
          </View>
        </Scroll>
      : renderList()}
  </View>;
}
