import { reduceMotion, Scroll, token, View } from "nsh";
import { Button } from "nsh/base";
import { Menu } from "nsh/desktop";
import { createScrollTooltipHandler, DetailHint, dismissTooltipsOnScroll, Hint } from "../../shared/controls";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import {
  hostDetail,
  hostMetaStyle,
  hostRouteLabel,
  hostStateLabel,
  hostStatusIconColor,
  hostTooltipMeta,
  hostTooltipPath,
  type HostRowItem,
  type HostStatusMonitor,
} from "./host-status";

/** Persistent bottom host switcher showing local and remote host health and switching the active host view. */
export function HostsFooter(props: {
  rows: () => HostRowItem[];
  selectedHostId: () => string;
  onSelectHost: (hostId: string) => void;
  onOpenHomeWorkspace?: () => void;
  onNewTerminalInHome: (hostId: string) => void;
  monitor: HostStatusMonitor;
  expanded: () => boolean;
  preview: boolean;
  onManageHosts?: () => void;
  activeForwardsForHost?: (hostId: string) => number;
  onPortForwards?: (hostId: string) => void;
}) {
  const { monitor } = props;

  function openHostMenu(item: HostRowItem, position?: { x: number; y: number }) {
    const canSpawn = item.kind === "local" || item.state === "connected";
    const items: Array<{ label: string; disabled?: boolean; destructive?: boolean; onSelect: () => void } | { type: "separator" }> = [
      ...(item.kind === "local" && props.onOpenHomeWorkspace
        ? [{ label: "Open ~ workspace", onSelect: props.onOpenHomeWorkspace }]
        : []),
      {
        label: "New terminal in ~",
        disabled: !canSpawn,
        onSelect: () => props.onNewTerminalInHome(item.id),
      },
    ];
    if (item.kind === "local") {
      if (item.state !== "connected") {
        items.push({ type: "separator" });
        items.push({
          label: item.state === "connecting" ? "Reconnecting…" : "Reconnect daemon",
          disabled: props.preview || item.state === "connecting",
          onSelect: () => { void monitor.connectHost(item); },
        });
      }
    } else {
      if (props.onPortForwards) {
        items.push({ type: "separator" });
        items.push({
          label: "Port Forwarding…",
          onSelect: () => props.onPortForwards?.(item.id),
        });
      }
      items.push({ type: "separator" });
      if (item.state === "connected") {
        items.push({
          label: "Disconnect",
          destructive: true,
          disabled: props.preview,
          onSelect: () => monitor.disconnectHost(item),
        });
      } else {
        items.push({
          label: item.state === "error" || item.connectionLost ? "Reconnect" : "Connect",
          disabled: props.preview || item.state === "connecting",
          onSelect: () => { void monitor.connectHost(item); },
        });
      }
    }
    if (props.onManageHosts) {
      items.push({ type: "separator" });
      items.push({
        label: "Manage hosts…",
        onSelect: props.onManageHosts,
      });
    }
    void Menu.popup(items, position);
  }

  function hostTooltip(item: HostRowItem) {
    const metaStyle = hostMetaStyle(item.state, item.transportMode);
    return <DetailHint
      title={item.label}
      meta={hostTooltipMeta(item)}
      metaTone={metaStyle.tone}
      metaDot={metaStyle.dot}
      metaDotHollow={metaStyle.hollow}
      path={hostTooltipPath(item)}
      detail={hostDetail(item, props.preview)}
      detailTone={item.state === "error" ? "destructive" : undefined}
      detailLines={item.state === "error" ? 3 : 1}
    />;
  }

  function HostRow(rowProps: { item: () => HostRowItem }) {
    const item = rowProps.item;
    const isSelected = () => props.selectedHostId() === item().id;
    const isRemote = () => item().kind !== "local";
    const routeMode = () => isRemote() && item().state === "connected" ? item().transportMode ?? null : null;
    const canToggle = () => isRemote() && !props.preview && item().state !== "connecting";
    const nameTone = () => item().state === "error"
      ? "destructive"
      : isSelected()
        ? "foreground"
        : "muted-foreground";
    const actionLabel = () => item().state === "connected"
      ? `Disconnect ${item().label}`
      : item().state === "error"
        ? `Reconnect ${item().label}`
        : `Connect to ${item().label}`;
    const actionTooltip = () => item().state === "connected"
      ? "Disconnect · remote sessions keep running"
      : item().state === "error"
        ? "Reconnect"
        : "Connect";
    const pulsing = () => item().state === "connecting" && !reduceMotion();
    const rowA11yLabel = () => {
      const route = hostRouteLabel(routeMode());
      const state = hostStateLabel(item().state, item().connectStage, item().reconnecting, item().reconnectAttempt, item().reconnectMaxAttempts);
      return route ? `${item().label}, ${state}, ${route}` : `${item().label}, ${state}`;
    };

    return <View
      testID={`sidebar-host-${item().id}`}
      onContextMenu={(event) => openHostMenu(item(), event.pagePosition)}
      tooltip={hostTooltip(item())}
      class="group h-(--height-tree-row) flex-row items-center gap-1 rounded-(--radius-tab) pl-2 pr-1 hover:bg-tab-hover"
      classList={{ "bg-tab-selected hover:bg-tab-selected": isSelected() }}
    >
      <Button
        testID={`sidebar-host-select-${item().id}`}
        role="tab"
        selected={isSelected()}
        accessibilityLabel={rowA11yLabel()}
        onPress={() => props.onSelectHost(item().id)}
        class="h-full min-w-0 flex-1 flex-row items-center gap-1.5 rounded-(--radius-tab) focus-visible:ring-2 ring-sidebar-ring"
      >
        <View
          testID={`sidebar-host-icon-${item().id}`}
          class="h-4 w-4 shrink-0 items-center justify-center"
          style={{
            pointerEvents: "none",
            opacity: item().state === "disconnected" ? 0.65 : 1,
            ...(pulsing() ? { animationName: "pulse", animationDuration: "1.2s", animationIterationCount: "infinite" } : {}),
          }}
        >
          <Icon name={item().icon} size={13} color={hostStatusIconColor(item().state)} />
        </View>
        <Type role="label" tone={nameTone()} lines={1}
          class={isSelected() ? "min-w-0 flex-1 font-medium" : "min-w-0 flex-1"}>
          {item().label}
        </Type>
        <If when={isRemote() && (props.activeForwardsForHost?.(item().id) ?? 0) > 0}>
          <View
            testID={`sidebar-host-forwards-${item().id}`}
            class="h-4 shrink-0 flex-row items-center gap-0.5 rounded-(--radius-control) border border-border bg-chrome px-1"
            style={{ pointerEvents: "none" }}
          >
            <Icon name="portForward" size={9} color={token("notification-success")} />
            <Type role="caption" tone="git-added" class="font-medium tabular-nums" lines={1}>
              {String(props.activeForwardsForHost?.(item().id) ?? 0)}
            </Type>
          </View>
        </If>
        <If when={routeMode() !== null}>
          <View
            testID={`sidebar-host-route-${item().id}`}
            class={routeMode() === "direct"
              ? "h-4 shrink-0 flex-row items-center gap-0.5 rounded-(--radius-control) border border-notification-success/30 bg-notification-success/10 px-1"
              : "h-4 shrink-0 flex-row items-center gap-0.5 rounded-(--radius-control) border border-notification-warning/35 bg-notification-warning/10 px-1"}
            style={{ pointerEvents: "none" }}
          >
            <Icon
              name={routeMode() === "direct" ? "routeDirect" : "routeRelay"}
              size={9}
              color={token(routeMode() === "direct" ? "notification-success" : "notification-warning")}
            />
            <Type
              role="caption"
              tone={routeMode() === "direct" ? "git-added" : "git-modified"}
              class="font-medium"
              lines={1}
            >
              {routeMode() === "direct" ? "Direct" : "Relay"}
            </Type>
          </View>
        </If>
      </Button>
      <If when={!isRemote()}>
        <View class="h-5 min-w-5 shrink-0 items-center justify-center">
          <If when={item().state === "connecting"}>
            <Type role="caption" tone="git-modified">…</Type>
          </If>
          <If when={item().state === "connected"}>
            <Type testID={`sidebar-host-count-${item().id}`} role="caption"
              tone={item().sessionCount > 0 ? "muted-foreground" : "subtle-foreground"}
              class="tabular-nums">
              {String(item().sessionCount)}
            </Type>
          </If>
          <If when={!props.preview && (item().state === "disconnected" || item().state === "error")}>
            <Button
              testID={`sidebar-host-action-${item().id}`}
              accessibilityLabel={`Reconnect ${item().label}`}
              tooltip={<Hint>Reconnect local daemon</Hint>}
              onPress={() => { void monitor.connectHost(item()); }}
              class="h-5 w-5 items-center justify-center rounded-(--radius-control) hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring"
            >
              <Icon name="refresh" size={12} color={token(item().state === "error" ? "destructive" : "git-modified")} />
            </Button>
          </If>
        </View>
      </If>
      <If when={isRemote()}>
        <View class="relative h-5 min-w-5 shrink-0 items-center justify-center">
          <If when={item().state === "connecting"}>
            <Type role="caption" tone="git-modified">…</Type>
          </If>
          <If when={item().state === "connected"}>
            <View
              class={canToggle()
                ? "items-center justify-center opacity-100 group-hover:opacity-0 group-focus-within:opacity-0"
                : "items-center justify-center"}
              style={{ pointerEvents: "none" }}
            >
              <Type testID={`sidebar-host-count-${item().id}`} role="caption"
                tone={item().sessionCount > 0 ? "muted-foreground" : "subtle-foreground"}
                class="tabular-nums">
                {String(item().sessionCount)}
              </Type>
            </View>
          </If>
          <If when={canToggle()}>
            <Button
              testID={`sidebar-host-action-${item().id}`}
              accessibilityLabel={actionLabel()}
              tooltip={<Hint>{actionTooltip()}</Hint>}
              onPress={() => {
                if (item().state === "connected") monitor.disconnectHost(item());
                else void monitor.connectHost(item());
              }}
              class={item().state === "connected"
                ? "absolute inset-0 items-center justify-center rounded-(--radius-control) opacity-0 hover:bg-control-hover active:bg-control-pressed group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:ring-2 ring-sidebar-ring"
                : "h-5 w-5 items-center justify-center rounded-(--radius-control) hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring"}
            >
              <Icon
                name={item().state === "connected" ? "power" : item().state === "error" ? "refresh" : "plug"}
                size={12}
                color={token(item().state === "connected" ? "icon" : item().state === "error" ? "destructive" : "subtle-foreground")}
              />
            </Button>
          </If>
          <If when={!canToggle() && (item().state === "disconnected" || item().state === "error")}>
            <Icon
              name={item().state === "error" ? "alert" : "plug"}
              size={12}
              color={token(item().state === "error" ? "destructive" : "subtle-foreground")}
            />
          </If>
        </View>
      </If>
    </View>;
  }

  function CollapsedHostItem(rowProps: { item: () => HostRowItem }) {
    const item = rowProps.item;
    const isSelected = () => props.selectedHostId() === item().id;
    const pulsing = () => item().state === "connecting" && !reduceMotion();
    const routeMode = () => item().kind !== "local" && item().state === "connected" ? item().transportMode ?? null : null;
    return <Button
      testID={`sidebar-host-collapsed-${item().id}`}
      role="tab"
      selected={isSelected()}
      accessibilityLabel={`${item().label}, ${hostTooltipMeta(item())}`}
      onPress={() => props.onSelectHost(item().id)}
      onContextMenu={(event) => openHostMenu(item(), event.pagePosition)}
      tooltip={hostTooltip(item())}
      class="relative my-0.5 h-(--height-tab) w-(--height-tab) items-center justify-center rounded-(--radius-tab) hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring"
      classList={{ "bg-tab-selected hover:bg-tab-selected": isSelected() }}
    >
      <View
        style={{
          pointerEvents: "none",
          opacity: item().state === "disconnected" ? 0.65 : 1,
          ...(pulsing() ? { animationName: "pulse", animationDuration: "1.2s", animationIterationCount: "infinite" } : {}),
        }}
      >
        <Icon name={item().icon} size={15} color={hostStatusIconColor(item().state)} />
      </View>
      <If when={routeMode() !== null}>
        <View
          testID={`sidebar-host-collapsed-route-${item().id}`}
          class={routeMode() === "direct"
            ? "absolute rounded-full bg-notification-success"
            : "absolute rounded-full bg-notification-warning"}
          style={{ width: 5, height: 5, right: 4, bottom: 4, pointerEvents: "none" }}
        />
      </If>
    </Button>;
  }

  return <View testID="sidebar-hosts" class="shrink-0 border-t border-sidebar-border">
    <If when={props.expanded()}>
      <View class="px-1 pt-1.5 pb-1.5">
        <View class="h-[22px] flex-row items-center justify-between pl-2 pr-1">
          <Type role="label" tone="muted-foreground">HOSTS</Type>
          <View class="flex-row items-center gap-1">
            <If when={monitor.hasRemote()}>
              <Type testID="sidebar-hosts-summary" role="caption"
                tone={monitor.hasError() ? "destructive" : "subtle-foreground"}
                class="tabular-nums">
                {`${monitor.connectedCount()}/${monitor.rows().length}`}
              </Type>
            </If>
            <If when={!!props.onManageHosts}>
              <Button
                testID="sidebar-hosts-manage"
                accessibilityLabel="Manage hosts"
                tooltip={<Hint>Manage hosts</Hint>}
                onPress={() => props.onManageHosts?.()}
                class="h-5 w-5 items-center justify-center rounded-(--radius-control) hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring"
              >
                <Icon name="plus" size={11} color={token("subtle-foreground")} />
              </Button>
            </If>
          </View>
        </View>
        <If when={props.rows().length > 4}>
          <Scroll class="max-h-[104px]" scrollbar={false} fadingEdgeLength={10}
            onWheel={dismissTooltipsOnScroll} onScroll={createScrollTooltipHandler()}>
            <Each of={props.rows()} key={(item) => item.id}>{(item) => <HostRow item={item} />}</Each>
          </Scroll>
        </If>
        <If when={props.rows().length <= 4}>
          <View>
            <Each of={props.rows()} key={(item) => item.id}>{(item) => <HostRow item={item} />}</Each>
          </View>
        </If>
      </View>
    </If>
    <If when={!props.expanded()}>
      <View testID="sidebar-hosts-collapsed" class="items-center py-1">
        <If when={props.rows().length > 4}>
          <Scroll class="max-h-[124px]" scrollbar={false} fadingEdgeLength={10}
            onWheel={dismissTooltipsOnScroll} onScroll={createScrollTooltipHandler()}>
            <View class="items-center">
              <Each of={props.rows()} key={(item) => item.id}>{(item) => <CollapsedHostItem item={item} />}</Each>
            </View>
          </Scroll>
        </If>
        <If when={props.rows().length <= 4}>
          <Each of={props.rows()} key={(item) => item.id}>{(item) => <CollapsedHostItem item={item} />}</Each>
        </If>
      </View>
    </If>
  </View>;
}
