import {
  cleanup,
  computed,
  effect,
  keymap,
  List,
  signal,
  token,
  untracked,
  View,
  type JSX,
  type ListRef,
  type ViewRef,
} from "nsh";
import type { TreeEntry, TreeItem } from "nsh/base";

export interface VirtualTreeRevealOptions {
  /** 0 = top, 0.5 = center (default), 1 = bottom. */
  viewPosition?: number;
  animated?: boolean;
}

export interface VirtualTreeRef {
  focus(): void;
  revealItem(id: string, options?: VirtualTreeRevealOptions): void;
}

export interface FlatTreeRow {
  entry: TreeEntry;
  parentId: string | null;
  expanded: boolean;
}

interface FlatTreeData {
  rows: FlatTreeRow[];
  indexById: Map<string, number>;
  ancestorsById: Map<string, string[]>;
  folderIds: Set<string>;
}

function accessibleRowLabel(label: string): string {
  const cut = label.indexOf("\u200b");
  return cut === -1 ? label : label.slice(0, cut);
}

function sameEntry(a: TreeEntry, b: TreeEntry): boolean {
  return a.id === b.id
    && a.label === b.label
    && a.depth === b.depth
    && a.folder === b.folder
    && a.disabled === b.disabled;
}

/** Flattens visible tree rows according to `expanded`, reusing unchanged row objects so recycled cells only re-render when their data changes. */
export function flattenTree(
  items: readonly TreeItem[],
  expanded: readonly string[],
  previous?: Map<string, FlatTreeRow>,
): FlatTreeData {
  const expandedSet = new Set(expanded);
  const rows: FlatTreeRow[] = [];
  const indexById = new Map<string, number>();
  const ancestorsById = new Map<string, string[]>();
  const folderIds = new Set<string>();

  const walk = (
    list: readonly TreeItem[],
    depth: number,
    parentId: string | null,
    ancestors: readonly string[],
    visible: boolean,
  ) => {
    for (const item of list) {
      const folder = !!item.children && item.children.length > 0;
      const isExpanded = folder && expandedSet.has(item.id);
      if (folder) folderIds.add(item.id);
      if (!ancestorsById.has(item.id)) ancestorsById.set(item.id, [...ancestors]);
      if (visible) {
        const nextEntry: TreeEntry = {
          id: item.id,
          label: item.label,
          depth,
          folder,
          disabled: !!item.disabled,
        };
        const prev = previous?.get(item.id);
        const row = prev
          && prev.parentId === parentId
          && prev.expanded === isExpanded
          && sameEntry(prev.entry, nextEntry)
          ? prev
          : { entry: nextEntry, parentId, expanded: isExpanded };
        indexById.set(item.id, rows.length);
        rows.push(row);
      }
      if (folder && item.children) {
        walk(item.children, depth + 1, item.id, [...ancestors, item.id], visible && isExpanded);
      }
    }
  };

  walk(items, 0, null, [], true);
  return { rows, indexById, ancestorsById, folderIds };
}

/**
 * Predicts whether shrinking `prevRows` to `nextRows` while scrolled to
 * `scrollY` could make NSH `ListState::keep_in_place` emit a negative offset
 * (which macOS `Scroll` does not clamp back to 0 in `Phase::Idle`).
 * Returns the clamped target offset when intervention is needed, or `null`.
 */
export function clampOffsetAfterShrink(
  prevRows: readonly FlatTreeRow[],
  nextIndexById: ReadonlyMap<string, number>,
  nextCount: number,
  scrollY: number,
  viewportHeight: number,
  rowHeight: number,
  paddingY = 4,
): number | null {
  if (nextCount >= prevRows.length || scrollY <= 0) return null;
  const nextContentHeight = nextCount * rowHeight + paddingY * 2;
  if (viewportHeight > 0 && nextContentHeight <= viewportHeight) return 0;
  const top = scrollY;
  const bottom = viewportHeight > 0 ? top + viewportHeight : top + rowHeight * 24;
  const startIndex = Math.max(0, Math.floor((top - paddingY) / rowHeight));
  let projected: number | null = null;
  for (let i = startIndex; i < prevRows.length; i++) {
    const itemTop = paddingY + i * rowHeight;
    if (itemTop >= bottom) break;
    const nextIndex = nextIndexById.get(prevRows[i].entry.id);
    if (nextIndex !== undefined) {
      const fromTop = itemTop - top;
      projected = paddingY + nextIndex * rowHeight - fromTop;
      break;
    }
  }
  if (projected === null) return 0;
  if (projected <= rowHeight) return Math.max(0, projected);
  return null;
}

/**
 * Virtualized tree built on NSH's own-viewport `<List>` with exact row-height
 * estimation, avoiding `nsh/base` `Tree`'s `viewport="parent"` + 50 pt default
 * estimate desync and negative `ScrollBy` overscroll on macOS.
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
  renderItem: (entry: TreeEntry) => JSX.Element;
  onExpandedChange?: (event: { expanded: string[] }) => void;
  onSelectedChange?: (event: { selected: string }) => void;
  onAction?: (event: { id: string }) => void;
}) {
  const focused = signal(false);
  const cursorId = signal<string | null>(null);
  let rootRef: ViewRef | null = null;
  let listRef: ListRef | null = null;
  let trackedScrollY = 0;
  let viewportHeight = 0;
  let prevRows: FlatTreeRow[] = [];
  let prevRowMap = new Map<string, FlatTreeRow>();
  let pendingReveal: { id: string; viewPosition: number; animated: boolean } | null = null;
  let viewableRange: { first: number; last: number } | null = null;

  const rowHeight = () => props.rowHeight ?? token("height-tree-row");
  const paddingY = 4;

  const flat = computed<FlatTreeData>(() => {
    const next = flattenTree(props.items, props.expanded, prevRowMap);
    const nextMap = new Map<string, FlatTreeRow>();
    for (const row of next.rows) nextMap.set(row.entry.id, row);
    prevRowMap = nextMap;
    return next;
  });

  const rows = () => flat().rows;

  const activeCursorId = computed(() => {
    const data = flat();
    const sel = props.selected;
    if (sel && data.indexById.has(sel)) return sel;
    const cur = cursorId();
    if (cur && data.indexById.has(cur)) return cur;
    return data.rows.find((row) => !row.entry.disabled)?.entry.id ?? null;
  });

  function scrollIndexIntoView(index: number, viewPosition: number, animated: boolean) {
    const ref = listRef;
    if (!ref) return;
    const h = rowHeight();
    const count = untracked(rows).length;
    if (index < 0 || index >= count) return;
    const maxOffset = Math.max(0, count * h + paddingY * 2 - viewportHeight);
    const desired = paddingY + index * h - viewPosition * Math.max(0, viewportHeight - h);
    trackedScrollY = Math.max(0, Math.min(desired, maxOffset));
    ref.scrollToIndex({ index, viewPosition, animated });
  }

  function ensureRowVisible(index: number) {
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

  // Guard against negative scroll offsets when rows above the viewport collapse.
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
  });

  const rowItemClass = () => props.itemClass ?? "mx-1 rounded-(--radius-tab) hover:bg-tab-hover selected:bg-tab-selected";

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
    onLayout={({ bounds }) => { viewportHeight = bounds.size.height; }}
    class={`min-h-0 flex-1 flex-col ${props.class ?? ""}`}>
    <List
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
    </List>
  </View>;
}
