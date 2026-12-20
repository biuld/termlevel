import { computed, effect, keymap, Scroll, signal, Text, token, untracked, View, type Signal } from "nsh";
import { Button } from "nsh/base";
import { groupHostId, resolveTabHostId, sessionHostId, workspaceGroupId } from "../../hosts";
import type { GitTransport } from "../../git/git-types";
import { createScrollTooltipHandler, dismissTooltipsOnScroll } from "../../shared/controls";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { WorkingIndicatorKind } from "../../shared/WorkingIndicator";
import type { Tab, Workspace } from "../state";
import type { SidebarPosition, TabDropAction } from "../workspace-snapshot";
import { createSidebarDrag } from "./drag";
import { GroupRow } from "./GroupRow";
import { createHostStatusMonitor, type HostRowItem, type HostStatusMonitor } from "./host-status";
import { HomeGroupRow } from "./HomeGroupRow";
import { HostsFooter } from "./HostsFooter";
import { SidebarPetStage } from "./PetStage";

export interface SidebarActions {
  newTerminal(): void;
  renameTab(id: string): void;
  newGroup(): void;
  closeGroup(id: string): void;
  search(): void;
  settings(): void;
  manageHosts?(): void;
  portForwards?(hostId: string): void;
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
  git?: GitTransport;
  hostMonitor?: HostStatusMonitor;
  selectedHostId?: Signal<string>;
  hostRefreshTick?: () => number;
  showPet?: () => boolean;
  petId?: Signal<string | null>;
  petHeight?: Signal<number>;
  onDisablePet?: () => void;
  petRefreshTick?: () => number;
  activeForwardsForHost?: (hostId: string) => number;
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
  const selectedHostId = props.selectedHostId ?? signal<string>(hostMonitor.activeHostId());
  const lastTabByHost = new Map<string, string>();

  const hostRows = computed<HostRowItem[]>(() => {
    const rows = [...hostMonitor.rows()];
    const seen = new Set(rows.map((r) => r.id));
    const ensureFallback = (hostId: string) => {
      if (!hostId || seen.has(hostId)) return;
      seen.add(hostId);
      rows.push({
        id: hostId,
        label: hostId,
        kind: "remote",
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

  // Follow external focus/workspace changes (e.g. Search Everywhere, Notifications, restore, new group).
  let prevContextKey = "";
  effect(() => {
    const activeId = store.activeId();
    const wsKey = store.workspaceKey();
    const activeHost = hostMonitor.activeHostId();
    if (activeId) lastTabByHost.set(activeHost, activeId);
    const contextKey = `${activeId ?? ""}|${wsKey}|${activeHost}`;
    if (contextKey !== prevContextKey) {
      prevContextKey = contextKey;
      if (untracked(selectedHostId) !== activeHost) {
        selectedHostId.set(activeHost);
      }
    }
  });

  // Fall back to local if the selected host is removed and has no open groups/tabs.
  effect(() => {
    const rows = hostRows();
    const current = untracked(selectedHostId);
    if (!rows.some((r) => r.id === current)) {
      selectedHostId.set("local");
    }
  });

  const selectedHost = computed<HostRowItem>(() => {
    const rows = hostRows();
    const id = selectedHostId();
    return rows.find((r) => r.id === id) ?? rows[0]!;
  });

  function tabHost(tab: Tab): string {
    return resolveTabHostId(tab.id, tab.groupId ? store.group(tab.groupId) : undefined);
  }

  function selectHost(hostId: string) {
    const currentActiveId = untracked(() => store.activeId());
    if (currentActiveId) {
      lastTabByHost.set(untracked(() => hostMonitor.activeHostId()), currentActiveId);
    }
    selectedHostId.set(hostId);
    const tabsOnHost = untracked(() => store.tabs()).filter((tab) => tabHost(tab) === hostId);
    const remembered = lastTabByHost.get(hostId);
    if (remembered && tabsOnHost.some((tab) => tab.id === remembered)) {
      store.select(remembered);
      return;
    }
    if (tabsOnHost.length > 0) {
      store.select(tabsOnHost[0]!.id);
      return;
    }
    const firstGroup = untracked(() => store.groups()).find((group) => groupHostId(group) === hostId);
    if (firstGroup) {
      store.selectGroup(firstGroup.id);
      return;
    }
    store.selectUngrouped(hostId);
  }

  function newTerminalInHome(hostId: string) {
    selectedHostId.set(hostId);
    store.addTab(null, true, "~", hostId === "local" ? undefined : hostId);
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
    selectedHostId();
    drag.scheduleMeasure();
  });

  const visibleGroups = computed(() => {
    const hid = selectedHost().id;
    return store.groups().filter((g) => groupHostId(g) === hid).map((g) => g.id);
  });

  const ungroupedSplits = computed(() => {
    const hid = selectedHost().id;
    const ids = store.layoutSessions(null, hid);
    if (ids.length < 2) return [];
    return ids.filter((sid) => (store.tabStructural(sid)?.groupId ?? null) === null && sessionHostId(sid) === hid);
  });
  const ungroupedSplitSet = computed(() => new Set(ungroupedSplits()));
  const ungroupedPinned = computed(() => {
    const hid = selectedHost().id;
    return members(null)
      .filter((t) => t.pinned && !ungroupedSplitSet().has(t.id) && sessionHostId(t.id) === hid)
      .map((t) => t.id);
  });
  const ungroupedUnpinned = computed(() => {
    const hid = selectedHost().id;
    return members(null)
      .filter((t) => !t.pinned && !ungroupedSplitSet().has(t.id) && sessionHostId(t.id) === hid)
      .map((t) => t.id);
  });

  const hasUngroupedTabs = () =>
    ungroupedSplits().length >= 2 || ungroupedPinned().length > 0 || ungroupedUnpinned().length > 0;

  const appendLine = () => {
    const target = drag.drop();
    const draggingId = drag.dragging();
    if (!target || target.headerId || target.beforeId || target.groupId !== null || target.pinned || !draggingId) return false;
    const hid = selectedHost().id;
    const source = store.tabStructural(draggingId);
    if (!source) return false;
    const sourceHost = resolveTabHostId(draggingId, source.groupId ? store.group(source.groupId) : undefined);
    if (sourceHost !== hid) return false;
    const peers = members(null).filter((t) => !t.pinned && t.id !== draggingId && sessionHostId(t.id) === hid);
    return peers.length === 0;
  };

  const canNewTerminal = () => {
    const host = selectedHost();
    if (host.kind === "local") return true;
    return host.state === "connected";
  };

  function handleNewTerminal() {
    const host = selectedHost();
    if (host.kind === "local") {
      if (hostMonitor.activeHostId() === "local") {
        actions.newTerminal();
      } else {
        store.addTab(null, true, "~");
      }
      return;
    }
    if (host.state !== "connected") return;
    const gid = workspaceGroupId(store.workspaceKey());
    if (gid && groupHostId(store.group(gid)) === host.id) {
      actions.newTerminal();
    } else {
      store.addTab(null, true, "~", host.id);
    }
  }

  const isEmptyRemoteHost = () =>
    selectedHost().kind !== "local" && !hasUngroupedTabs() && visibleGroups().length === 0;

  const scrollViewportHeight = signal(0);
  const scrollContentHeight = signal(0);
  const scrollOffsetY = signal(0);
  const scrollTooltipHandler = createScrollTooltipHandler();
  const hasContentBehindPet = computed(() => {
    const viewport = scrollViewportHeight();
    const content = scrollContentHeight();
    if (viewport <= 0 || content <= viewport + 1) return false;
    const maxScroll = Math.max(0, content - viewport);
    const effectiveOffset = Math.max(0, Math.min(scrollOffsetY(), maxScroll));
    return content - (effectiveOffset + viewport) > 1;
  });

  return <View ref={(ref) => drag.setPanel(ref)} class="h-full overflow-hidden rounded-(--radius-panel)">
    <If when={props.expanded()}>
      <View testID="sidebar-heading" class="h-(--height-toolbar) shrink-0 flex-row items-center px-3">
        <Type role="label">Sessions</Type>
      </View>
      <View class="mx-3 mb-1 h-px shrink-0 bg-sidebar-border/45" />
    </If>
    <If when={!props.expanded()}>
      <View class="h-1.5 shrink-0" />
    </If>

    <Scroll class="min-h-0 flex-1" scrollbar={false} fadingEdgeLength={14}
      onLayout={({ bounds }) => scrollViewportHeight.set(bounds.size.height)}
      onWheel={dismissTooltipsOnScroll}
      onScroll={(event) => {
        scrollOffsetY.set(event.offset.y);
        if (event.size.height > 0) scrollViewportHeight.set(event.size.height);
        if (event.contentSize.height > 0) scrollContentHeight.set(event.contentSize.height);
        scrollTooltipHandler(event);
      }}
      onScrollEnd={({ offset }) => scrollOffsetY.set(offset.y)}>
      <View class="flex-col" onLayout={({ bounds }) => scrollContentHeight.set(bounds.size.height)}>
        <HomeGroupRow
          host={selectedHost}
          store={store}
          drag={drag}
          expanded={props.expanded}
          indicator={props.indicator}
          tabDropAction={props.tabDropAction}
          renameTab={actions.renameTab}
          members={members}
          splitSessions={ungroupedSplits}
          pinnedIds={ungroupedPinned}
          unpinnedIds={ungroupedUnpinned}
          appendLine={appendLine}
          monitor={hostMonitor}
        />

        <Each of={visibleGroups()}>{(id) =>
          <GroupRow id={id()} store={store} drag={drag} groupEditor={props.groupEditor}
            position={props.position} expanded={props.expanded} indicator={props.indicator}
            tabDropAction={props.tabDropAction} renameTab={actions.renameTab}
            closeGroup={actions.closeGroup} members={members} splitSessions={splitSessions}
            hostMonitor={hostMonitor} preview={preview} git={props.git} notify={props.notify} />
        }</Each>

        <If when={props.expanded() && isEmptyRemoteHost()}>
          <View testID={`sidebar-host-empty-${selectedHost().id}`} class="mx-2 my-2 gap-1.5 rounded-(--radius-control) px-2 py-2">
            <Type role="caption" tone="subtle-foreground">
              {`No groups on ${selectedHost().label}.`}
            </Type>
            <View class="flex-row items-center gap-1.5">
              <If when={!preview && (selectedHost().state === "disconnected" || selectedHost().state === "error")}>
                <Button
                  testID={`sidebar-empty-connect-${selectedHost().id}`}
                  onPress={() => { void hostMonitor.connectHost(selectedHost()); }}
                  class="h-6 items-center justify-center rounded-(--radius-control) border border-sidebar-border px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring"
                >
                  <Type role="caption" tone="foreground">
                    {selectedHost().state === "error" ? "Reconnect" : "Connect"}
                  </Type>
                </Button>
              </If>
              <Button
                testID={`sidebar-empty-new-group-${selectedHost().id}`}
                onPress={actions.newGroup}
                class="h-6 items-center justify-center rounded-(--radius-control) border border-sidebar-border px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring"
              >
                <Type role="caption" tone="foreground">New group</Type>
              </Button>
            </View>
          </View>
        </If>

        <Button testID="new-terminal" accessibilityLabel="New terminal"
          disabled={!canNewTerminal()}
          onPress={handleNewTerminal}
          class="mb-2 h-(--height-tab) flex-row items-center gap-2 rounded-(--radius-tab) px-2 hover:bg-sidebar-accent focus-visible:ring-2 ring-sidebar-ring"
          classList={{ "mx-1": props.expanded(), "w-(--height-tab) self-center": !props.expanded(), "opacity-45": !canNewTerminal() }}
          style={{ justifyContent: props.expanded() ? "flex-start" : "center", paddingHorizontal: props.expanded() ? 8 : 0 }}>
          <Icon name="plus" size={token("size-sidebar-icon")} />
          <If when={props.expanded()}>
            <Text class="flex-1 text-(length:--text-label) text-muted-foreground">New terminal</Text>
            <Text class="text-(length:--text-caption) text-subtle-foreground">{keymap.label("mod+t")}</Text>
          </If>
        </Button>
      </View>
    </Scroll>

    <If when={!!props.petId && !!props.petHeight}>
      <SidebarPetStage
        workspace={store}
        expanded={props.expanded}
        enabled={props.showPet ?? (() => false)}
        petId={props.petId!}
        petHeight={props.petHeight!}
        hasContentBehind={hasContentBehindPet}
        hostLabel={(hid) => hostMonitor.rowById(hid)?.label ?? hid}
        onDisable={props.onDisablePet}
        refreshTick={props.petRefreshTick}
        preview={preview}
      />
    </If>

    <HostsFooter
      rows={hostRows}
      selectedHostId={selectedHostId}
      onSelectHost={selectHost}
      onOpenHomeWorkspace={() => { selectedHostId.set("local"); store.selectUngrouped("local"); }}
      onNewTerminalInHome={newTerminalInHome}
      monitor={hostMonitor}
      expanded={props.expanded}
      preview={preview}
      onManageHosts={actions.manageHosts}
      activeForwardsForHost={props.activeForwardsForHost}
      onPortForwards={actions.portForwards}
    />
  </View>;
}
