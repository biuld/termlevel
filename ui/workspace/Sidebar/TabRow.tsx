import { computed, reduceMotion, Text, token, View, type Signal } from "nsh";
import { Button, Progress } from "nsh/base";
import { DetailHint, IconButton } from "../../shared/controls";
import { programAppName } from "../../shared/notify";
import { idleTerminalAgent, terminalStatusColor, TerminalStatusIcon, type RemoteConnectionState } from "../../shared/TerminalStatusIcon";
import { Type } from "../../shared/type";
import type { WorkingIndicatorKind } from "../../shared/WorkingIndicator";
import { isHomeWorkspaceKey } from "../../hosts";
import { openSidebarTabMenu } from "../sidebar-tab-menu";
import type { Tab, Workspace } from "../state";
import { groupHostId, isRemoteSession, sessionHostId } from "../state";
import type { TabDropAction } from "../workspace-snapshot";
import type { SidebarDrag } from "./drag";
import type { HostStatusMonitor } from "./host-status";

export function TabRow(props: {
  id: string;
  store: Workspace;
  drag: SidebarDrag;
  expanded: () => boolean;
  indicator: () => WorkingIndicatorKind;
  tabDropAction: Signal<TabDropAction>;
  renameTab: (id: string) => void;
  members: (groupId: string | null) => Tab[];
  hostMonitor?: HostStatusMonitor;
}) {
  const { id, store, drag } = props;
  const tab = () => store.tabStructural(id);
  const rt = () => store.tabRuntime(id);
  const active = () => store.activeId() === id && !store.canvasBlocked();
  const shownInLayout = () => store.activeId() !== id && !!store.frameForSession(id);
  const layoutLabel = () => isHomeWorkspaceKey(store.workspaceKey()) ? "Shown in the layout" : "Shown in this group's layout";
  const combining = () => drag.drop()?.combineId === id && drag.dragging() !== id;
  const canSplitCombine = computed(() =>
    combining() && props.tabDropAction() === "split" ? store.splitTabs(drag.dragging() ?? "", id) : false,
  );
  const lineBefore = () => drag.drop()?.combineId == null && drag.drop()?.headerId == null && drag.drop()?.beforeId === id && drag.dragging() !== id;
  const lineAfter = () => {
    const target = drag.drop();
    const current = tab();
    if (!target || target.combineId || target.headerId || target.beforeId || !current || drag.dragging() === id) return false;
    if (current.groupId !== target.groupId || current.pinned !== target.pinned) return false;
    const peers = props.members(current.groupId).filter((item) => item.pinned === current.pinned && item.id !== drag.dragging());
    return peers[peers.length - 1]?.id === id;
  };
  const grouped = () => tab()?.groupId != null && props.expanded();
  const remote = () => {
    const groupId = tab()?.groupId;
    return isRemoteSession(id, groupId ? store.group(groupId) : undefined);
  };
  const tabHostId = () => {
    const fromId = sessionHostId(id);
    if (fromId !== "local") return fromId;
    const groupId = tab()?.groupId;
    return groupId ? groupHostId(store.group(groupId)) : "local";
  };
  const hostRow = () => props.hostMonitor?.rowById(tabHostId());
  const connectionState = (): RemoteConnectionState | undefined => {
    if (rt().state === "missing") return "missing";
    if (!remote()) {
      const hState = hostRow()?.state;
      if (hState === "connecting") return "connecting";
      if (hState === "disconnected" || hState === "error" || rt().state === "disconnected") return "disconnected";
      return undefined;
    }
    const hState = hostRow()?.state;
    if (hState === "connecting") return "connecting";
    if (hState === "disconnected" || hState === "error" || rt().state === "disconnected") return "disconnected";
    return undefined;
  };
  const tabGroupColor = () => {
    const groupId = tab()?.groupId;
    return groupId ? store.group(groupId)?.color ?? "purple" : undefined;
  };
  const status = () => rt().status;
  const progress = () => connectionState() ? undefined : status()?.progress;
  const lineIndeterminate = () => progress()?.indeterminate ?? false;
  const animateLine = () => !!progress()?.animate && !reduceMotion();
  const agent = () => connectionState() ? null : idleTerminalAgent(status());
  const connLabel = () => {
    const conn = connectionState();
    if (conn === "connecting") return remote() ? "Connecting…" : "Reconnecting daemon…";
    if (conn === "disconnected") return remote() ? "Host disconnected" : "Local daemon disconnected";
    if (conn === "missing") return remote() ? "Session ended on remote host" : "Session ended after daemon restart";
    return undefined;
  };
  const summary = () => [tab()?.title ?? "Terminal", connLabel() ?? (agent() ? "Idle" : status()?.label), progress()?.label].filter(Boolean).join(", ");
  const iconName = () => {
    const name = rt().iconName;
    return name && name !== tab()?.title ? name : undefined;
  };
  const contextLabel = () => {
    const context = rt().context;
    if (!context) return undefined;
    const where = context.hostname ?? context.container ?? context.vm;
    return [context.kind || "context", context.user, where, context.comm].filter(Boolean).join(" ");
  };
  const vars = () => {
    const values = rt().userVars ?? [];
    return values.length ? values.slice(0, 3).map((item) => `${item.name}=${item.value}`).join(" ") : undefined;
  };
  const command = () => {
    const value = rt().lastCommand;
    if (!value) return undefined;
    const exit = rt().lastExitCode;
    const text = value.length > 80 ? `${value.slice(0, 79)}…` : value;
    return `$ ${text}${exit != null ? ` (exit ${exit})` : ""}`;
  };
  const detail = () => [
    iconName(), contextLabel(), rt().comment, vars(), command(), agent()?.name ?? programAppName(status()?.app), status()?.detail,
    status()?.pendingCount ? `${status()!.pendingCount} more need attention` : "",
  ].filter(Boolean).join(" · ");
  const tabLabel = () => [summary(), detail(), rt().bell ? "terminal bell" : ""].filter(Boolean).join(", ");
  const lineColor = () => progress()?.state === "error" ? token("destructive")
    : progress()?.state === "pause" ? token("subtle-foreground") : terminalStatusColor("working", tabGroupColor());

  function ProgressLine(lineProps: { compact: boolean }) {
    return <If when={!!progress()}>
      <View class={lineProps.compact ? "mt-0.5 h-0.5 w-3" : "mt-0.5 h-0.5 w-full"}
        style={{ pointerEvents: "none" }} testID={`tab-progress-${id}`}>
        <If when={progress()?.percent != null || lineIndeterminate()}>
          <Progress value={progress()?.percent ?? undefined} indeterminate={lineIndeterminate()}
            accessibilityLabel={progress()?.label}
            class="h-full w-full"
            trackClass="h-full w-full overflow-hidden rounded-full bg-sidebar-border/50"
            indicatorClass={`h-full rounded-full ${lineIndeterminate() ? "w-1/3" : ""}`}
            indicatorStyle={{
              backgroundColor: lineColor(),
              ...(animateLine() ? { animationName: "pulse", animationDuration: "1.2s", animationIterationCount: "infinite" } : {}),
            }} />
        </If>
        <If when={progress()?.percent == null && !lineIndeterminate()}>
          <View accessibilityLabel={progress()?.label}
            class={`h-full w-full overflow-hidden rounded-full ${progress()?.state === "error" ? "bg-destructive/30" : "bg-sidebar-border/50"}`} />
        </If>
      </View>
    </If>;
  }

  return <View testID={`tab-row-${id}`}
    ref={(ref) => drag.register(`tab:${id}`, ref ? { ref, kind: "tab", id } : null)}
    class="group relative my-0.5 h-(--height-tab) flex-row items-center rounded-(--radius-tab) hover:bg-tab-hover"
    classList={{ "mx-1": props.expanded() && !grouped(), "w-(--height-tab) self-center": !props.expanded(), "bg-tab-selected hover:bg-tab-selected": active(), "bg-sidebar-accent": combining() }}
    style={{ opacity: drag.dragging() === id ? 0.45 : 1 }}
    onContextMenu={(e) => { void openSidebarTabMenu(store, id, () => props.renameTab(id), e.pagePosition); }}
    onAuxClick={(event) => { if (event.button === "middle" && !tab()?.pinned) store.requestCloseTab(id); }}
    panActivation={{ activeOffsetY: 8, activeOffsetX: 8 }}
    onResponderGrant={() => drag.start(id)}
    onResponderMove={(event) => drag.track(id, event)}
    onTouchMove={(event) => { if (drag.dragging() === id) drag.track(id, event); }}
    onTouchEnd={() => drag.finish(id)}
    onResponderRelease={() => drag.finish(id)}
    onResponderTerminate={() => drag.release()}
    onPanEnd={(event) => { if (event.cancelled) drag.release(); else drag.finish(id); }}>
    <If when={combining()}>
      <View testID={`drop-tab-${id}`}
        accessibilityLabel={props.tabDropAction() === "split" ? (canSplitCombine() ? "Split with terminal" : "Cannot split terminal") : "Group with terminal"}
        class="absolute inset-0 items-end justify-center rounded-(--radius-tab) border"
        style={{ pointerEvents: "none", borderColor: token(props.tabDropAction() === "split" && !canSplitCombine() ? "destructive" : "ring") }}>
        <View class="rounded-(--radius-control) bg-popover px-1">
          <Type role="caption">{props.tabDropAction() === "split" ? (canSplitCombine() ? "Split" : "Unavailable") : "Group"}</Type>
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
      tooltip={<DetailHint
        title={shownInLayout() ? `${summary()} · ${layoutLabel()}` : summary()}
        detail={detail()}
      />}
      class="h-full min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius-tab) focus-visible:ring-2 ring-sidebar-ring"
      style={{ justifyContent: props.expanded() ? "flex-start" : "center", paddingHorizontal: props.expanded() ? 7 : 0 }}>
      <View class="flex-col items-center">
        <TerminalStatusIcon testID={`tab-status-${id}`} status={status()} group={tabGroupColor()}
          size={token("size-sidebar-icon")}
          pinned={tab()?.pinned} active={active()} connectionState={connectionState()} indicator={props.indicator()} />
        <If when={shownInLayout()}>
          <View accessibilityLabel={layoutLabel()} class="absolute -right-2 top-0 h-1.5 w-1.5 rounded-full bg-icon"
            style={{ pointerEvents: "none" }} />
        </If>
        <If when={!props.expanded()}><ProgressLine compact /></If>
      </View>
      <If when={props.expanded()}>
        <View class="min-w-0 flex-1 flex-col justify-center">
          <Text class="min-w-0 text-(length:--text-body)"
            style={{
              numberOfLines: 1,
              color: token(active()
                ? "tab-selected-foreground"
                : connectionState() === "disconnected" || connectionState() === "missing"
                  ? "muted-foreground"
                  : "sidebar-foreground"),
            }}>{tab()?.title}</Text>
          <ProgressLine compact={false} />
        </View>
      </If>
    </Button>
    <If when={rt().bell}>
      <View accessibilityLabel="Terminal bell" class="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary" style={{ pointerEvents: "none" }} />
    </If>
    <If when={props.expanded()}>
      <View class="flex-row items-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" style={{ opacity: active() ? 1 : undefined }}>
        <If when={remote()}>
          <IconButton icon="detach" label={`Detach ${tab()?.title}`} testID={`detach-${id}`} onPress={() => store.detachTab(id)} />
        </If>
        <IconButton icon="close" label={`Close ${tab()?.title}`} testID={`close-${id}`} onPress={() => store.requestCloseTab(id)} />
      </View>
    </If>
  </View>;
}
