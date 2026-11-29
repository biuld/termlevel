import { computed, reduceMotion, Scroll, token, View } from "nsh";
import { Button } from "nsh/base";
import { Menu } from "nsh/desktop";
import { createScrollTooltipHandler, DetailHint, dismissTooltipsOnScroll, Hint } from "../../shared/controls";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import {
  hostDetail,
  hostMetaStyle,
  hostStateLabel,
  hostStatusIconColor,
  type HostRowItem,
  type HostStatusMonitor,
} from "./host-status";

/** Persistent sidebar footer showing local and remote host health with connect/disconnect controls. */
export function HostsFooter(props: {
  monitor: HostStatusMonitor;
  expanded: () => boolean;
  preview: boolean;
  onManageHosts?: () => void;
}) {
  const { monitor } = props;

  function openHostMenu(item: HostRowItem, position?: { x: number; y: number }) {
    const items: Array<{ label: string; disabled?: boolean; onSelect: () => void } | { type: "separator" }> = [];
    if (item.kind === "ssh") {
      if (item.state === "connected") {
        items.push({
          label: "Disconnect",
          disabled: props.preview,
          onSelect: () => monitor.disconnectHost(item),
        });
      } else {
        items.push({
          label: item.state === "error" ? "Reconnect" : "Connect",
          disabled: props.preview || item.state === "connecting",
          onSelect: () => { void monitor.connectHost(item); },
        });
      }
      items.push({ type: "separator" });
    }
    if (props.onManageHosts) {
      items.push({
        label: "Manage hosts…",
        onSelect: props.onManageHosts,
      });
    }
    if (items.length > 0) void Menu.popup(items, position);
  }

  function HostRow(rowProps: { item: HostRowItem }) {
    const item = () => rowProps.item;
    const isActive = () => monitor.activeHostId() === item().id;
    const isRemote = () => item().kind === "ssh";
    const canToggle = () => isRemote() && !props.preview && item().state !== "connecting";
    const nameTone = () => item().state === "error"
      ? "destructive"
      : isActive()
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
    const metaStyle = () => hostMetaStyle(item().state);
    const pulsing = () => item().state === "connecting" && !reduceMotion();

    return <View
      testID={`sidebar-host-${item().id}`}
      onContextMenu={(event) => openHostMenu(item(), event.pagePosition)}
      tooltip={<DetailHint
        title={item().label}
        meta={hostStateLabel(item().state, item().connectStage)}
        metaTone={metaStyle().tone}
        metaDot={metaStyle().dot}
        metaDotHollow={metaStyle().hollow}
        path={item().target}
        detail={hostDetail(item(), props.preview)}
        detailTone={item().state === "error" ? "destructive" : undefined}
        detailLines={item().state === "error" ? 3 : 1}
      />}
      class="group h-(--height-tree-row) flex-row items-center gap-2 rounded-(--radius-tab) pl-2 pr-1 hover:bg-tab-hover"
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
        class={isActive() ? "min-w-0 flex-1 font-medium" : "min-w-0 flex-1"}>
        {item().label}
      </Type>
      <If when={!isRemote()}>
        <View class="h-5 min-w-5 shrink-0 items-center justify-center">
          <Type testID={`sidebar-host-count-${item().id}`} role="caption"
            tone={item().sessionCount > 0 ? "muted-foreground" : "subtle-foreground"}
            class="tabular-nums">
            {String(item().sessionCount)}
          </Type>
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
            <If when={canToggle()}>
              <Button
                testID={`sidebar-host-action-${item().id}`}
                accessibilityLabel={actionLabel()}
                tooltip={<Hint>{actionTooltip()}</Hint>}
                onPress={() => monitor.disconnectHost(item())}
                class="absolute inset-0 items-center justify-center rounded-(--radius-control) opacity-0 hover:bg-control-hover active:bg-control-pressed group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:ring-2 ring-sidebar-ring"
              >
                <Icon name="power" size={12} color={token("icon")} />
              </Button>
            </If>
          </If>
          <If when={item().state === "disconnected" || item().state === "error"}>
            <If when={canToggle()}>
              <Button
                testID={`sidebar-host-action-${item().id}`}
                accessibilityLabel={actionLabel()}
                tooltip={<Hint>{actionTooltip()}</Hint>}
                onPress={() => { void monitor.connectHost(item()); }}
                class="h-5 w-5 items-center justify-center rounded-(--radius-control) hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring"
              >
                <Icon
                  name={item().state === "error" ? "refresh" : "plug"}
                  size={12}
                  color={token(item().state === "error" ? "destructive" : "subtle-foreground")}
                />
              </Button>
            </If>
            <If when={!canToggle()}>
              <Icon
                name={item().state === "error" ? "alert" : "plug"}
                size={12}
                color={token(item().state === "error" ? "destructive" : "subtle-foreground")}
              />
            </If>
          </If>
        </View>
      </If>
    </View>;
  }

  const collapsedSummary = computed(() =>
    monitor.rows().map((item) => `${item.label}: ${hostStateLabel(item.state)}`).join(" · "),
  );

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
                accessibilityLabel="Manage SSH hosts"
                tooltip={<Hint>Manage SSH hosts</Hint>}
                onPress={() => props.onManageHosts?.()}
                class="h-5 w-5 items-center justify-center rounded-(--radius-control) hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring"
              >
                <Icon name="plus" size={11} color={token("subtle-foreground")} />
              </Button>
            </If>
          </View>
        </View>
        <If when={monitor.rows().length > 4}>
          <Scroll class="max-h-[104px]" scrollbar={false}
            onWheel={dismissTooltipsOnScroll} onScroll={createScrollTooltipHandler()}>
            <Each of={monitor.rows()} key={(item) => item.id}>{(item) => <HostRow item={item()} />}</Each>
          </Scroll>
        </If>
        <If when={monitor.rows().length <= 4}>
          <View>
            <Each of={monitor.rows()} key={(item) => item.id}>{(item) => <HostRow item={item()} />}</Each>
          </View>
        </If>
      </View>
    </If>
    <If when={!props.expanded()}>
      <View testID="sidebar-hosts-collapsed" class="items-center py-1.5">
        <View
          accessibilityLabel={`Hosts, ${monitor.connectedCount()} of ${monitor.rows().length} connected`}
          tooltip={<DetailHint
            title="Hosts"
            meta={monitor.hasRemote() ? `${monitor.connectedCount()}/${monitor.rows().length}` : "Local"}
            detail={collapsedSummary()}
            detailLines={2}
          />}
          class="relative h-(--height-tab) w-(--height-tab) items-center justify-center rounded-(--radius-control)"
        >
          <Icon name="hosts" size={token("size-sidebar-icon")}
            color={token(monitor.hasError() ? "destructive" : "icon")} />
          <View class="absolute right-1 top-1 h-1.5 w-1.5 rounded-full"
            style={{
              backgroundColor: monitor.hasError()
                ? token("destructive")
                : monitor.connectedCount() > 0
                  ? token("notification-success")
                  : undefined,
              borderWidth: !monitor.hasError() && monitor.connectedCount() === 0 ? 1 : 0,
              borderColor: token("subtle-foreground"),
              pointerEvents: "none",
            }} />
        </View>
      </View>
    </If>
  </View>;
}
