import { cleanup, effect, untracked, type ScrollEvent, type ScrollRef, type ViewRef } from "nsh";

/**
 * Tracks and restores a scrollable file preview's vertical scroll offset across
 * remounts (Preview/Edit toggles, Editor/Terminal or group switches) and tab switches.
 */
export function createPreviewScrollState(input: {
  getScrollY: () => number;
  onScrollChange?: (y: number) => void;
  active: () => boolean;
  onScrollTooltip: (event: ScrollEvent) => void;
  onDismissTooltips: () => void;
}) {
  let scrollRef: ScrollRef | undefined;
  let contentRef: ViewRef | undefined;
  let pendingRestoreY: number | null = null;
  let userScrolled = false;
  let lastObservedY = 0;
  let alive = true;
  cleanup(() => { alive = false; scrollRef = undefined; contentRef = undefined; });

  const readSavedY = (): number => {
    const value = input.getScrollY();
    return Number.isFinite(value) && value > 0 ? value : 0;
  };

  const applyPendingRestore = () => {
    if (!alive || pendingRestoreY === null || userScrolled || !scrollRef) return;
    scrollRef.scrollTo({ y: pendingRestoreY, animated: false });
  };

  function resetForDocument() {
    const saved = readSavedY();
    pendingRestoreY = saved > 0 ? saved : null;
    userScrolled = false;
    lastObservedY = saved;
    if (pendingRestoreY !== null && scrollRef) {
      queueMicrotask(applyPendingRestore);
    }
  }

  let wasActive = untracked(input.active);
  effect(() => {
    const active = input.active();
    const becameActive = active && !wasActive;
    wasActive = active;
    if (!becameActive) return;
    untracked(() => {
      const saved = readSavedY();
      if (saved > 0 && scrollRef && Math.abs(lastObservedY - saved) > 1) {
        pendingRestoreY = saved;
        userScrolled = false;
        queueMicrotask(applyPendingRestore);
      }
    });
  });

  return {
    resetForDocument,
    initialContentOffset(): { y: number } | undefined {
      const saved = readSavedY();
      return saved > 0 ? { y: saved } : undefined;
    },
    attachRef(ref: ScrollRef) {
      scrollRef = ref;
      if (pendingRestoreY !== null && !userScrolled) {
        queueMicrotask(applyPendingRestore);
      }
    },
    attachContentRef(ref: ViewRef) {
      contentRef = ref;
    },
    scrollToTop(animated = false) {
      if (!alive || !scrollRef) return;
      userScrolled = true;
      pendingRestoreY = null;
      scrollRef.scrollTo({ y: 0, animated });
      lastObservedY = 0;
      input.onScrollChange?.(0);
    },
    async scrollToAnchor(target: ViewRef, animated = false, topMargin = 16): Promise<boolean> {
      if (!alive || !scrollRef) return false;
      userScrolled = true;
      pendingRestoreY = null;
      try {
        const [contentMetrics, scrollMetrics, targetMetrics] = await Promise.all([
          contentRef?.measure() ?? Promise.resolve(null),
          scrollRef.measure(),
          target.measure(),
        ]);
        if (!alive || !scrollRef) return false;
        if (targetMetrics && contentMetrics) {
          const nextY = Math.max(0, targetMetrics.pagePosition.y - contentMetrics.pagePosition.y - topMargin);
          scrollRef.scrollTo({ y: nextY, animated });
          lastObservedY = nextY;
          input.onScrollChange?.(nextY);
          return true;
        }
        if (targetMetrics && scrollMetrics) {
          const delta = targetMetrics.pagePosition.y - scrollMetrics.pagePosition.y;
          const nextY = Math.max(0, lastObservedY + delta - topMargin);
          scrollRef.scrollTo({ y: nextY, animated });
          lastObservedY = nextY;
          input.onScrollChange?.(nextY);
          return true;
        }
        return false;
      } catch {
        // Fall through to native reveal below.
      }
      target.reveal({ vertical: "start", animated });
      return true;
    },
    onContentLayout(height: number) {
      if (height > 0 && pendingRestoreY !== null && !userScrolled) {
        applyPendingRestore();
      }
    },
    onWheel() {
      userScrolled = true;
      pendingRestoreY = null;
      input.onDismissTooltips();
    },
    onScrollDragStart() {
      userScrolled = true;
      pendingRestoreY = null;
    },
    onScroll(event: ScrollEvent) {
      input.onScrollTooltip(event);
      const y = Math.max(0, event.offset.y);
      if (pendingRestoreY !== null && !userScrolled) {
        const maxY = Math.max(0, event.contentSize.height - event.size.height);
        if (y === 0 && maxY <= 1) return;
        if (Math.abs(y - pendingRestoreY) <= 2 || (maxY > 0 && y >= maxY - 2)) {
          pendingRestoreY = null;
        } else if (y === 0) {
          return;
        }
      }
      lastObservedY = y;
      input.onScrollChange?.(y);
    },
    onScrollEnd(offset: { y: number }) {
      const y = Math.max(0, offset.y);
      if (pendingRestoreY !== null && !userScrolled && y === 0) return;
      pendingRestoreY = null;
      lastObservedY = y;
      input.onScrollChange?.(y);
    },
  };
}
