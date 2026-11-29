import { computed, effect, keymap, Scroll, signal, Text, token, untracked, View, type Signal } from "nsh";
import { Button } from "nsh/base";
import { groupHostId, resolveTabHostId, sessionHostId } from "../../hosts";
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
  selectedHostId?: Signal<string>;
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
    if (hostId === "local") {
      store.selectUngrouped();
    }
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
    return splitSessions(null).filter((sid) => sessionHostId(sid) === hid);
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
  const hasLocalStandalone = () =>
    selectedHost().kind === "local"
    && ((store.standaloneEditor().open && store.standaloneEditor().openTabs.length > 0)
      || !!store.searchTabs()[""]?.open);
  const showHomeGroup = () =>
    hasUngroupedTabs()
    || hasLocalStandalone()
    || (selectedHost().kind === "local" && store.workspaceKey() === "");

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
    const wsKey = store.workspaceKey();
    if (wsKey && groupHostId(store.group(wsKey)) === host.id) {
      actions.newTerminal();
    } else {
      store.addTab(null, true, "~", host.id);
    }
  }

  const isEmptyRemoteHost = () =>
    selectedHost().kind === "ssh" && !showHomeGroup() && visibleGroups().length === 0;

  return <View ref={(ref) => drag.setPanel(ref)} class="h-full">
    <If when={props.expanded()}>
      <View testID="sidebar-heading" class="h-(--height-toolbar) shrink-0 flex-row items-center px-3">
        <Type role="label">Sessions</Type>
      </View>
      <View class="mx-3 mb-1 h-px shrink-0 bg-sidebar-border/45" />
    </If>

    <Scroll class="min-h-0 flex-1" scrollbar={false}
      onWheel={dismissTooltipsOnScroll} onScroll={createScrollTooltipHandler()}>
      <View class="relative">
        <If when={showHomeGroup()}>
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
        </If>
        <If when={!showHomeGroup() && props.expanded()}>
          <View
            ref={(ref) => drag.register(`ungrouped:${selectedHost().id}`, ref ? { ref, kind: "ungrouped", id: null, hostId: selectedHost().id } : null)}
            testID={selectedHost().kind === "local" ? "ungrouped-drop" : `ungrouped-drop-${selectedHost().id}`}
            class="absolute inset-x-2 top-0 h-1"
            style={{ pointerEvents: "none" }}
          />
          <If when={appendLine()}>
            <View testID="drop-line" accessibilityLabel="Insert terminal" class="mx-3 h-0.5 bg-primary" />
          </If>
        </If>

        <Each of={visibleGroups()}>{(id) =>
          <GroupRow id={id()} store={store} drag={drag} groupEditor={props.groupEditor}
            position={props.position} expanded={props.expanded} indicator={props.indicator}
            tabDropAction={props.tabDropAction} renameTab={actions.renameTab}
            closeGroup={actions.closeGroup} members={members} splitSessions={splitSessions}
            hostMonitor={hostMonitor} />
        }</Each>
      </View>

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
    </Scroll>

    <HostsFooter
      rows={hostRows}
      selectedHostId={selectedHostId}
      onSelectHost={selectHost}
      onOpenHomeWorkspace={() => { selectedHostId.set("local"); store.selectUngrouped(); }}
      onNewTerminalInHome={newTerminalInHome}
      monitor={hostMonitor}
      expanded={props.expanded}
      preview={preview}
      onManageHosts={actions.manageHosts}
    />
  </View>;
}
