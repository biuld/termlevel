import { effect, reduceMotion, keymap, Scroll, signal, Text, token, View, type GestureResponderEvent, type ViewRef, type Signal } from "nsh";
import { Button, Progress } from "nsh/base";
import { Icon } from "../shared/icons";
import type { WorkingIndicatorKind } from "../shared/WorkingIndicator";
import { Hint, IconButton } from "../shared/controls";
import { interfaceFont } from "../shared/fonts";
import type { Workspace } from "./state";
import { filesTabVisible, hiddenToolCount, ToolTabs, visibleGitTabs } from "./ToolTabs";
import { groupColor, groupLine, groupTint } from "../shared/theme";
import { GroupEditor } from "./GroupEditor";
import { Type } from "../shared/type";
import type { SidebarPosition, TabDropAction } from "./workspace-snapshot";
import { idleTerminalAgent, terminalStatusColor, TerminalStatusIcon } from "../shared/TerminalStatusIcon";
import { openSidebarTabMenu } from "./sidebar-tab-menu";

type DragSlot = { ref: ViewRef; kind: "tab" | "header" | "ungrouped"; id: string | null };
type SlotRect = { x: number; y: number; width: number; height: number };
type DropTarget = { groupId: string | null; pinned: boolean; beforeId: string | null; headerId: string | null; combineId: string | null };

export interface SidebarActions {
  newTerminal(): void;
  renameTab(id: string): void;
  newGroup(): void;
  closeGroup(id: string): void;
  search(): void;
  settings(): void;
  toggleSidebar(): void;
}

export function Sidebar(props: { workspace: Workspace; actions: SidebarActions; groupEditor: Signal<string | null>; position: SidebarPosition; expanded: () => boolean; indicator: () => WorkingIndicatorKind; tabDropAction: Signal<TabDropAction> }) {
  const store = props.workspace;
  const actions = props.actions;
  const members = (groupId: string | null) => store.tabs().filter((t) => t.groupId === groupId).sort((a, b) => Number(b.pinned) - Number(a.pinned));
  const splitSessions = (groupId: string | null) => {
    const ids = store.layoutSessions(groupId);
    if (ids.length < 2) return [];
    return ids.filter((id) => (store.tab(id)?.groupId ?? null) === groupId);
  };
  const dragging = signal<string | null>(null);
  const drop = signal<DropTarget | null>(null);
  const slots = signal(new Map<string, DragSlot>());
  const rects = signal(new Map<string, SlotRect>());
  const panel = signal<ViewRef | null>(null);
  const dragMoved = signal(false);
  const measureEpoch = signal({ n: 0 });
  effect(() => {
    props.position;
    requestAnimationFrame(scheduleMeasure);
  });

  const register = (key: string, slot: DragSlot | null) => {
    const map = slots();
    if (slot) map.set(key, slot);
    else map.delete(key);
    scheduleMeasure();
  };

  function scheduleMeasure() {
    const epoch = measureEpoch();
    const generation = ++epoch.n;
    const entries = [...slots().entries()];
    const root = panel();
    void (async () => {
      const next = new Map<string, SlotRect>();
      const frame = await root?.measure();
      if (frame) next.set("panel", { x: frame.pagePosition.x, y: frame.pagePosition.y, width: frame.bounds.size.width, height: frame.bounds.size.height });
      for (const [key, slot] of entries) {
        const measured = await slot.ref.measure();
        if (!measured) continue;
        next.set(key, { x: measured.pagePosition.x, y: measured.pagePosition.y, width: measured.bounds.size.width, height: measured.bounds.size.height });
      }
      if (generation === measureEpoch().n) rects.set(next);
    })();
  }

  function locate(pageX: number, pageY: number): DropTarget | null {
    const sourceId = dragging();
    const source = sourceId ? store.tab(sourceId) : undefined;
    const frame = rects().get("panel");
    if (!source || !frame) return null;
    if (pageX < frame.x - 8 || pageX > frame.x + frame.width + 8 || pageY < frame.y || pageY > frame.y + frame.height) return null;
    let best: { slot: DragSlot; y: number; height: number; distance: number; center: number } | null = null;
    for (const [key, slot] of slots()) {
      const rect = rects().get(key);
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

  function targetFor(sourceId: string, slot: DragSlot, pageY: number, top: number, height: number, onTab: boolean): DropTarget | null {
    const source = store.tab(sourceId);
    if (!source) return null;
    if (slot.kind === "header" && slot.id) {
      const peers = members(slot.id).filter((t) => t.id !== sourceId && t.pinned === source.pinned);
      return { groupId: slot.id, pinned: source.pinned, beforeId: peers[0]?.id ?? null, headerId: slot.id, combineId: null };
    }
    if (slot.kind === "ungrouped") {
      const peers = members(null).filter((t) => t.id !== sourceId && t.pinned === source.pinned);
      return { groupId: null, pinned: source.pinned, beforeId: peers[0]?.id ?? null, headerId: null, combineId: null };
    }
    const target = slot.id ? store.tab(slot.id) : undefined;
    if (!target || target.id === sourceId) return null;
    const sameSection = source.groupId === target.groupId && source.pinned === target.pinned;
    const upper = pageY < top + height / 2;
    const middle = onTab && pageY >= top + height * 0.25 && pageY <= top + height * 0.75;
    if (middle && props.tabDropAction() === "split") {
      return { groupId: target.groupId, pinned: source.pinned, beforeId: null, headerId: null, combineId: target.id };
    }
    if (middle && (source.groupId !== target.groupId || !target.groupId)) {
      if (target.groupId) {
        const peers = store.tabs().filter((t) => t.groupId === target.groupId && t.pinned === source.pinned && t.id !== sourceId);
        const index = peers.findIndex((t) => t.id === target.id);
        return { groupId: target.groupId, pinned: source.pinned, beforeId: index < 0 ? null : upper ? target.id : peers[index + 1]?.id ?? null, headerId: null, combineId: target.id };
      }
      return { groupId: null, pinned: source.pinned, beforeId: upper ? target.id : null, headerId: null, combineId: target.id };
    }
    if (!sameSection) return null;
    const peers = store.tabs().filter((t) => t.groupId === target.groupId && t.pinned === target.pinned);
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
    if (store.finishPaneDrag()) { requestAnimationFrame(() => dragMoved.set(false)); return; }
    if (target?.combineId && props.tabDropAction() === "split") store.splitTabs(id, target.combineId, true);
    else if (target?.combineId && !target.groupId) store.combineTabs(id, target.combineId, target.beforeId === target.combineId);
    else if (target) {
      store.placeTab(id, { groupId: target.groupId, pinned: target.pinned, beforeId: target.beforeId });
    }
    requestAnimationFrame(() => dragMoved.set(false));
  }

  function releaseDrag() {
    store.cancelPaneDrag();
    dragMoved.set(true);
    dragging.set(null);
    drop.set(null);
    requestAnimationFrame(() => dragMoved.set(false));
  }

  function SplitCard(card: { groupId: string | null }) {
    const ids = () => {
      const all = splitSessions(card.groupId);
      if (!props.expanded()) {
        const active = all.find((id) => id === store.activeId());
        return active ? [active] : [];
      }
      return all;
    };
    const open = () => ids().includes(store.activeId() ?? "");
    return <View testID={card.groupId ? `split-unit-${card.groupId}` : "split-unit"}
      accessibilityLabel={`Split, ${splitSessions(card.groupId).length} terminals`}
      class="my-1 rounded-(--radius-panel) border"
      classList={{ "mx-1 p-0.5": props.expanded(), "mx-0.5": !props.expanded() }}
      style={{ borderColor: token(open() ? "ring" : "border") }}>
      <Each of={ids()}>{(id) => <TabRow id={id()} />}</Each>
    </View>;
  }

  function TabRow(row: { id: string }) {
    const id = row.id;
    const tab = () => store.tab(id);
    const active = () => store.activeId() === id && !store.canvasBlocked();
    const shownInLayout = () => store.activeId() !== id && !!store.frameForSession(id);
    const layoutLabel = () => store.workspaceKey() ? "Shown in this group's layout" : "Shown in the layout";
    const combining = () => drop()?.combineId === id && dragging() !== id;
    const lineBefore = () => drop()?.combineId == null && drop()?.headerId == null && drop()?.beforeId === id && dragging() !== id;
    const lineAfter = () => {
      const target = drop();
      const current = tab();
      if (!target || target.combineId || target.headerId || target.beforeId || !current || dragging() === id) return false;
      if (current.groupId !== target.groupId || current.pinned !== target.pinned) return false;
      const peers = store.tabs().filter((item) => item.groupId === current.groupId && item.pinned === current.pinned && item.id !== dragging());
      return peers[peers.length - 1]?.id === id;
    };
    const grouped = () => tab()?.groupId != null && props.expanded();
    const tabGroupColor = () => {
      const groupId = tab()?.groupId;
      return groupId ? store.group(groupId)?.color ?? "purple" : undefined;
    };
    const status = () => tab()?.status;
    const progress = () => status()?.progress;
    const lineIndeterminate = () => progress()?.indeterminate ?? false;
    const animateLine = () => !!progress()?.animate && !reduceMotion();
    const agent = () => idleTerminalAgent(status());
    const summary = () => [tab()?.title ?? "Terminal", agent() ? "Idle" : status()?.label, progress()?.label].filter(Boolean).join(", ");
    const iconName = () => {
      const name = tab()?.iconName;
      return name && name !== tab()?.title ? name : undefined;
    };
    const contextLabel = () => {
      const context = tab()?.context;
      if (!context) return undefined;
      const where = context.hostname ?? context.container ?? context.vm;
      return [context.kind || "context", context.user, where, context.comm].filter(Boolean).join(" ");
    };
    const vars = () => {
      const values = tab()?.userVars ?? [];
      return values.length ? values.slice(0, 3).map((item) => `${item.name}=${item.value}`).join(" ") : undefined;
    };
    const command = () => {
      const value = tab()?.lastCommand;
      if (!value) return undefined;
      const exit = tab()?.lastExitCode;
      const text = value.length > 80 ? `${value.slice(0, 79)}…` : value;
      return `$ ${text}${exit != null ? ` (exit ${exit})` : ""}`;
    };
    const detail = () => [iconName(), contextLabel(), tab()?.comment, vars(), command(), agent()?.name ?? status()?.app, status()?.detail,
      status()?.pendingCount ? `${status()!.pendingCount} more need attention` : ""].filter(Boolean).join(" · ");
    const tabLabel = () => [summary(), detail(), tab()?.bell ? "terminal bell" : ""].filter(Boolean).join(", ");
    const lineColor = () => progress()?.state === "error" ? token("destructive")
      : progress()?.state === "pause" ? token("subtle-foreground") : terminalStatusColor("working", tabGroupColor());
    const progressLine = (compact: boolean) => (
      <If when={!!progress()}>
        <View class={compact ? "mt-0.5 h-0.5 w-3" : "mt-0.5 h-0.5 w-full"}
          style={{ pointerEvents: "none" }} testID={`tab-progress-${id}`}>
          <If when={progress()?.percent != null || lineIndeterminate()}>
            <Progress value={progress()?.percent ?? undefined} indeterminate={lineIndeterminate()}
              accessibilityLabel={progress()?.label}
              class="h-full w-full"
              trackClass="h-full w-full overflow-hidden rounded-full bg-sidebar-border/50"
              indicatorClass={`h-full rounded-full ${lineIndeterminate() ? "w-1/3" : ""}`}
              indicatorStyle={{ backgroundColor: lineColor(), ...(animateLine()
                ? { animationName: "pulse", animationDuration: "1.2s", animationIterationCount: "infinite" } : {}) }} />
          </If>
          <If when={progress()?.percent == null && !lineIndeterminate()}>
            <View accessibilityLabel={progress()?.label}
              class={`h-full w-full overflow-hidden rounded-full ${progress()?.state === "error" ? "bg-destructive/30" : "bg-sidebar-border/50"}`} />
          </If>
        </View>
      </If>
    );
    return <View testID={`tab-row-${id}`}
      ref={(ref) => register(`tab:${id}`, ref ? { ref, kind: "tab", id } : null)}
      class="group relative my-0.5 h-(--height-tab) flex-row items-center rounded-(--radius-tab) hover:bg-tab-hover"
      classList={{ "mx-1": props.expanded() && !grouped(), "w-(--height-tab) self-center": !props.expanded(), "bg-tab-selected hover:bg-tab-selected": active(), "bg-sidebar-accent": combining() }}
      style={{ opacity: dragging() === id ? 0.45 : 1 }}
      onContextMenu={(e) => { void openSidebarTabMenu(store, id, () => actions.renameTab(id), e.pagePosition); }}
      panActivation={{ activeOffsetY: 8, activeOffsetX: 8 }}
      onResponderGrant={() => {
        dragging.set(id);
        store.beginPaneDrag(id);
        drop.set(null);
      }}
      onResponderMove={(event) => track(id, event)}
      onTouchMove={(event) => { if (dragging() === id) track(id, event); }}
      onTouchEnd={() => finish(id)}
      onResponderRelease={() => finish(id)}
      onResponderTerminate={() => releaseDrag()}
      onPanEnd={(event) => { if (event.cancelled) releaseDrag(); else finish(id); }}>
      <If when={combining()}>
        <View testID={`drop-tab-${id}`} accessibilityLabel={props.tabDropAction() === "split" ? (store.splitTabs(dragging() ?? "", id) ? "Split with terminal" : "Cannot split terminal") : "Group with terminal"}
          class="absolute inset-0 items-end justify-center rounded-(--radius-tab) border"
          style={{ pointerEvents: "none", borderColor: token(props.tabDropAction() === "split" && !store.splitTabs(dragging() ?? "", id) ? "destructive" : "ring") }}>
          <View class="rounded-(--radius-control) bg-popover px-1">
            <Type role="caption">{props.tabDropAction() === "split" ? (store.splitTabs(dragging() ?? "", id) ? "Split" : "Unavailable") : "Group"}</Type>
          </View>
        </View>
      </If>
      <If when={lineBefore()}>
        <View testID="drop-line" accessibilityLabel="Insert terminal" class="absolute left-1 right-1 h-0.5 bg-primary" style={{ top: -1, pointerEvents: "none" }} />
      </If>
      <If when={lineAfter()}>
        <View testID="drop-line" accessibilityLabel="Insert terminal" class="absolute left-1 right-1 h-0.5 bg-primary" style={{ bottom: -1, pointerEvents: "none" }} />
      </If>
      <Button testID={`tab-${id}`} role="tab" selected={active()}
        accessibilityLabel={tabLabel()} onPress={() => store.select(id)}
        tooltip={<View class="max-w-80"><Hint lines={2}>{[
          shownInLayout() ? `${summary()} · ${layoutLabel()}` : summary(), detail(),
        ].filter(Boolean).join("\n")}</Hint></View>}
        class="h-full min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius-tab) focus-visible:ring-2 ring-sidebar-ring"
        style={{ justifyContent: props.expanded() ? "flex-start" : "center", paddingHorizontal: props.expanded() ? 7 : 0 }}>
        <View class="flex-col items-center">
          <TerminalStatusIcon testID={`tab-status-${id}`} status={status()} group={tabGroupColor()}
            size={token("size-sidebar-icon")}
            pinned={tab()?.pinned} active={active()} indicator={props.indicator()} />
          <If when={shownInLayout()}>
            <View accessibilityLabel={layoutLabel()} class="absolute -right-2 top-0 h-1.5 w-1.5 rounded-full bg-icon"
              style={{ pointerEvents: "none" }} />
          </If>
          <If when={!props.expanded()}>{progressLine(true)}</If>
        </View>
        <If when={props.expanded()}>
          <View class="min-w-0 flex-1 flex-col justify-center">
            <Text class="min-w-0 text-(length:--text-body)"
              style={{ numberOfLines: 1, color: token(active() ? "tab-selected-foreground" : "sidebar-foreground") }}>{tab()?.title}</Text>
            {progressLine(false)}
          </View>
        </If>
      </Button>
      <If when={tab()?.bell}>
        <View accessibilityLabel="Terminal bell" class="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary" style={{ pointerEvents: "none" }} />
      </If>
      <If when={props.expanded()}>
        <View class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" style={{ opacity: active() ? 1 : undefined }}>
          <IconButton icon="close" label={`Close ${tab()?.title}`} testID={`close-${id}`} onPress={() => store.closeTab(id)} />
        </View>
      </If>
    </View>;
  }

  function GroupRow(row: { id: string }) {
    const id = row.id;
    const group = () => store.group(id);
    const title = () => store.groupTitle(id);
    const isEmpty = () => members(id).length === 0 && !store.gitViews()[id]?.open.length && !store.files()[id]?.open;
    function activateGroup() {
      if (dragMoved() || dragging()) return;
      if (isEmpty()) store.selectGroup(id);
      else store.patchGroup(id, { collapsed: !group()?.collapsed });
    }
    const anchor = signal<ViewRef | null>(null);
    const badgeHovered = signal(false);
    const badgeCorners = () => ({
      borderRadius: props.expanded() ? token("radius-group-title") : token("height-group-title") / 2,
      borderBottomLeftRadius: token("radius-group-corner"),
    });
    let badgeSize = { width: 0, height: 0 };
    let badgePressStartedInside = true;
    let trigger: ViewRef | undefined;
    // NSH's native hit bounds are rectangular even when the view has rounded corners.
    function insideBadge({ x, y }: { x: number; y: number }) {
      const { width, height } = badgeSize;
      if (x < 0 || y < 0 || x >= width || y >= height) return false;
      const left = x < width / 2;
      const top = y < height / 2;
      const corners = badgeCorners();
      const radius = Math.min(width / 2, height / 2, left && !top ? corners.borderBottomLeftRadius : corners.borderRadius);
      const dx = Math.max(0, radius - (left ? x : width - x));
      const dy = Math.max(0, radius - (top ? y : height - y));
      return dx * dx + dy * dy <= radius * radius;
    }
    const close = (restoreFocus = false) => {
      props.groupEditor.set(null);
      if (restoreFocus) trigger?.focus();
    };
    const visibleGit = () => visibleGitTabs(store, id, props.expanded());
    const visibleFiles = () => filesTabVisible(store, id, props.expanded());
    const shownSplit = () => {
      const all = splitSessions(id);
      if (all.length < 2) return [];
      if (store.group(id)?.collapsed && props.expanded()) return [];
      if (!props.expanded()) return !store.canvasBlocked() && all.includes(store.activeId() ?? "") ? [store.activeId()!] : [];
      return all;
    };
    const visibleMembers = () => members(id).filter((tab) => !splitSessions(id).includes(tab.id) && (!store.group(id)?.collapsed || (!props.expanded() && !store.canvasBlocked() && tab.id === store.activeId())));
    const hiddenCount = () => members(id).filter((tab) => !visibleMembers().some((item) => item.id === tab.id) && !shownSplit().includes(tab.id)).length
      + hiddenToolCount(store, id, props.expanded());
    return <View class="relative mb-2"
        classList={{ "mx-1 py-0.5": props.expanded() }}>
        <If when={!props.expanded()}>
          <View class="absolute w-px rounded-sm" style={{ left: 2, top: 2, bottom: 2, backgroundColor: groupLine(store.group(id)?.color) }} />
        </If>
        <View ref={(ref) => { anchor.set(ref); register(`header:${id}`, ref ? { ref, kind: "header", id } : null); }}
          testID={store.workspaceKey() === id ? `group-workspace-${id}` : undefined}
          class="relative h-(--height-tab) flex-row items-center rounded-(--radius-control)"
          classList={{ "justify-start px-(--inset-group-title)": props.expanded(), "mx-2 justify-center": !props.expanded(), "bg-sidebar-accent": drop()?.headerId === id }}
          style={{ marginVertical: props.expanded() ? 0 : 2 }}>
          <If when={drop()?.headerId === id}>
            <View testID={`drop-group-${id}`} class="absolute inset-0 rounded-(--radius-control) border border-primary" style={{ pointerEvents: "none" }} />
          </If>
          <View ref={(ref) => { trigger = ref; }} testID={`group-${id}`} role="button"
            accessibilityLabel={`${title()}${store.workspaceKey() === id ? ", current workspace" : ""}`}
            accessibilityState={{ expanded: isEmpty() ? undefined : !group()?.collapsed }}
            captureKeys={["enter", "space"]}
            onKeyDown={(event) => {
              if (event.defaultPrevented && !event.repeat && (event.key === "Enter" || event.key === " ")) activateGroup();
            }}
            onLayout={({ bounds }) => { badgeSize = bounds.size; }}
            onPressDown={(event) => { badgePressStartedInside = !event?.position || insideBadge(event.position); }}
            onPress={(event) => {
              if (event?.position && (!badgePressStartedInside || !insideBadge(event.position))) return;
              if (event?.position) trigger?.focus();
              activateGroup();
            }}
            onContextMenu={(event) => { if (!event.pointerType || insideBadge(event.position)) props.groupEditor.set(id); }}
            onMouseEnter={(event) => badgeHovered.set(insideBadge(event.position))}
            onMouseMove={(event) => badgeHovered.set(insideBadge(event.position))}
            onMouseLeave={() => badgeHovered.set(false)}
            class="relative h-(--height-group-title) min-w-0 shrink flex-row items-center justify-center focus-visible:ring-2 ring-sidebar-ring"
            classList={{ "px-(--padding-group-title)": props.expanded(), "w-(--height-group-title)": !props.expanded() }}
            style={{ ...badgeCorners(), backgroundColor: groupColor(group()?.color) }}
            tooltip={badgeHovered() ? <Hint>{`${title()} · ${group()?.cwd ?? ""} · ${members(id).length} terminals`}</Hint> : undefined}>
            <View testID={`group-hover-${id}`} class="absolute inset-0 bg-group-hover-overlay"
              style={{ ...badgeCorners(), opacity: badgeHovered() ? 1 : 0, pointerEvents: "none" }} />
            <Text class="min-w-0 shrink text-(length:--text-body) text-group-title-foreground"
              classList={{ "font-medium": props.expanded(), "font-semibold": !props.expanded() }}
              style={{ fontFamily: interfaceFont(), lineHeight: token("leading-body"), numberOfLines: 1, textOverflow: "ellipsis", pointerEvents: "none" }}>
              {props.expanded() ? title() : Array.from(title())[0]}
            </Text>
          </View>
          <If when={props.groupEditor() === id && anchor() !== null}>
            <GroupEditor id={id} anchor={anchor()!} placement={props.position === "left" ? "right" : "left"}
              workspace={store} close={close} deleteGroup={() => actions.closeGroup(id)} />
          </If>
        </View>
        <If when={shownSplit().length > 0 || visibleMembers().length > 0 || visibleGit().length > 0 || visibleFiles()}>
          <View style={{ marginLeft: props.expanded() ? 10 : 0, paddingLeft: props.expanded() ? token("gap-group-guide") : 4, paddingRight: props.expanded() ? 0 : 4, borderLeftWidth: props.expanded() ? 1 : 0, borderColor: groupLine(store.group(id)?.color) }}>
            <ToolTabs store={store} id={id} expanded={props.expanded()} />
            <If when={shownSplit().length > 0}><SplitCard groupId={id} /></If>
            <Each of={visibleMembers().map((t) => t.id)}>{(tabId) => <TabRow id={tabId()} />}</Each>
          </View>
        </If>
        <If when={!props.expanded() && hiddenCount() > 0}>
          <Button testID={`group-hidden-${id}`} accessibilityLabel={`Show ${hiddenCount()} hidden tabs in ${store.groupTitle(id)}`}
            onPress={() => store.patchGroup(id, { collapsed: false })}
            class="mx-2 my-0.5 h-(--height-tab) items-center justify-center rounded-(--radius-tab) focus-visible:ring-2 ring-sidebar-ring">
            <View class="size-(--size-sidebar-count-badge) items-center justify-center rounded-full"
              style={{ backgroundColor: groupTint(store.group(id)?.color) }}>
              <Text class="text-(length:--text-label) font-medium text-group-count-foreground"
                style={{ fontFamily: interfaceFont(), lineHeight: token("leading-label"), numberOfLines: 1 }}>
                {hiddenCount() > 99 ? "99+" : `+${hiddenCount()}`}
              </Text>
            </View>
          </Button>
        </If>
      </View>;
  }

  const appendLine = (groupId: string | null, pinned: boolean) => {
    const target = drop();
    if (!target || target.headerId || target.beforeId || target.groupId !== groupId || target.pinned !== pinned || !dragging()) return false;
    const peers = store.tabs().filter((t) => t.groupId === groupId && t.pinned === pinned && t.id !== dragging());
    return peers.length === 0;
  };

  return <View ref={(ref) => panel.set(ref)} class="h-full">
    <If when={props.expanded()}>
      <View testID="sidebar-heading" class="h-(--height-toolbar) shrink-0 flex-row items-center px-3">
        <Type role="label">Sessions</Type>
      </View>
    </If>

    <Scroll class="min-h-0 flex-1" classList={{ "pt-1.5": props.expanded() }} scrollbar={false}>
      <View testID="ungrouped-section" class="mb-2 pb-2" classList={{ "border-b border-sidebar-border": props.expanded() }}>
      <View class="relative justify-center" classList={{ "h-(--height-toolbar) border-b border-sidebar-border": !props.expanded() }}>
      <If when={store.workspaceKey() === ""}><View testID="ungrouped-active" class="absolute left-1 w-0.5 rounded-full bg-primary" classList={{ "bottom-1 top-1": props.expanded(), "bottom-2.5 top-2.5": !props.expanded() }} style={{ pointerEvents: "none" }} /></If>
      <Button testID="workspace-ungrouped" accessibilityLabel="Open Ungrouped workspace" onPress={store.selectUngrouped}
        tooltip={<Hint>Ungrouped</Hint>}
        class="h-(--height-tab) flex-row items-center gap-2 rounded-(--radius-control) hover:bg-sidebar-accent focus-visible:ring-2 ring-sidebar-ring"
        classList={{ "mx-1": props.expanded(), "w-(--height-tab) self-center": !props.expanded() }}
        style={{ justifyContent: props.expanded() ? "flex-start" : "center", paddingHorizontal: props.expanded() ? 9 : 0 }}>
        <Icon name="ungrouped" size={token("size-sidebar-icon")} color={token(store.workspaceKey() === "" ? "icon-active" : "icon")} />
        <If when={props.expanded()}><Type role="label" tone={store.workspaceKey() === "" ? "foreground" : "muted-foreground"} class="min-w-0 flex-1">UNGROUPED</Type></If>
      </Button>
      </View>
      <If when={splitSessions(null).length >= 2 && props.expanded()}><SplitCard groupId={null} /></If>
      <If when={splitSessions(null).length >= 2 && !props.expanded() && splitSessions(null).includes(store.activeId() ?? "")}>
        <SplitCard groupId={null} />
      </If>
      <Each of={store.tabs().filter((t) => t.groupId === null && t.pinned && !splitSessions(null).includes(t.id)).map((t) => t.id)}>{(id) => <TabRow id={id()} />}</Each>
      <View ref={(ref) => register("ungrouped", ref ? { ref, kind: "ungrouped", id: null } : null)}
        testID="ungrouped-drop" class="mx-2 h-1" />
      <Each of={members(null).filter((t) => !t.pinned && !splitSessions(null).includes(t.id)).map((t) => t.id)}>{(id) => <TabRow id={id()} />}</Each>
      <If when={appendLine(null, false)}>
        <View testID="drop-line" accessibilityLabel="Insert terminal" class="mx-3 h-0.5 bg-primary" />
      </If>
      </View>

      <Each of={store.groups().map((g) => g.id)}>{(id) => <GroupRow id={id()} />}</Each>

      <Button testID="new-terminal" accessibilityLabel="New terminal" onPress={actions.newTerminal}
        class="mb-2 h-(--height-tab) flex-row items-center gap-2 rounded-(--radius-tab) px-2 hover:bg-sidebar-accent focus-visible:ring-2 ring-sidebar-ring"
        classList={{ "mx-1": props.expanded(), "w-(--height-tab) self-center": !props.expanded() }}
        style={{ justifyContent: props.expanded() ? "flex-start" : "center", paddingHorizontal: props.expanded() ? 8 : 0 }}>
        <Icon name="plus" size={token("size-sidebar-icon")} />
        <If when={props.expanded()}>
          <Text class="flex-1 text-(length:--text-label) text-muted-foreground">New terminal</Text>
          <Text class="text-(length:--text-caption) text-subtle-foreground">{keymap.label("mod+t")}</Text>
        </If>
      </Button>
    </Scroll>
  </View>;
}
