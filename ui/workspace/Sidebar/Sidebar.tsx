import { computed, effect, keymap, Scroll, Text, token, View, type Signal } from "nsh";
import { Button } from "nsh/base";
import { splitHostKey } from "../../hosts";
import { createScrollTooltipHandler, dismissTooltipsOnScroll, Hint, IconButton } from "../../shared/controls";
import { pathBasename } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { WorkingIndicatorKind } from "../../shared/WorkingIndicator";
import type { Tab, Workspace } from "../state";
import type { SidebarPosition, TabDropAction } from "../workspace-snapshot";
import { createSidebarDrag } from "./drag";
import { GroupRow, SplitCard } from "./GroupRow";
import { createHostStatusMonitor, type HostStatusMonitor } from "./host-status";
import { HostsFooter } from "./HostsFooter";
import { TabRow } from "./TabRow";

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
    drag.scheduleMeasure();
  });

  const ungroupedSplitSet = computed(() => new Set(splitSessions(null)));
  const ungroupedPinned = computed(() =>
    members(null).filter((t) => t.pinned && !ungroupedSplitSet().has(t.id)).map((t) => t.id),
  );
  const ungroupedUnpinned = computed(() =>
    members(null).filter((t) => !t.pinned && !ungroupedSplitSet().has(t.id)).map((t) => t.id),
  );

  const appendLine = (groupId: string | null, pinned: boolean) => {
    const target = drag.drop();
    if (!target || target.headerId || target.beforeId || target.groupId !== groupId || target.pinned !== pinned || !drag.dragging()) return false;
    const peers = members(groupId).filter((t) => t.pinned === pinned && t.id !== drag.dragging());
    return peers.length === 0;
  };

  return <View ref={(ref) => drag.setPanel(ref)} class="h-full">
    <If when={props.expanded()}>
      <View testID="sidebar-heading" class="h-(--height-toolbar) shrink-0 flex-row items-center px-3">
        <Type role="label">Sessions</Type>
      </View>
    </If>

    <Scroll class="min-h-0 flex-1" classList={{ "pt-1.5": props.expanded() }} scrollbar={false}
      onWheel={dismissTooltipsOnScroll} onScroll={createScrollTooltipHandler()}>
      <View testID="ungrouped-section" class="mb-2 pb-2" classList={{ "border-b border-sidebar-border": props.expanded() }}>
        <View class="relative justify-center" classList={{ "h-(--height-toolbar) border-b border-sidebar-border": !props.expanded() }}>
          <If when={store.workspaceKey() === ""}>
            <View testID="ungrouped-active" class="absolute left-1 w-0.5 rounded-full bg-primary"
              classList={{ "bottom-1 top-1": props.expanded(), "bottom-2.5 top-2.5": !props.expanded() }}
              style={{ pointerEvents: "none" }} />
          </If>
          <Button testID="workspace-ungrouped" accessibilityLabel="Open Ungrouped workspace" onPress={store.selectUngrouped}
            tooltip={!props.expanded() ? <Hint>Ungrouped</Hint> : undefined}
            class="h-(--height-tab) flex-row items-center gap-2 rounded-(--radius-control) hover:bg-sidebar-accent focus-visible:ring-2 ring-sidebar-ring"
            classList={{ "mx-1": props.expanded(), "w-(--height-tab) self-center": !props.expanded() }}
            style={{ justifyContent: props.expanded() ? "flex-start" : "center", paddingHorizontal: props.expanded() ? 9 : 0 }}>
            <Icon name="ungrouped" size={token("size-sidebar-icon")} color={token(store.workspaceKey() === "" ? "icon-active" : "icon")} />
            <If when={props.expanded()}><Type role="label" tone={store.workspaceKey() === "" ? "foreground" : "muted-foreground"} class="min-w-0 flex-1">UNGROUPED</Type></If>
          </Button>
        </View>
        <If when={store.standaloneEditor().open && store.standaloneEditor().openTabs.length > 0}>
          <View class="group relative my-0.5 h-(--height-tab) flex-row items-center rounded-(--radius-tab) hover:bg-tab-hover"
            classList={{ "mx-1": props.expanded(), "w-(--height-tab) self-center": !props.expanded(), "bg-tab-selected hover:bg-tab-selected": store.editorShowing() }}>
            <Button testID="standalone-editor-tab" role="tab" selected={store.editorShowing()}
              accessibilityLabel={`Editor ${pathBasename(splitHostKey(store.standaloneEditor().activePath ?? "").raw)}`}
              onPress={store.showEditor}
              tooltip={<Hint>{store.standaloneEditor().openTabs.length > 1
                ? `Editor · ${store.standaloneEditor().openTabs.length} open files`
                : `Editor · ${splitHostKey(store.standaloneEditor().activePath ?? "").raw}`}</Hint>}
              class="h-full min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius-tab) focus-visible:ring-2 ring-sidebar-ring"
              style={{ justifyContent: props.expanded() ? "flex-start" : "center", paddingHorizontal: props.expanded() ? 7 : 0 }}>
              <Icon name="file" size={token("size-sidebar-icon")} color={token(store.editorShowing() ? "icon-active" : "icon")} />
              <If when={props.expanded()}>
                <Text class="min-w-0 flex-1 text-(length:--text-body) text-sidebar-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
                  {pathBasename(splitHostKey(store.standaloneEditor().activePath ?? "").raw)}
                </Text>
                <If when={store.standaloneEditor().openTabs.length > 1}>
                  <Text testID="standalone-editor-count" class="shrink-0 rounded-(--radius-control) bg-muted px-1 text-(length:--text-caption) text-muted-foreground tabular-nums">
                    {String(store.standaloneEditor().openTabs.length)}
                  </Text>
                </If>
              </If>
            </Button>
            <If when={props.expanded()}>
              <View class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                style={{ opacity: store.editorShowing() ? 1 : undefined }}>
                <IconButton icon="close" label="Close Editor" testID="close-standalone-editor" onPress={store.closeEditor} />
              </View>
            </If>
          </View>
        </If>
        <If when={!!store.searchTabs()[""]?.open}>
          <View class="group relative my-0.5 h-(--height-tab) flex-row items-center rounded-(--radius-tab) hover:bg-tab-hover"
            classList={{ "mx-1": props.expanded(), "w-(--height-tab) self-center": !props.expanded(), "bg-tab-selected hover:bg-tab-selected": store.workspaceKey() === "" && store.searchShowing() }}>
            <Button testID="ungrouped-search-tab" role="tab" selected={store.workspaceKey() === "" && store.searchShowing()}
              accessibilityLabel="Search in Ungrouped"
              onPress={() => store.showSearchTab("")}
              tooltip={<Hint>Search · Ungrouped</Hint>}
              class="h-full min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius-tab) focus-visible:ring-2 ring-sidebar-ring"
              style={{ justifyContent: props.expanded() ? "flex-start" : "center", paddingHorizontal: props.expanded() ? 7 : 0 }}>
              <Icon name="search" size={token("size-sidebar-icon")} color={token(store.workspaceKey() === "" && store.searchShowing() ? "icon-active" : "icon")} />
              <If when={props.expanded()}><Text class="min-w-0 flex-1 text-(length:--text-body) text-sidebar-foreground">Search</Text></If>
            </Button>
            <If when={props.expanded()}>
              <View class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                style={{ opacity: store.workspaceKey() === "" && store.searchShowing() ? 1 : undefined }}>
                <IconButton icon="close" label="Close Search" testID="close-ungrouped-search" onPress={() => store.closeSearchTab("")} />
              </View>
            </If>
          </View>
        </If>
        <If when={splitSessions(null).length >= 2 && (props.expanded() || splitSessions(null).includes(store.activeId() ?? ""))}>
          <SplitCard groupId={null} store={store} drag={drag} expanded={props.expanded}
            indicator={props.indicator} tabDropAction={props.tabDropAction}
            renameTab={actions.renameTab} members={members} splitSessions={splitSessions}
            hostMonitor={hostMonitor} />
        </If>
        <Each of={ungroupedPinned()}>{(id) =>
          <TabRow id={id()} store={store} drag={drag} expanded={props.expanded}
            indicator={props.indicator} tabDropAction={props.tabDropAction}
            renameTab={actions.renameTab} members={members} hostMonitor={hostMonitor} />
        }</Each>
        <View ref={(ref) => drag.register("ungrouped", ref ? { ref, kind: "ungrouped", id: null } : null)}
          testID="ungrouped-drop" class="mx-2 h-1" />
        <Each of={ungroupedUnpinned()}>{(id) =>
          <TabRow id={id()} store={store} drag={drag} expanded={props.expanded}
            indicator={props.indicator} tabDropAction={props.tabDropAction}
            renameTab={actions.renameTab} members={members} hostMonitor={hostMonitor} />
        }</Each>
        <If when={appendLine(null, false)}>
          <View testID="drop-line" accessibilityLabel="Insert terminal" class="mx-3 h-0.5 bg-primary" />
        </If>
      </View>

      <Each of={store.groups().map((g) => g.id)}>{(id) =>
        <GroupRow id={id()} store={store} drag={drag} groupEditor={props.groupEditor}
          position={props.position} expanded={props.expanded} indicator={props.indicator}
          tabDropAction={props.tabDropAction} renameTab={actions.renameTab}
          closeGroup={actions.closeGroup} members={members} splitSessions={splitSessions}
          hostMonitor={hostMonitor} preview={preview} />
      }</Each>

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

    <HostsFooter
      monitor={hostMonitor}
      expanded={props.expanded}
      preview={preview}
      onManageHosts={actions.manageHosts}
    />
  </View>;
}
