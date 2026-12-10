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

export interface FlatTreeData {
  rows: FlatTreeRow[];
  indexById: Map<string, number>;
  ancestorsById: Map<string, string[]>;
  folderIds: Set<string>;
}

export function accessibleRowLabel(label: string): string {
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

/** Estimates rendered width (in points) for a single-line body label (12pt UI font). */
export function estimateTreeLabelWidth(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x2e80) {
      // CJK / full-width / emoji range
      width += 13;
    } else if (code >= 65 && code <= 90) {
      // Uppercase ASCII
      width += 8.2;
    } else if (
      code === 105 || code === 108 || code === 116 || code === 102 || code === 114
      || code === 49 || code === 46 || code === 44 || code === 45 || code === 47
      || code === 58 || code === 59 || code === 33 || code === 124
    ) {
      // Narrow punctuation & letters (i l t f r 1 . , - / : ; ! |)
      width += 4.6;
    } else if (code === 109 || code === 119 || code === 77 || code === 87) {
      width += 10;
    } else {
      width += 7.2;
    }
  }
  return Math.ceil(width);
}

/** Clamps a horizontal scroll offset when tree content shrinks below the current offset. */
export function clampHorizontalScrollOffset(
  scrollX: number,
  contentWidth: number,
  viewportWidth: number,
): number | null {
  if (viewportWidth <= 0 || scrollX <= 0) return null;
  const maxX = Math.max(0, contentWidth - viewportWidth);
  if (scrollX > maxX + 0.5) return maxX;
  return null;
}

/**
 * Computes a target horizontal scroll offset to bring a deep tree row into view,
 * or returns `null` when the row is already comfortably visible.
 */
export function computeHorizontalRevealOffset(params: {
  rowIndent: number;
  rowRight: number;
  scrollX: number;
  contentWidth: number;
  viewportWidth: number;
}): number | null {
  const { rowIndent, rowRight, scrollX, contentWidth, viewportWidth } = params;
  if (viewportWidth <= 0) return null;
  const maxX = Math.max(0, contentWidth - viewportWidth);
  if (maxX <= 0) return scrollX > 0.5 ? 0 : null;
  const visibleLeft = scrollX;
  const visibleRight = scrollX + viewportWidth;
  if (rowIndent >= visibleLeft && rowRight <= visibleRight) return null;
  const preferredLeft = Math.max(0, rowIndent - 16);
  const alignRight = rowRight - viewportWidth + 12;
  const desired = Math.max(0, Math.min(Math.min(alignRight, preferredLeft), maxX));
  return Math.abs(desired - scrollX) > 0.5 ? desired : null;
}
