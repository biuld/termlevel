import { reduceMotion, signal, Text, token, View, type Signal, type ViewRef } from "nsh";
import { Button } from "nsh/base";
import { DetailHint } from "../../shared/controls";
import { interfaceFont } from "../../shared/fonts";
import { hostIconName, resolveHostIconId } from "../../shared/host-icons";
import { Icon } from "../../shared/icons";
import { groupColor, groupLine, groupTint } from "../../shared/theme";
import type { WorkingIndicatorKind } from "../../shared/WorkingIndicator";
import { GroupEditor } from "../GroupEditor";
import type { Tab, Workspace } from "../state";
import { filesTabVisible, hiddenToolCount, ToolTabs } from "../ToolTabs";
import type { SidebarPosition, TabDropAction } from "../workspace-snapshot";
import type { SidebarDrag } from "./drag";
import {
  hostDetail,
  hostMetaStyle,
  hostStateLabel,
  hostStatusIconColor,
  type HostStatusMonitor,
  type HostVisualState,
} from "./host-status";
import { TabRow } from "./TabRow";

export function SplitCard(props: {
  groupId: string | null;
  store: Workspace;
  drag: SidebarDrag;
  expanded: () => boolean;
  indicator: () => WorkingIndicatorKind;
  tabDropAction: Signal<TabDropAction>;
  renameTab: (id: string) => void;
  members: (groupId: string | null) => Tab[];
  splitSessions: (groupId: string | null) => string[];
  hostMonitor?: HostStatusMonitor;
}) {
  const { store } = props;
  const ids = () => {
    const all = props.splitSessions(props.groupId);
    if (!props.expanded()) {
      const active = all.find((id) => id === store.activeId());
      return active ? [active] : [];
    }
    return all;
  };
  const open = () => ids().includes(store.activeId() ?? "");
  return <View testID={props.groupId ? `split-unit-${props.groupId}` : "split-unit"}
    accessibilityLabel={`Split, ${props.splitSessions(props.groupId).length} terminals`}
    class="my-1 rounded-(--radius-panel) border"
    classList={{ "mx-1 p-0.5": props.expanded(), "mx-0.5": !props.expanded() }}
    style={{ borderColor: token(open() ? "ring" : "border") }}>
    <Each of={ids()}>{(id) =>
      <TabRow id={id()} store={store} drag={props.drag} expanded={props.expanded}
        indicator={props.indicator} tabDropAction={props.tabDropAction}
        renameTab={props.renameTab} members={props.members} hostMonitor={props.hostMonitor} />
    }</Each>
  </View>;
}

export function GroupRow(props: {
  id: string;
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
  hostMonitor?: HostStatusMonitor;
  preview?: boolean;
}) {
  const { id, store, drag } = props;
  const group = () => store.group(id);
  const title = () => store.groupTitle(id);
  const remoteHostId = () => {
    const hid = group()?.hostId;
    return hid && hid !== "local" ? hid : undefined;
  };
  const hostInfo = () => {
    const hid = remoteHostId();
    return hid ? props.hostMonitor?.rowById(hid) : undefined;
  };
  const hostConfig = () => {
    const hid = remoteHostId();
    return hid ? store.settings.hosts().find((h) => h.id === hid) : undefined;
  };
  const hostLabel = () => {
    const hid = remoteHostId();
    if (!hid) return undefined;
    return hostInfo()?.label ?? hostConfig()?.label ?? hid;
  };
  const remoteHostIcon = () => {
    const info = hostInfo();
    if (info) return info.icon;
    return hostIconName(resolveHostIconId(hostConfig(), store.settings.hosts()));
  };
  const remoteHostState = (): HostVisualState => hostInfo()?.state ?? "disconnected";
  const remoteHostMeta = () => hostMetaStyle(remoteHostState());
  const remoteHostTarget = () => {
    const info = hostInfo();
    if (info) return info.target;
    const cfg = hostConfig();
    return cfg ? `ssh ${cfg.target}${cfg.port ? `:${cfg.port}` : ""}` : undefined;
  };
  const remoteHostDetail = () => {
    const info = hostInfo();
    return info ? hostDetail(info, props.preview ?? false) : undefined;
  };
  const isEmpty = () => props.members(id).length === 0 && !store.files()[id]?.open;
  function activateGroup() {
    if (drag.dragMoved() || drag.dragging()) return;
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
  const visibleFiles = () => filesTabVisible(store, id, props.expanded());
  const shownSplit = () => {
    const all = props.splitSessions(id);
    if (all.length < 2) return [];
    if (group()?.collapsed && props.expanded()) return [];
    if (!props.expanded()) return !store.canvasBlocked() && all.includes(store.activeId() ?? "") ? [store.activeId()!] : [];
    return all;
  };
  const visibleMembers = () => {
    const splitSet = new Set(props.splitSessions(id));
    const collapsed = !!group()?.collapsed;
    return props.members(id).filter((tab) =>
      !splitSet.has(tab.id)
      && (!collapsed || (!props.expanded() && !store.canvasBlocked() && tab.id === store.activeId())),
    );
  };
  const hiddenCount = () => {
    const visibleSet = new Set([...visibleMembers().map((item) => item.id), ...shownSplit()]);
    return props.members(id).filter((tab) => !visibleSet.has(tab.id)).length
      + hiddenToolCount(store, id, props.expanded());
  };

  return <View class="relative mb-2" classList={{ "mx-1 py-0.5": props.expanded() }}>
    <If when={!props.expanded()}>
      <View class="absolute w-px rounded-sm" style={{ left: 2, top: 2, bottom: 2, backgroundColor: groupLine(group()?.color) }} />
    </If>
    <View ref={(ref) => { anchor.set(ref); drag.register(`header:${id}`, ref ? { ref, kind: "header", id } : null); }}
      testID={store.workspaceKey() === id ? `group-workspace-${id}` : undefined}
      class="relative h-(--height-tab) flex-row items-center rounded-(--radius-control)"
      classList={{ "justify-between gap-1.5 pl-(--inset-group-title) pr-1": props.expanded(), "mx-2 justify-center": !props.expanded(), "bg-sidebar-accent": drag.drop()?.headerId === id }}
      style={{ marginVertical: props.expanded() ? 0 : 2 }}>
      <If when={drag.drop()?.headerId === id}>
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
        tooltip={badgeHovered() ? <DetailHint
          title={title()}
          meta={hostLabel() ?? `${props.members(id).length} ${props.members(id).length === 1 ? "terminal" : "terminals"}`}
          path={group()?.cwd}
          detail={hostLabel() ? `${props.members(id).length} ${props.members(id).length === 1 ? "terminal" : "terminals"} · SSH` : undefined}
          pathLines={2}
        /> : undefined}>
        <View testID={`group-hover-${id}`} class="absolute inset-0 bg-group-hover-overlay"
          style={{ ...badgeCorners(), opacity: badgeHovered() ? 1 : 0, pointerEvents: "none" }} />
        <Text class="min-w-0 shrink text-(length:--text-body) text-group-title-foreground"
          classList={{ "font-medium": props.expanded(), "font-semibold": !props.expanded() }}
          style={{ fontFamily: interfaceFont(), lineHeight: token("leading-body"), numberOfLines: 1, textOverflow: "ellipsis", pointerEvents: "none" }}>
          {props.expanded() ? title() : Array.from(title())[0]}
        </Text>
      </View>
      <If when={props.expanded() && !!remoteHostId()}>
        <View
          testID={`group-host-badge-${id}`}
          accessibilityLabel={`${hostLabel()}, ${hostStateLabel(remoteHostState(), hostInfo()?.connectStage)}`}
          tooltip={<DetailHint
            title={hostLabel()!}
            meta={hostStateLabel(remoteHostState(), hostInfo()?.connectStage)}
            metaTone={remoteHostMeta().tone}
            metaDot={remoteHostMeta().dot}
            metaDotHollow={remoteHostMeta().hollow}
            path={remoteHostTarget()}
            detail={remoteHostDetail()}
            detailTone={remoteHostState() === "error" ? "destructive" : undefined}
            detailLines={remoteHostState() === "error" ? 3 : 1}
          />}
          class="h-(--height-group-title) w-(--height-group-title) shrink-0 items-center justify-center rounded-(--radius-control) border border-sidebar-border bg-sidebar-accent/60"
        >
          <View
            style={{
              pointerEvents: "none",
              opacity: remoteHostState() === "disconnected" ? 0.65 : 1,
              ...(remoteHostState() === "connecting" && !reduceMotion()
                ? { animationName: "pulse", animationDuration: "1.2s", animationIterationCount: "infinite" }
                : {}),
            }}
          >
            <Icon name={remoteHostIcon()} size={12} color={hostStatusIconColor(remoteHostState())} />
          </View>
        </View>
      </If>
      <If when={props.groupEditor() === id && anchor() !== null}>
        <GroupEditor id={id} anchor={anchor()!} placement={props.position === "left" ? "right" : "left"}
          workspace={store} close={close} deleteGroup={() => props.closeGroup(id)} />
      </If>
    </View>
    <If when={shownSplit().length > 0 || visibleMembers().length > 0 || visibleFiles()}>
      <View style={{
        marginLeft: props.expanded() ? 10 : 0,
        paddingLeft: props.expanded() ? token("gap-group-guide") : 4,
        paddingRight: props.expanded() ? 0 : 4,
        borderLeftWidth: props.expanded() ? 1 : 0,
        borderColor: groupLine(group()?.color),
      }}>
        <ToolTabs store={store} id={id} expanded={props.expanded()} />
        <If when={shownSplit().length > 0}>
          <SplitCard groupId={id} store={store} drag={drag} expanded={props.expanded}
            indicator={props.indicator} tabDropAction={props.tabDropAction}
            renameTab={props.renameTab} members={props.members} splitSessions={props.splitSessions}
            hostMonitor={props.hostMonitor} />
        </If>
        <Each of={visibleMembers().map((t) => t.id)}>{(tabId) =>
          <TabRow id={tabId()} store={store} drag={drag} expanded={props.expanded}
            indicator={props.indicator} tabDropAction={props.tabDropAction}
            renameTab={props.renameTab} members={props.members} hostMonitor={props.hostMonitor} />
        }</Each>
      </View>
    </If>
    <If when={!props.expanded() && hiddenCount() > 0}>
      <Button testID={`group-hidden-${id}`} accessibilityLabel={`Show ${hiddenCount()} hidden tabs in ${title()}`}
        onPress={() => store.patchGroup(id, { collapsed: false })}
        class="mx-2 my-0.5 h-(--height-tab) items-center justify-center rounded-(--radius-tab) focus-visible:ring-2 ring-sidebar-ring">
        <View class="size-(--size-sidebar-count-badge) items-center justify-center rounded-full"
          style={{ backgroundColor: groupTint(group()?.color) }}>
          <Text class="text-(length:--text-label) font-medium text-group-count-foreground"
            style={{ fontFamily: interfaceFont(), lineHeight: token("leading-label"), numberOfLines: 1 }}>
            {hiddenCount() > 99 ? "99+" : `+${hiddenCount()}`}
          </Text>
        </View>
      </Button>
    </If>
  </View>;
}
