import { reduceMotion, Text, token, View, type Signal } from "nsh";
import { Button } from "nsh/base";
import { Menu } from "nsh/desktop";
import { splitHostKey } from "../../hosts";
import { DetailHint, Hint, IconButton } from "../../shared/controls";
import { pathBasename } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { WorkingIndicatorKind } from "../../shared/WorkingIndicator";
import type { Tab, Workspace } from "../state";
import type { SidebarPosition, TabDropAction } from "../workspace-snapshot";
import type { SidebarDrag } from "./drag";
import { GroupRow, SplitCard } from "./GroupRow";
import {
  hostDetail,
  hostMetaStyle,
  hostStateLabel,
  hostStatusIconColor,
  type HostRowItem,
  type HostStatusMonitor,
} from "./host-status";
import { TabRow } from "./TabRow";

function openHostMenu(
  item: HostRowItem,
  monitor: HostStatusMonitor,
  preview: boolean,
  onManageHosts?: () => void,
  position?: { x: number; y: number },
) {
  const items: Array<{ label: string; disabled?: boolean; onSelect: () => void } | { type: "separator" }> = [];
  if (item.kind === "ssh") {
    if (item.state === "connected") {
      items.push({
        label: "Disconnect",
        disabled: preview,
        onSelect: () => monitor.disconnectHost(item),
      });
    } else {
      items.push({
        label: item.state === "error" ? "Reconnect" : "Connect",
        disabled: preview || item.state === "connecting",
        onSelect: () => { void monitor.connectHost(item); },
      });
    }
    items.push({ type: "separator" });
  }
  if (onManageHosts) {
    items.push({
      label: "Manage hosts…",
      onSelect: onManageHosts,
    });
  }
  if (items.length > 0) void Menu.popup(items, position);
}

/** Sidebar host section grouping ungrouped sessions and tab groups under one machine header. */
export function HostSection(props: {
  host: () => HostRowItem;
  index: () => number;
  collapsed: () => boolean;
  onToggleCollapse: () => void;
  store: Workspace;
  drag: SidebarDrag;
  groupEditor: Signal<string | null>;
  position: SidebarPosition;
  expanded: () => boolean;
  indicator: () => WorkingIndicatorKind;
  tabDropAction: Signal<TabDropAction>;
  renameTab: (id: string) => void;
  closeGroup: (id: string) => void;
  members: (groupId: string | null) => Tab[];
  splitSessions: (groupId: string | null) => string[];
  ungroupedSplitSessions: () => string[];
  ungroupedPinned: () => string[];
  ungroupedUnpinned: () => string[];
  groups: () => string[];
  appendLine: () => boolean;
  monitor: HostStatusMonitor;
  preview: boolean;
  onManageHosts?: () => void;
}) {
  const { store, drag, monitor } = props;
  const host = props.host;
  const isLocal = () => host().kind === "local";
  const isRemote = () => host().kind === "ssh";
  const isActive = () => monitor.activeHostId() === host().id;
  const canToggle = () => isRemote() && !props.preview && host().state !== "connecting";
  const nameTone = () => host().state === "error"
    ? "destructive"
    : isActive()
      ? "foreground"
      : "muted-foreground";
  const actionLabel = () => host().state === "connected"
    ? `Disconnect ${host().label}`
    : host().state === "error"
      ? `Reconnect ${host().label}`
      : `Connect to ${host().label}`;
  const actionTooltip = () => host().state === "connected"
    ? "Disconnect · remote sessions keep running"
    : host().state === "error"
      ? "Reconnect"
      : "Connect";
  const metaStyle = () => hostMetaStyle(host().state);
  const pulsing = () => host().state === "connecting" && !reduceMotion();
  const hasUngroupedSplit = () =>
    props.ungroupedSplitSessions().length >= 2
    && (props.expanded() || props.ungroupedSplitSessions().includes(store.activeId() ?? ""));
  const hasRemoteUngrouped = () =>
    hasUngroupedSplit() || props.ungroupedPinned().length > 0 || props.ungroupedUnpinned().length > 0;
  const showBody = () => !props.expanded() || !props.collapsed();

  const hostTooltip = () => <DetailHint
    title={host().label}
    meta={hostStateLabel(host().state, host().connectStage)}
    metaTone={metaStyle().tone}
    metaDot={metaStyle().dot}
    metaDotHollow={metaStyle().hollow}
    path={host().target}
    detail={hostDetail(host(), props.preview)}
    detailTone={host().state === "error" ? "destructive" : undefined}
    detailLines={host().state === "error" ? 3 : 1}
  />;

  return <View
    testID={`host-section-${host().id}`}
    classList={{
      "mt-1.5 border-t border-sidebar-border pt-1.5": props.expanded() && props.index() > 0,
      "mt-1 pt-1": !props.expanded() && props.index() > 0,
    }}
  >
    <If when={!props.expanded() && props.index() > 0}>
      <View class="mx-2 mb-1 border-t border-sidebar-border" />
    </If>

    <If when={props.expanded()}>
      <View
        testID={`sidebar-host-${host().id}`}
        onContextMenu={(event) => openHostMenu(host(), monitor, props.preview, props.onManageHosts, event.pagePosition)}
        tooltip={hostTooltip()}
        class="group mx-1 mb-0.5 h-(--height-tab) flex-row items-center gap-1 rounded-(--radius-control) pl-1.5 pr-1 hover:bg-tab-hover"
      >
        <Button
          testID={`sidebar-host-toggle-${host().id}`}
          accessibilityLabel={`${host().label}, ${hostStateLabel(host().state, host().connectStage)}, ${props.collapsed() ? "collapsed" : "expanded"}`}
          onPress={props.onToggleCollapse}
          class="h-full min-w-0 flex-1 flex-row items-center gap-1.5 rounded-(--radius-control) focus-visible:ring-2 ring-sidebar-ring"
        >
          <Icon name={props.collapsed() ? "chevron" : "down"} size={10} color={token("subtle-foreground")} />
          <View
            testID={`sidebar-host-icon-${host().id}`}
            class="h-4 w-4 shrink-0 items-center justify-center"
            style={{
              pointerEvents: "none",
              opacity: host().state === "disconnected" ? 0.65 : 1,
              ...(pulsing() ? { animationName: "pulse", animationDuration: "1.2s", animationIterationCount: "infinite" } : {}),
            }}
          >
            <Icon name={host().icon} size={13} color={hostStatusIconColor(host().state)} />
          </View>
          <Type role="label" tone={nameTone()} lines={1}
            class={isActive() ? "min-w-0 flex-1 font-medium" : "min-w-0 flex-1"}>
            {host().label}
          </Type>
        </Button>

        <If when={!isRemote()}>
          <View class="h-5 min-w-5 shrink-0 items-center justify-center">
            <Type testID={`sidebar-host-count-${host().id}`} role="caption"
              tone={host().sessionCount > 0 ? "muted-foreground" : "subtle-foreground"}
              class="tabular-nums">
              {String(host().sessionCount)}
            </Type>
          </View>
        </If>
        <If when={isRemote()}>
          <View class="relative h-5 min-w-5 shrink-0 items-center justify-center">
            <If when={host().state === "connecting"}>
              <Type role="caption" tone="git-modified">…</Type>
            </If>
            <If when={host().state === "connected"}>
              <View
                class={canToggle()
                  ? "items-center justify-center opacity-100 group-hover:opacity-0 group-focus-within:opacity-0"
                  : "items-center justify-center"}
                style={{ pointerEvents: "none" }}
              >
                <Type testID={`sidebar-host-count-${host().id}`} role="caption"
                  tone={host().sessionCount > 0 ? "muted-foreground" : "subtle-foreground"}
                  class="tabular-nums">
                  {String(host().sessionCount)}
                </Type>
              </View>
            </If>
            <If when={canToggle()}>
              <Button
                testID={`sidebar-host-action-${host().id}`}
                accessibilityLabel={actionLabel()}
                tooltip={<Hint>{actionTooltip()}</Hint>}
                onPress={() => {
                  if (host().state === "connected") monitor.disconnectHost(host());
                  else void monitor.connectHost(host());
                }}
                class={host().state === "connected"
                  ? "absolute inset-0 items-center justify-center rounded-(--radius-control) opacity-0 hover:bg-control-hover active:bg-control-pressed group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:ring-2 ring-sidebar-ring"
                  : "h-5 w-5 items-center justify-center rounded-(--radius-control) hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring"}
              >
                <Icon
                  name={host().state === "connected" ? "power" : host().state === "error" ? "refresh" : "plug"}
                  size={12}
                  color={token(host().state === "connected" ? "icon" : host().state === "error" ? "destructive" : "subtle-foreground")}
                />
              </Button>
            </If>
            <If when={!canToggle() && (host().state === "disconnected" || host().state === "error")}>
              <Icon
                name={host().state === "error" ? "alert" : "plug"}
                size={12}
                color={token(host().state === "error" ? "destructive" : "subtle-foreground")}
              />
            </If>
          </View>
        </If>
      </View>
    </If>

    <If when={!props.expanded()}>
      <View
        testID={`sidebar-host-collapsed-${host().id}`}
        onContextMenu={(event) => openHostMenu(host(), monitor, props.preview, props.onManageHosts, event.pagePosition)}
        tooltip={hostTooltip()}
        class="my-0.5 items-center justify-center"
        classList={{ "h-(--height-toolbar) border-b border-sidebar-border": props.index() === 0, "h-(--height-tab)": props.index() > 0 }}
      >
        <View
          accessibilityLabel={`${host().label}, ${hostStateLabel(host().state, host().connectStage)}`}
          class="h-(--height-tab) w-(--height-tab) items-center justify-center rounded-(--radius-control)"
          style={{
            opacity: host().state === "disconnected" ? 0.65 : 1,
            ...(pulsing() ? { animationName: "pulse", animationDuration: "1.2s", animationIterationCount: "infinite" } : {}),
          }}
        >
          <Icon name={host().icon} size={15} color={hostStatusIconColor(host().state)} />
        </View>
      </View>
    </If>

    <If when={showBody()}>
      <If when={isLocal()}>
        <View testID="ungrouped-section" class="mb-1.5">
          <View class="relative justify-center">
            <If when={store.workspaceKey() === ""}>
              <View testID="ungrouped-active" class="absolute left-1 bottom-1 top-1 w-0.5 rounded-full bg-primary"
                style={{ pointerEvents: "none" }} />
            </If>
            <Button testID="workspace-ungrouped" accessibilityLabel="Open Ungrouped workspace" onPress={store.selectUngrouped}
              tooltip={!props.expanded() ? <Hint>Ungrouped</Hint> : undefined}
              class="h-(--height-tab) flex-row items-center gap-2 rounded-(--radius-control) hover:bg-sidebar-accent focus-visible:ring-2 ring-sidebar-ring"
              classList={{ "mx-1": props.expanded(), "w-(--height-tab) self-center": !props.expanded() }}
              style={{ justifyContent: props.expanded() ? "flex-start" : "center", paddingHorizontal: props.expanded() ? 9 : 0 }}>
              <Icon name="ungrouped" size={token("size-sidebar-icon")} color={token(store.workspaceKey() === "" ? "icon-active" : "icon")} />
              <If when={props.expanded()}>
                <Type role="label" tone={store.workspaceKey() === "" ? "foreground" : "muted-foreground"} class="min-w-0 flex-1">UNGROUPED</Type>
              </If>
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
          <If when={hasUngroupedSplit()}>
            <SplitCard groupId={null} store={store} drag={drag} expanded={props.expanded}
              indicator={props.indicator} tabDropAction={props.tabDropAction}
              renameTab={props.renameTab} members={props.members}
              splitSessions={() => props.ungroupedSplitSessions()} hostMonitor={monitor} />
          </If>
          <Each of={props.ungroupedPinned()}>{(id) =>
            <TabRow id={id()} store={store} drag={drag} expanded={props.expanded}
              indicator={props.indicator} tabDropAction={props.tabDropAction}
              renameTab={props.renameTab} members={props.members} hostMonitor={monitor} />
          }</Each>
          <View ref={(ref) => drag.register("ungrouped:local", ref ? { ref, kind: "ungrouped", id: null, hostId: "local" } : null)}
            testID="ungrouped-drop" class="mx-2 h-1" />
          <Each of={props.ungroupedUnpinned()}>{(id) =>
            <TabRow id={id()} store={store} drag={drag} expanded={props.expanded}
              indicator={props.indicator} tabDropAction={props.tabDropAction}
              renameTab={props.renameTab} members={props.members} hostMonitor={monitor} />
          }</Each>
          <If when={props.appendLine()}>
            <View testID="drop-line" accessibilityLabel="Insert terminal" class="mx-3 h-0.5 bg-primary" />
          </If>
        </View>
      </If>

      <If when={!isLocal()}>
        <If when={hasRemoteUngrouped()}>
          <View testID={`ungrouped-section-${host().id}`} class="mb-1.5">
            <If when={hasUngroupedSplit()}>
              <SplitCard groupId={null} store={store} drag={drag} expanded={props.expanded}
                indicator={props.indicator} tabDropAction={props.tabDropAction}
                renameTab={props.renameTab} members={props.members}
                splitSessions={() => props.ungroupedSplitSessions()} hostMonitor={monitor} />
            </If>
            <Each of={props.ungroupedPinned()}>{(id) =>
              <TabRow id={id()} store={store} drag={drag} expanded={props.expanded}
                indicator={props.indicator} tabDropAction={props.tabDropAction}
                renameTab={props.renameTab} members={props.members} hostMonitor={monitor} />
            }</Each>
            <View ref={(ref) => drag.register(`ungrouped:${host().id}`, ref ? { ref, kind: "ungrouped", id: null, hostId: host().id } : null)}
              testID={`ungrouped-drop-${host().id}`} class="mx-2 h-1" />
            <Each of={props.ungroupedUnpinned()}>{(id) =>
              <TabRow id={id()} store={store} drag={drag} expanded={props.expanded}
                indicator={props.indicator} tabDropAction={props.tabDropAction}
                renameTab={props.renameTab} members={props.members} hostMonitor={monitor} />
            }</Each>
            <If when={props.appendLine()}>
              <View testID="drop-line" accessibilityLabel="Insert terminal" class="mx-3 h-0.5 bg-primary" />
            </If>
          </View>
        </If>
        <If when={!hasRemoteUngrouped() && props.expanded()}>
          <View ref={(ref) => drag.register(`ungrouped:${host().id}`, ref ? { ref, kind: "ungrouped", id: null, hostId: host().id } : null)}
            class="mx-2 h-0.5" />
          <If when={props.appendLine()}>
            <View testID="drop-line" accessibilityLabel="Insert terminal" class="mx-3 h-0.5 bg-primary" />
          </If>
        </If>
      </If>

      <Each of={props.groups()}>{(groupId) =>
        <GroupRow id={groupId()} store={store} drag={drag} groupEditor={props.groupEditor}
          position={props.position} expanded={props.expanded} indicator={props.indicator}
          tabDropAction={props.tabDropAction} renameTab={props.renameTab}
          closeGroup={props.closeGroup} members={props.members} splitSessions={props.splitSessions}
          hostMonitor={monitor} />
      }</Each>
    </If>
  </View>;
}
