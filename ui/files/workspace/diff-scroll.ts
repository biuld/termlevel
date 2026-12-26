import type { Point, Size } from "nsh";
import type { DiffViewRef } from "nsh/base";

/**
 * Tracks and restores a `DiffView`'s vertical scroll position via native
 * `onScroll` / `setScrollOffset`, ignoring initial pre-restore zero layout events.
 */
export function createDiffScrollTracker(input: {
  getScrollY?: () => number;
  onScrollChange?: (y: number) => void;
}) {
  let ref: DiffViewRef | null = null;
  let pendingRestoreY: number | null = null;
  let reappliedAfterLayout = false;
  let userInteracted = false;
  let lastSavedY = 0;

  function primeRestore() {
    const saved = input.getScrollY?.() ?? 0;
    const clamped = Number.isFinite(saved) && saved > 0 ? saved : 0;
    pendingRestoreY = clamped > 0 ? clamped : null;
    reappliedAfterLayout = false;
    userInteracted = false;
    lastSavedY = clamped;
  }

  return {
    ref() {
      return ref;
    },
    attachRef(node: DiffViewRef, options?: { skipRestore?: boolean }) {
      ref = node;
      if (options?.skipRestore) {
        pendingRestoreY = null;
        reappliedAfterLayout = false;
        userInteracted = true;
        return;
      }
      primeRestore();
      if (pendingRestoreY !== null) {
        node.setScrollOffset({ x: 0, y: pendingRestoreY });
      }
    },
    cancelRestore() {
      pendingRestoreY = null;
      userInteracted = true;
    },
    onWheel() {
      userInteracted = true;
      pendingRestoreY = null;
    },
    onScroll(event: { offset: Point; contentSize: Size; size: Size }) {
      if (!input.onScrollChange) return;
      const y = Number.isFinite(event.offset.y) ? Math.max(0, event.offset.y) : 0;
      if (pendingRestoreY !== null && !userInteracted) {
        const maxY = Math.max(0, event.contentSize.height - event.size.height);
        const targetY = Math.min(pendingRestoreY, maxY);
        if (y === 0) {
          if (maxY <= 1) return;
          if (targetY > 2) {
            if (!reappliedAfterLayout) {
              reappliedAfterLayout = true;
              ref?.setScrollOffset({ x: 0, y: pendingRestoreY });
            }
            return;
          }
        }
        if (Math.abs(y - targetY) <= 2) pendingRestoreY = null;
      }
      if (Math.abs(lastSavedY - y) <= 0.5) return;
      lastSavedY = y;
      input.onScrollChange(y);
    },
    dispose() {
      ref = null;
    },
  };
}
