import { cleanup, signal, type GestureResponderEvent, type Signal, type ViewRef } from "nsh";
import { canCombineHosts, canJoinGroup, resolveTabHostId } from "../../hosts";
import type { Tab, Workspace } from "../state";
import type { TabDropAction } from "../workspace-snapshot";

export type DragSlot = { ref: ViewRef; kind: "tab" | "header" | "ungrouped"; id: string | null; hostId?: string };
export type SlotRect = { x: number; y: number; width: number; height: number };
export type DropTarget = {
  groupId: string | null;
  pinned: boolean;
  beforeId: string | null;
  headerId: string | null;
  combineId: string | null;
  homeHostId?: string | null;
};

export function createSidebarDrag(options: {
  store: Workspace;
  tabDropAction: Signal<TabDropAction>;
  members: (groupId: string | null) => Tab[];
}) {
  const { store, tabDropAction, members } = options;
  const dragging = signal<string | null>(null);
  const drop = signal<DropTarget | null>(null);
  const dragMoved = signal(false);
  const slots = new Map<string, DragSlot>();
  let rects = new Map<string, SlotRect>();
  let panel: ViewRef | null = null;
  let epoch = 0;
  let rafPending = false;
  let disposed = false;

  cleanup(() => {
    disposed = true;
    epoch++;
  });

  function setPanel(ref: ViewRef | null) {
    panel = ref;
    scheduleMeasure();
  }

  function register(key: string, slot: DragSlot | null) {
    if (slot) slots.set(key, slot);
    else slots.delete(key);
    scheduleMeasure();
  }

  function runMeasure() {
    rafPending = false;
    if (disposed) return;
    const generation = ++epoch;
    const entries = [...slots.entries()];
    const root = panel;
    void (async () => {
      const [rootFrame, ...measured] = await Promise.all([
        root ? root.measure() : Promise.resolve(undefined),
        ...entries.map(([, slot]) => slot.ref.measure()),
      ]);
      if (disposed || generation !== epoch) return;
      const next = new Map<string, SlotRect>();
      if (rootFrame) {
        next.set("panel", {
          x: rootFrame.pagePosition.x,
          y: rootFrame.pagePosition.y,
          width: rootFrame.bounds.size.width,
          height: rootFrame.bounds.size.height,
        });
      }
      for (let i = 0; i < entries.length; i++) {
        const frame = measured[i];
        if (!frame) continue;
        next.set(entries[i][0], {
          x: frame.pagePosition.x,
          y: frame.pagePosition.y,
          width: frame.bounds.size.width,
          height: frame.bounds.size.height,
        });
      }
      rects = next;
    })();
  }

  function scheduleMeasure() {
    if (disposed || rafPending) return;
    rafPending = true;
    requestAnimationFrame(runMeasure);
  }

  function targetFor(sourceId: string, slot: DragSlot, pageY: number, top: number, height: number, onTab: boolean): DropTarget | null {
    const source = store.tabStructural(sourceId);
    if (!source) return null;
    const sourceHost = resolveTabHostId(sourceId, source.groupId ? store.group(source.groupId) : undefined);
    if (slot.kind === "header" && slot.id) {
      if (!canJoinGroup(sourceHost, store.group(slot.id))) return null;
      const peers = members(slot.id).filter((t) => t.id !== sourceId && t.pinned === source.pinned);
      return { groupId: slot.id, pinned: source.pinned, beforeId: peers[0]?.id ?? null, headerId: slot.id, combineId: null };
    }
    if (slot.kind === "ungrouped") {
      if (slot.hostId && slot.hostId !== sourceHost) return null;
      const peers = members(null).filter((t) =>
        t.id !== sourceId && t.pinned === source.pinned && resolveTabHostId(t.id) === sourceHost,
      );
      return { groupId: null, pinned: source.pinned, beforeId: peers[0]?.id ?? null, headerId: null, combineId: null, homeHostId: slot.hostId ?? sourceHost };
    }
    const target = slot.id ? store.tabStructural(slot.id) : undefined;
    if (!target || target.id === sourceId) return null;
    const targetGroup = target.groupId ? store.group(target.groupId) : undefined;
    const targetHost = resolveTabHostId(target.id, targetGroup);
    const sameSection = source.groupId === target.groupId && source.pinned === target.pinned;
    const upper = pageY < top + height / 2;
    const middle = onTab && pageY >= top + height * 0.25 && pageY <= top + height * 0.75;
    if (middle && tabDropAction() === "split") {
      if (!canJoinGroup(sourceHost, targetGroup)) return null;
      return { groupId: target.groupId, pinned: source.pinned, beforeId: null, headerId: null, combineId: target.id };
    }
    if (middle && (source.groupId !== target.groupId || !target.groupId)) {
      if (target.groupId) {
        if (!canJoinGroup(sourceHost, targetGroup)) return null;
        const peers = members(target.groupId).filter((t) => t.pinned === source.pinned && t.id !== sourceId);
        const index = peers.findIndex((t) => t.id === target.id);
        return {
          groupId: target.groupId,
          pinned: source.pinned,
          beforeId: index < 0 ? null : upper ? target.id : peers[index + 1]?.id ?? null,
          headerId: null,
          combineId: target.id,
        };
      }
      if (!canCombineHosts(sourceHost, targetHost)) return null;
      return { groupId: null, pinned: source.pinned, beforeId: upper ? target.id : null, headerId: null, combineId: target.id };
    }
    if (!sameSection) return null;
    if (!target.groupId && sourceHost !== targetHost) return null;
    const peers = members(target.groupId).filter((t) =>
      t.pinned === target.pinned && (target.groupId != null || resolveTabHostId(t.id) === targetHost),
    );
    const index = peers.findIndex((t) => t.id === target.id);
    const beforeId = upper ? target.id : peers[index + 1]?.id ?? null;
    return {
      groupId: target.groupId,
      pinned: target.pinned,
      beforeId: beforeId === sourceId ? sourceId : beforeId,
      headerId: null,
      combineId: null,
    };
  }

  function locate(pageX: number, pageY: number): DropTarget | null {
    const sourceId = dragging();
    const source = sourceId ? store.tabStructural(sourceId) : undefined;
    const frame = rects.get("panel");
    if (!source || !frame) return null;
    if (pageX < frame.x - 8 || pageX > frame.x + frame.width + 8 || pageY < frame.y || pageY > frame.y + frame.height) return null;
    let best: { slot: DragSlot; y: number; height: number; distance: number; center: number } | null = null;
    for (const [key, slot] of slots) {
      const rect = rects.get(key);
      if (!rect) continue;
      const distance = pageY < rect.y ? rect.y - pageY : pageY > rect.y + rect.height ? pageY - (rect.y + rect.height) : 0;
      const center = Math.abs(pageY - (rect.y + rect.height / 2));
      if (!best || distance < best.distance || (distance === best.distance && center < best.center)) {
        best = { slot, y: rect.y, height: rect.height, distance, center };
      }
    }
    if (!best || best.distance > 14) return null;
    return targetFor(source.id, best.slot, pageY, best.y, best.height, best.distance === 0);
  }

  function start(id: string) {
    dragging.set(id);
    store.beginPaneDrag(id);
    drop.set(null);
  }

  function track(id: string, event: GestureResponderEvent) {
    if (dragging() !== id) return;
    dragMoved.set(true);
    store.trackPaneDrag(event.pageX, event.pageY);
    drop.set(locate(event.pageX, event.pageY));
  }

  function finish(id: string) {
    if (dragging() !== id) return;
    const target = drop();
    dragging.set(null);
    drop.set(null);
    if (store.finishPaneDrag()) {
      requestAnimationFrame(() => dragMoved.set(false));
      return;
    }
    if (target?.combineId && tabDropAction() === "split") store.splitTabs(id, target.combineId, true);
    else if (target?.combineId && !target.groupId) store.combineTabs(id, target.combineId, target.beforeId === target.combineId);
    else if (target) {
      store.placeTab(id, { groupId: target.groupId, pinned: target.pinned, beforeId: target.beforeId });
    }
    requestAnimationFrame(() => dragMoved.set(false));
  }

  function release() {
    store.cancelPaneDrag();
    dragMoved.set(true);
    dragging.set(null);
    drop.set(null);
    requestAnimationFrame(() => dragMoved.set(false));
  }

  return { dragging, drop, dragMoved, setPanel, register, scheduleMeasure, start, track, finish, release };
}

export type SidebarDrag = ReturnType<typeof createSidebarDrag>;
