import { computed, effect, keymap, Scroll, signal, Text, token, View, type Signal } from "nsh";
import { Button } from "nsh/base";
import { groupHostId, resolveTabHostId, sessionHostId } from "../../hosts";
import { createScrollTooltipHandler, dismissTooltipsOnScroll, Hint } from "../../shared/controls";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { WorkingIndicatorKind } from "../../shared/WorkingIndicator";
import type { Tab, Workspace } from "../state";
import type { SidebarPosition, TabDropAction } from "../workspace-snapshot";
import { createSidebarDrag } from "./drag";
import { createHostStatusMonitor, type HostRowItem, type HostStatusMonitor } from "./host-status";
import { HostSection } from "./HostSection";

export interface SidebarActions {
  newTerminal(): void;
  renameTab(id: string): void;
  newGroup(): void;
  closeGroup(id: string): void;
  search(): void;
  settings(): void;
  manageHosts?(): void;
  toggleSidebar(): void;
}

export function Sidebar(props: {
  workspace: Workspace;
  actions: SidebarActions;
  groupEditor: Signal<string | null>;
  position: SidebarPosition;
  expanded: () => boolean;
  indicator: () => WorkingIndicatorKind;
  tabDropAction: Signal<TabDropAction>;
  preview?: boolean;
  hostMonitor?: HostStatusMonitor;
  hostRefreshTick?: () => number;
  notify?: (level: "info" | "success" | "error", title: string, body: string) => void;
}) {
  const store = props.workspace;
  const actions = props.actions;
  const preview = props.preview ?? false;
  const hostMonitor = props.hostMonitor ?? createHostStatusMonitor({
    store,
    preview,
    refreshTick: props.hostRefreshTick,
    notify: props.notify,
  });
  const collapsedHosts = signal<ReadonlySet<string>>(new Set());

  function toggleHostCollapsed(hostId: string) {
    collapsedHosts.update((prev) => {
      const next = new Set(prev);
      if (next.has(hostId)) next.delete(hostId);
      else next.add(hostId);
      return next;
    });
  }

  const membersByGroup = computed(() => {
    const map = new Map<string | null, Tab[]>();
    for (const tab of store.tabs()) {
      const list = map.get(tab.groupId);
      if (list) list.push(tab);
      else map.set(tab.groupId, [tab]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => Number(b.pinned) - Number(a.pinned));
    }
    return map;
  });

  const members = (groupId: string | null) => membersByGroup().get(groupId) ?? [];

  const splitSessionsByGroup = computed(() => {
    const map = new Map<string | null, string[]>();
    const collect = (groupId: string | null) => {
      const ids = store.layoutSessions(groupId);
      if (ids.length < 2) return;
      map.set(groupId, ids.filter((id) => (store.tabStructural(id)?.groupId ?? null) === groupId));
    };
    collect(null);
    for (const group of store.groups()) collect(group.id);
    return map;
  });

  const splitSessions = (groupId: string | null) => splitSessionsByGroup().get(groupId) ?? [];

  const drag = createSidebarDrag({ store, tabDropAction: props.tabDropAction, members });
  effect(() => {
    props.position;
    collapsedHosts();
    drag.scheduleMeasure();
  });

  const hostSections = computed<HostRowItem[]>(() => {
    const rows = [...hostMonitor.rows()];
    const seen = new Set(rows.map((r) => r.id));
    const ensureFallback = (hostId: string) => {
      if (!hostId || seen.has(hostId)) return;
      seen.add(hostId);
      rows.push({
        id: hostId,
        label: hostId,
        kind: "ssh",
        icon: "hostServer",
        target: hostId,
        state: "disconnected",
        sessionCount: 0,
        daemonVersion: null,
        daemonPid: null,
        error: null,
        connectStage: null,
      });
    };
    for (const group of store.groups()) ensureFallback(groupHostId(group));
    for (const tab of store.tabs()) {
      if (tab.groupId == null) ensureFallback(sessionHostId(tab.id));
    }
    return rows;
  });

  const groupsByHost = computed(() => {
    const map = new Map<string, string[]>();
    for (const group of store.groups()) {
      const hid = groupHostId(group);
      const list = map.get(hid);
      if (list) list.push(group.id);
      else map.set(hid, [group.id]);
    }
    return map;
  });

  const ungroupedByHost = computed(() => {
    const splitSet = new Set(splitSessions(null));
    const splits = new Map<string, string[]>();
    for (const sid of splitSessions(null)) {
      const hid = sessionHostId(sid);
      const list = splits.get(hid);
      if (list) list.push(sid);
      else splits.set(hid, [sid]);
    }
    const pinned = new Map<string, string[]>();
    const unpinned = new Map<string, string[]>();
    for (const tab of members(null)) {
      if (splitSet.has(tab.id)) continue;
      const hid = sessionHostId(tab.id);
      const target = tab.pinned ? pinned : unpinned;
      const list = target.get(hid);
      if (list) list.push(tab.id);
      else target.set(hid, [tab.id]);
    }
    return { splits, pinned, unpinned };
  });

  const appendLineForHost = (hostId: string) => {
    const target = drag.drop();
    const draggingId = drag.dragging();
    if (!target || target.headerId || target.beforeId || target.groupId !== null || target.pinned || !draggingId) return false;
    const source = store.tabStructural(draggingId);
    if (!source) return false;
    const sourceHost = resolveTabHostId(draggingId, source.groupId ? store.group(source.groupId) : undefined);
    if (sourceHost !== hostId) return false;
    const peers = members(null).filter((t) => !t.pinned && t.id !== draggingId && sessionHostId(t.id) === hostId);
    return peers.length === 0;
  };

  return <View ref={(ref) => drag.setPanel(ref)} class="h-full">
    <If when={props.expanded()}>
      <View testID="sidebar-heading" class="h-(--height-toolbar) shrink-0 flex-row items-center justify-between pl-3 pr-2">
        <Type role="label">Sessions</Type>
        <View class="flex-row items-center gap-1">
          <If when={hostMonitor.hasRemote()}>
            <Type testID="sidebar-hosts-summary" role="caption"
              tone={hostMonitor.hasError() ? "destructive" : "subtle-foreground"}
              class="tabular-nums">
              {`${hostMonitor.connectedCount()}/${hostMonitor.rows().length}`}
            </Type>
          </If>
          <If when={!!actions.manageHosts}>
            <Button
              testID="sidebar-hosts-manage"
              accessibilityLabel="Manage SSH hosts"
              tooltip={<Hint>Manage SSH hosts</Hint>}
              onPress={() => actions.manageHosts?.()}
              class="h-5 w-5 items-center justify-center rounded-(--radius-control) hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring"
            >
              <Icon name="plus" size={11} color={token("subtle-foreground")} />
            </Button>
          </If>
        </View>
      </View>
    </If>

    <Scroll class="min-h-0 flex-1" classList={{ "pt-0.5": props.expanded() }} scrollbar={false}
      onWheel={dismissTooltipsOnScroll} onScroll={createScrollTooltipHandler()}>
      <Each of={hostSections()} key={(item) => item.id}>{(item, idx) =>
        <HostSection
          host={item}
          index={idx}
          collapsed={() => collapsedHosts().has(item().id)}
          onToggleCollapse={() => toggleHostCollapsed(item().id)}
          store={store}
          drag={drag}
          groupEditor={props.groupEditor}
          position={props.position}
          expanded={props.expanded}
          indicator={props.indicator}
          tabDropAction={props.tabDropAction}
          renameTab={actions.renameTab}
          closeGroup={actions.closeGroup}
          members={members}
          splitSessions={splitSessions}
          ungroupedSplitSessions={() => ungroupedByHost().splits.get(item().id) ?? []}
          ungroupedPinned={() => ungroupedByHost().pinned.get(item().id) ?? []}
          ungroupedUnpinned={() => ungroupedByHost().unpinned.get(item().id) ?? []}
          groups={() => groupsByHost().get(item().id) ?? []}
          appendLine={() => appendLineForHost(item().id)}
          monitor={hostMonitor}
          preview={preview}
          onManageHosts={actions.manageHosts}
        />
      }</Each>

      <Button testID="new-terminal" accessibilityLabel="New terminal" onPress={actions.newTerminal}
        class="my-2 h-(--height-tab) flex-row items-center gap-2 rounded-(--radius-tab) px-2 hover:bg-sidebar-accent focus-visible:ring-2 ring-sidebar-ring"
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
