import { batch, signal, token, type Signal } from "nsh";
import { canJoinGroup, groupHostId, homeWorkspaceHostId, resolveTabHostId, sessionHostId, workspaceGroupId } from "../../hosts";
import {
  dropPosition,
  equalize,
  geometry,
  insertPane,
  minimum,
  neighbor,
  panes,
  removePane,
  siblings,
  updateNode,
  type Direction,
  type DropPosition,
  type LayoutNode,
  type Pane,
  type Rect,
  type Size,
  type TilingState,
} from "../tiling";
import { splitTabDrop } from "./tab-split";
import type { Tab, TabGroup } from "./types";

export interface TilingDeps {
  tabs: Signal<Tab[]>;
  layouts: Signal<Record<string, TilingState>>;
  workspaceKey: Signal<string>;
  foreground: Signal<string | null>;
  canvasSize: Signal<Size>;
  tiling: () => TilingState;
  paneList: () => Pane[];
  paneMinimum: () => Size;
  fullGeometry: () => ReturnType<typeof geometry>;
  constrained: () => boolean;
  projected: () => Map<string, Rect>;
  paneForSession: (id: string) => Pane | undefined;
  tab: (id: string) => Tab | undefined;
  group: (id: string) => TabGroup | undefined;
  activeTab: () => Tab | undefined;
  layoutKey: (groupId: string | null | undefined, hostId?: string | null) => string;
  layoutOf: (key: string) => TilingState;
  setLayout: (key: string, state: TilingState) => void;
  patchTab: (id: string, patch: Partial<Omit<Tab, "id">>) => void;
  patchGroup: (id: string, patch: Partial<Omit<TabGroup, "id">>) => void;
  select: (id: string, acknowledge?: boolean) => void;
  addTab: (groupId?: string | null, focus?: boolean, directory?: string, hostId?: string) => string;
  nextLayoutId: () => number;
}

export function createTilingOps(deps: TilingDeps) {
  const {
    tabs, layouts, workspaceKey, foreground, canvasSize, tiling, paneList, paneMinimum,
    fullGeometry, constrained, projected, paneForSession, tab, group, activeTab,
    layoutKey, layoutOf, setLayout, patchTab, patchGroup, select, addTab, nextLayoutId,
  } = deps;

  const paneDrag = signal<{
    sessionId: string;
    targetId: string | null;
    position: DropPosition;
    allowed: boolean;
    joinsGroup: boolean;
  } | null>(null);
  const layoutMessage = signal("");
  const canvasOrigin = signal({ x: 0, y: 0 });
  const dropPreview = signal<Rect | null>(null);
  const resizing = signal(false);

  const nextPane = (sessionId: string): Pane => ({ kind: "pane", id: `pane-${nextLayoutId()}`, sessionId });

  /** Writes the canvas for the active workspace. A lone sidebar choice must not erase a split. */
  function persistLayout(state: TilingState) {
    if (foreground()) {
      if (panes(layoutOf(workspaceKey()).root).length >= 2) {
        layoutMessage.set("That group already has a split.");
        return false;
      }
      foreground.set(null);
    }
    setLayout(workspaceKey(), state);
    return true;
  }

  function pruneLayout(key: string, ids: Set<string>) {
    const state = layoutOf(key);
    if (!state.root) return;
    const removed = panes(state.root).filter((p) => ids.has(p.sessionId));
    if (!removed.length) return;
    const previous = state.root;
    const focusedGone = removed.some((p) => p.id === state.focusedPaneId);
    let root: LayoutNode | null = state.root;
    for (const pane of removed) root = removePane(root, pane.id);
    const open = panes(root);
    let focus = open.find((p) => p.id === state.focusedPaneId)?.id ?? null;
    if (!focus && focusedGone) {
      focus = siblings(previous, state.focusedPaneId ?? "").find((p) => open.some((q) => q.id === p.id))?.id ?? open[0]?.id ?? null;
    }
    setLayout(key, { root, focusedPaneId: focus ?? open[0]?.id ?? null, zoomed: root ? state.zoomed : false });
  }

  function forgetSession(id: string) {
    for (const key of Object.keys(layouts())) {
      if (panes(layoutOf(key).root).some((p) => p.sessionId === id)) pruneLayout(key, new Set([id]));
    }
  }

  function focusPane(id: string) {
    const pane = paneList().find((p) => p.id === id);
    if (pane) select(pane.sessionId);
  }

  function canSplit(direction: Direction, targetId = tiling().focusedPaneId) {
    const box = targetId ? fullGeometry().frames.get(targetId) : null;
    if (!box) return false;
    const min = paneMinimum();
    const gap = token("gap-pane");
    return !constrained() && (direction === "left" || direction === "right"
      ? box.width >= min.width * 2 + gap && box.height >= min.height
      : box.height >= min.height * 2 + gap && box.width >= min.width);
  }

  function splitTerminal(direction: Direction, existingId?: string) {
    if (existingId && !tab(existingId)) return false;
    // A terminal from another group keeps that group's layout. Dragging it onto
    // this canvas is what joins the group; the menu only switches workspace.
    if (existingId && layoutKey(tab(existingId)?.groupId, sessionHostId(existingId)) !== workspaceKey()) { select(existingId); return true; }
    if (existingId && (paneForSession(existingId) || panes(layoutOf(workspaceKey()).root).some((p) => p.sessionId === existingId))) {
      select(existingId);
      return true;
    }
    if (foreground() && panes(layoutOf(workspaceKey()).root).length >= 2) {
      layoutMessage.set("That group already has a split.");
      return false;
    }
    if (!canSplit(direction)) {
      layoutMessage.set("Not enough room to split. Replace this terminal or hide another pane.");
      return false;
    }
    const state = tiling();
    if (!state.root || !state.focusedPaneId) return false;
    batch(() => {
      const active = activeTab();
      const id = existingId ?? addTab(active?.groupId ?? null, false, "", active && !active.groupId ? sessionHostId(active.id) : undefined);
      const pane = nextPane(id);
      if (!persistLayout({ root: insertPane(state.root!, state.focusedPaneId!, pane, direction, `split-${nextLayoutId()}`), focusedPaneId: pane.id, zoomed: false })) return;
      layoutMessage.set("");
      select(id);
    });
    return true;
  }

  /** Sessions currently placed as panes in one group's (or host home's) layout, in tree order. */
  function layoutSessions(groupId: string | null, hostId?: string | null) {
    return panes(layoutOf(layoutKey(groupId, hostId)).root).map((p) => p.sessionId);
  }

  /** Moves a whole split, pane for pane, into a tab group or out to stand alone on its host. */
  function placeSplit(from: string | null, to: string | null, hostId?: string | null) {
    const fromGroup = from ? group(from) : undefined;
    const splitHost = fromGroup ? groupHostId(fromGroup) : hostId;
    const fromKey = layoutKey(from, splitHost);
    const toKey = layoutKey(to, splitHost);
    if (fromKey === toKey) return;
    const destinationGroup = to ? group(to) : undefined;
    if (to && !destinationGroup) return;
    const state = layoutOf(fromKey);
    const ids = panes(state.root).map((p) => p.sessionId);
    if (ids.length < 2) return;
    if (destinationGroup && ids.some((sid) => !canJoinGroup(resolveTabHostId(sid, fromGroup), destinationGroup))) {
      layoutMessage.set("Terminals from another host cannot join this group.");
      return;
    }
    if (panes(layoutOf(toKey).root).length >= 2) {
      layoutMessage.set("That group already has a split.");
      return;
    }
    const viewing = workspaceKey() === fromKey;
    batch(() => {
      tabs.update((all) => all.map((t) => ids.includes(t.id) ? { ...t, groupId: to } : t));
      layouts.update((all) => {
        const copy: Record<string, TilingState> = { ...all, [toKey]: state };
        delete copy[fromKey];
        return copy;
      });
      if (to) patchGroup(to, { collapsed: false });
      if (viewing) workspaceKey.set(toKey);
      layoutMessage.set("");
    });
  }

  function hidePane(id = tiling().focusedPaneId) {
    if (paneList().length <= 1 || !id) return;
    const pane = paneList().find((p) => p.id === id);
    if (!pane) return;
    batch(() => {
      pruneLayout(workspaceKey(), new Set([pane.sessionId]));
      const state = layoutOf(workspaceKey());
      setLayout(workspaceKey(), { ...state, zoomed: false });
      const focus = panes(state.root).find((p) => p.id === state.focusedPaneId);
      if (focus) select(focus.sessionId);
    });
  }

  function focusDirection(direction: Direction, swap = false) {
    const state = tiling();
    if (!state.focusedPaneId || !state.root) return;
    const other = neighbor(state.focusedPaneId, direction, fullGeometry().frames);
    if (!other) return;
    if (!swap) { focusPane(other); return; }
    const a = paneList().find((p) => p.id === state.focusedPaneId)!;
    const b = paneList().find((p) => p.id === other)!;
    const root = updateNode(
      updateNode(state.root, a.id, () => ({ ...a, sessionId: b.sessionId })),
      b.id,
      () => ({ ...b, sessionId: a.sessionId }),
    );
    persistLayout({ ...state, root, focusedPaneId: b.id });
  }

  function resizeSplit(id: string, ratio: number) {
    const limit = fullGeometry().dividers.find((d) => d.id === id);
    if (!limit || !Number.isFinite(ratio) || limit.minRatio > limit.maxRatio) return;
    const value = Math.max(limit.minRatio, Math.min(limit.maxRatio, ratio));
    const state = tiling();
    persistLayout({
      ...state,
      root: state.root ? updateNode(state.root, id, (node) => node.kind === "split" ? { ...node, ratio: value } : node) : null,
    });
  }

  function resizeDirection(direction: Direction) {
    const focus = tiling().focusedPaneId;
    const box = focus ? fullGeometry().frames.get(focus) : null;
    if (!box) return;
    const row = direction === "left" || direction === "right";
    const candidates = fullGeometry().dividers.filter(
      (d) => d.axis === (row ? "row" : "column")
        && box.x >= d.parent.x && box.y >= d.parent.y
        && box.x + box.width <= d.parent.x + d.parent.width + 1
        && box.y + box.height <= d.parent.y + d.parent.height + 1,
    );
    const divider = candidates[candidates.length - 1];
    if (!divider) return;
    const extent = (row ? divider.parent.width : divider.parent.height) - token("gap-pane");
    const ratio = row ? (divider.rect.x - divider.parent.x) / extent : (divider.rect.y - divider.parent.y) / extent;
    resizeSplit(divider.id, ratio + (direction === "right" || direction === "down" ? 0.04 : -0.04));
  }

  function toggleZoom() {
    if (paneList().length > 1) persistLayout({ ...tiling(), zoomed: !tiling().zoomed });
  }

  function equalizeLayout() {
    const state = tiling();
    persistLayout({ ...state, root: state.root ? equalize(state.root) : null });
  }

  function dropLayout(sessionId: string, targetId: string, position: DropPosition, commit = true) {
    if (foreground() && panes(layoutOf(workspaceKey()).root).length >= 2) {
      const open = panes(layoutOf(workspaceKey()).root);
      if (open.some((p) => p.sessionId === sessionId) || position === "center") {
        if (commit) select(sessionId);
        else dropPreview.set({ x: 0, y: 0, ...canvasSize() });
        return true;
      }
      if (commit) layoutMessage.set("That group already has a split.");
      return false;
    }
    const state = tiling();
    const target = paneList().find((p) => p.id === targetId);
    const source = paneForSession(sessionId);
    const sourceTab = tab(sessionId);
    if (!state.root || !target || !sourceTab || source?.id === targetId || state.zoomed || constrained()) return false;
    const joins = layoutKey(sourceTab.groupId, sessionHostId(sessionId)) !== workspaceKey();
    if (joins) {
      const targetGroupId = workspaceGroupId(workspaceKey());
      const destinationGroup = targetGroupId ? group(targetGroupId) : undefined;
      const sourceGroup = sourceTab.groupId ? group(sourceTab.groupId) : undefined;
      const sourceHost = resolveTabHostId(sessionId, sourceGroup);
      const targetHomeHost = homeWorkspaceHostId(workspaceKey());
      const allowedHost = targetHomeHost ? sourceHost === targetHomeHost : canJoinGroup(sourceHost, destinationGroup);
      if (!allowedHost) {
        if (commit) layoutMessage.set("Terminals from another host cannot join this group.");
        return false;
      }
    }
    let root = state.root;
    let focus = target.id;
    if (position === "center") {
      root = updateNode(root, target.id, () => ({ ...target, sessionId }));
      if (source) root = updateNode(root, source.id, () => ({ ...source, sessionId: target.sessionId }));
    } else {
      if (source) root = removePane(root, source.id)!;
      const added = source ?? { kind: "pane" as const, id: commit ? `pane-${nextLayoutId()}` : "pane-preview", sessionId };
      root = insertPane(root, target.id, added, position, commit ? `split-${nextLayoutId()}` : "split-preview");
      const min = minimum(root, paneMinimum(), token("gap-pane"));
      if (min.width > canvasSize().width || min.height > canvasSize().height) return false;
      focus = added.id;
    }
    if (commit) {
      batch(() => {
        if (joins) {
          const groupId = workspaceGroupId(workspaceKey());
          patchTab(sessionId, { groupId });
          forgetSession(sessionId);
        }
        if (!persistLayout({ root, focusedPaneId: focus, zoomed: false })) return;
        select(sessionId);
      });
    } else {
      dropPreview.set(geometry(root, { x: 0, y: 0, ...canvasSize() }, paneMinimum(), token("gap-pane")).frames.get(focus) ?? null);
    }
    return true;
  }

  const splitTabs = splitTabDrop({
    tab, group, layoutOf, canvasSize, paneMinimum, gap: () => token("gap-pane"),
    forgetSession, patchTab, patchGroup, setLayout, select,
    newIds: () => ({ pane: `pane-${nextLayoutId()}`, split: `split-${nextLayoutId()}` }),
    report: (message) => layoutMessage.set(message),
  });

  function beginPaneDrag(sessionId: string) {
    if (constrained()) return;
    if (tiling().zoomed) persistLayout({ ...tiling(), zoomed: false });
    paneDrag.set({
      sessionId,
      targetId: null,
      position: "center",
      allowed: false,
      joinsGroup: layoutKey(tab(sessionId)?.groupId, sessionHostId(sessionId)) !== workspaceKey(),
    });
  }

  function trackPaneDrag(pageX: number, pageY: number) {
    const drag = paneDrag();
    if (!drag) return;
    const x = pageX - canvasOrigin().x;
    const y = pageY - canvasOrigin().y;
    const target = [...projected()].find(([, r]) => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height);
    if (!target) {
      paneDrag.set({ ...drag, targetId: null, allowed: false });
      dropPreview.set(null);
      return;
    }
    const position = dropPosition(target[1], x, y);
    const allowed = dropLayout(drag.sessionId, target[0], position, false);
    if (!allowed) dropPreview.set(target[1]);
    paneDrag.set({ ...drag, targetId: target[0], position, allowed });
  }

  function finishPaneDrag() {
    const drag = paneDrag();
    const applied = !!drag?.targetId && drag.allowed && dropLayout(drag.sessionId, drag.targetId, drag.position);
    cancelPaneDrag();
    return applied;
  }

  function cancelPaneDrag() {
    paneDrag.set(null);
    dropPreview.set(null);
  }

  return {
    nextPane, persistLayout, pruneLayout, forgetSession, focusPane, canSplit, splitTerminal,
    layoutSessions, placeSplit, hidePane, focusDirection, resizeSplit, resizeDirection,
    toggleZoom, equalizeLayout, dropLayout, splitTabs, paneDrag, layoutMessage, resizing,
    canvasOrigin, dropPreview, beginPaneDrag, trackPaneDrag, finishPaneDrag, cancelPaneDrag,
  };
}
