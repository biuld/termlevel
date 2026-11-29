import { cleanup, computed, effect, reduceMotion, Scroll, signal, token, View } from "nsh";
import { Button } from "nsh/base";
import { Menu } from "nsh/desktop";
import { Hosts, type HostStatusInfo } from "termlevel/native";
import { createScrollTooltipHandler, DetailHint, dismissTooltipsOnScroll, Hint } from "../../shared/controls";
import { errorMessage } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { Workspace } from "../state";

type HostVisualState = "connected" | "disconnected" | "error" | "connecting";

interface HostRowItem {
  id: string;
  label: string;
  kind: "local" | "ssh";
  target: string;
  state: HostVisualState;
  sessionCount: number;
  groupCount: number;
  daemonVersion: string | null;
  daemonPid: number | null;
  error: string | null;
  connectStage: string | null;
}

const HOST_POLL_MS = 3000;

function hostIdFromTab(tabId: string, groupHostId?: string): string {
  const sep = tabId.indexOf("::");
  if (sep > 0) return tabId.slice(0, sep);
  return groupHostId && groupHostId !== "local" ? groupHostId : "local";
}

function stateLabel(state: HostVisualState, stage?: string | null): string {
  switch (state) {
    case "connected": return "Connected";
    case "connecting":
      return stage === "auth"
        ? "Waiting for authentication…"
        : stage === "daemon"
          ? "Starting remote termleveld…"
          : "Connecting…";
    case "error": return "Error";
    default: return "Disconnected";
  }
}

function hostDetail(item: HostRowItem, preview: boolean): string | undefined {
  if (item.state === "error" && item.error) return item.error;
  const parts: string[] = [];
  if (preview && item.kind === "local") parts.push("Preview mode");
  else if (item.daemonVersion) parts.push(`termleveld v${item.daemonVersion}`);
  if (item.daemonPid != null) parts.push(`PID ${item.daemonPid}`);
  if (item.state === "connected" || item.sessionCount > 0) {
    parts.push(`${item.sessionCount} ${item.sessionCount === 1 ? "session" : "sessions"}`);
  }
  if (item.groupCount > 0) parts.push(`${item.groupCount} ${item.groupCount === 1 ? "group" : "groups"}`);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function hostMetaStyle(state: HostVisualState) {
  switch (state) {
    case "connected":
      return { tone: "git-added" as const, dot: token("notification-success"), hollow: false };
    case "connecting":
      return { tone: "git-modified" as const, dot: token("git-modified"), hollow: false };
    case "error":
      return { tone: "destructive" as const, dot: token("destructive"), hollow: false };
    default:
      return { tone: "subtle-foreground" as const, dot: token("subtle-foreground"), hollow: true };
  }
}

/** Persistent sidebar footer showing local and remote host health with connect/disconnect controls. */
export function HostsFooter(props: {
  store: Workspace;
  expanded: () => boolean;
  preview: boolean;
  refreshTick?: () => number;
  onManageHosts?: () => void;
  notify?: (level: "info" | "success" | "error", title: string, body: string) => void;
}) {
  const { store } = props;
  const statuses = signal<ReadonlyMap<string, HostStatusInfo>>(new Map());
  const busyIds = signal<ReadonlySet<string>>(new Set());

  function applyStatusList(list: HostStatusInfo[]) {
    const next = new Map<string, HostStatusInfo>();
    for (const item of list) next.set(item.id, item);
    statuses.set(next);
  }

  function refreshStatuses() {
    if (props.preview) return;
    try {
      const result = Hosts.list() as HostStatusInfo[] | Promise<HostStatusInfo[]>;
      if (Array.isArray(result)) {
        applyStatusList(result);
      } else if (result && typeof result.then === "function") {
        void result.then((resolved) => {
          if (Array.isArray(resolved)) applyStatusList(resolved);
        }, () => {
          // Ignore mocked/unavailable host list errors in headless runs.
        });
      }
    } catch {
      // Headless fixtures without a native Hosts binding fall back to workspace counts.
    }
  }

  effect(() => {
    store.settings.hosts();
    store.tabs();
    store.groups();
    props.refreshTick?.();
    refreshStatuses();
  });

  if (!props.preview) {
    const timer = setInterval(refreshStatuses, HOST_POLL_MS);
    cleanup(() => clearInterval(timer));
  }

  const activeHostId = computed(() => {
    const key = store.workspaceKey();
    if (key) {
      const hid = store.group(key)?.hostId;
      return hid && hid !== "local" ? hid : "local";
    }
    const active = store.activeTab();
    if (!active) return "local";
    const gid = active.groupId;
    return hostIdFromTab(active.id, gid ? store.group(gid)?.hostId : undefined);
  });

  const rows = computed<HostRowItem[]>(() => {
    const groupHostById = new Map<string, string>();
    const groupCounts = new Map<string, number>();
    for (const group of store.groups()) {
      const hid = group.hostId && group.hostId !== "local" ? group.hostId : "local";
      groupHostById.set(group.id, hid);
      groupCounts.set(hid, (groupCounts.get(hid) ?? 0) + 1);
    }
    const tabCounts = new Map<string, number>();
    for (const tab of store.tabs()) {
      const hid = hostIdFromTab(tab.id, tab.groupId ? groupHostById.get(tab.groupId) : undefined);
      tabCounts.set(hid, (tabCounts.get(hid) ?? 0) + 1);
    }

    const live = statuses();
    const busy = busyIds();
    const configured = store.settings.hosts();
    const result: HostRowItem[] = [];

    const localInfo = live.get("local");
    const localTabs = tabCounts.get("local") ?? 0;
    const localState: HostVisualState = props.preview
      ? "connected"
      : localInfo?.state === "error"
        ? "error"
        : localInfo?.state === "disconnected"
          ? "disconnected"
          : "connected";
    result.push({
      id: "local",
      label: localInfo?.label || "This Mac",
      kind: "local",
      target: "local",
      state: localState,
      sessionCount: !props.preview && localInfo && localState === "connected"
        ? Math.max(localInfo.sessionCount, localTabs)
        : localTabs,
      groupCount: groupCounts.get("local") ?? 0,
      daemonVersion: localInfo?.daemonVersion ?? null,
      daemonPid: localInfo?.daemonPid ?? null,
      error: localInfo?.error ?? null,
      connectStage: null,
    });

    for (const host of configured) {
      const info = live.get(host.id);
      const remoteTabs = tabCounts.get(host.id) ?? 0;
      const isBusy = busy.has(host.id) || info?.state === "connecting";
      const state: HostVisualState = isBusy
        ? "connecting"
        : props.preview
          ? (remoteTabs > 0 ? "connected" : "disconnected")
          : info?.state === "connected"
            ? "connected"
            : info?.state === "error"
              ? "error"
              : "disconnected";
      const targetText = `ssh ${host.target}${host.port ? `:${host.port}` : ""}`;
      result.push({
        id: host.id,
        label: host.label,
        kind: "ssh",
        target: targetText,
        state,
        sessionCount: state === "connected"
          ? (!props.preview && info ? Math.max(info.sessionCount, remoteTabs) : remoteTabs)
          : 0,
        groupCount: groupCounts.get(host.id) ?? 0,
        daemonVersion: info?.daemonVersion ?? null,
        daemonPid: info?.daemonPid ?? null,
        error: info?.error ?? null,
        connectStage: info?.connectStage ?? null,
      });
    }

    return result;
  });

  const hasRemote = computed(() => rows().length > 1);
  const connectedCount = computed(() => rows().filter((r) => r.state === "connected").length);
  const hasError = computed(() => rows().some((r) => r.state === "error"));

  async function connectHost(item: HostRowItem) {
    if (props.preview || item.kind === "local" || busyIds().has(item.id)) return;
    busyIds.update((prev) => new Set([...prev, item.id]));
    try {
      const info = await Hosts.connect(item.id);
      if (info && typeof info === "object" && "id" in info) {
        statuses.update((prev) => {
          const next = new Map(prev);
          next.set(info.id, info);
          return next;
        });
      }
      refreshStatuses();
    } catch (error) {
      refreshStatuses();
      props.notify?.("error", `Could not connect to ${item.label}`, errorMessage(error, "SSH connection failed."));
    } finally {
      busyIds.update((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
    }
  }

  function disconnectHost(item: HostRowItem) {
    if (props.preview || item.kind === "local" || busyIds().has(item.id)) return;
    try {
      const result = Hosts.disconnect(item.id) as unknown;
      if (result && typeof (result as Promise<unknown>).then === "function") {
        void (result as Promise<unknown>).then(
          () => refreshStatuses(),
          (error: unknown) => {
            props.notify?.("error", `Could not disconnect ${item.label}`, errorMessage(error, "Disconnect failed."));
          },
        );
      } else {
        refreshStatuses();
      }
    } catch (error) {
      props.notify?.("error", `Could not disconnect ${item.label}`, errorMessage(error, "Disconnect failed."));
    }
  }

  function openHostMenu(item: HostRowItem, position?: { x: number; y: number }) {
    const items: Array<{ label: string; disabled?: boolean; onSelect: () => void } | { type: "separator" }> = [];
    if (item.kind === "ssh") {
      if (item.state === "connected") {
        items.push({
          label: "Disconnect",
          disabled: props.preview,
          onSelect: () => disconnectHost(item),
        });
      } else {
        items.push({
          label: item.state === "error" ? "Reconnect" : "Connect",
          disabled: props.preview || item.state === "connecting",
          onSelect: () => { void connectHost(item); },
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

  function StatusDot(dotProps: { state: HostVisualState }) {
    const pulse = () => dotProps.state === "connecting" && !reduceMotion();
    if (dotProps.state === "disconnected") {
      return <View class="h-1.5 w-1.5 shrink-0 rounded-full border border-subtle-foreground" style={{ pointerEvents: "none" }} />;
    }
    const color = () => dotProps.state === "error"
      ? token("destructive")
      : dotProps.state === "connecting"
        ? token("primary")
        : token("notification-success");
    return <View class="h-1.5 w-1.5 shrink-0 rounded-full"
      style={{
        backgroundColor: color(),
        pointerEvents: "none",
        ...(pulse() ? { animationName: "pulse", animationDuration: "1.2s", animationIterationCount: "infinite" } : {}),
      }} />;
  }

  function HostRow(rowProps: { item: HostRowItem }) {
    const item = () => rowProps.item;
    const isActive = () => activeHostId() === item().id;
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

    return <View
      testID={`sidebar-host-${item().id}`}
      onContextMenu={(event) => openHostMenu(item(), event.pagePosition)}
      tooltip={<DetailHint
        title={item().label}
        meta={stateLabel(item().state, item().connectStage)}
        metaTone={metaStyle().tone}
        metaDot={metaStyle().dot}
        metaDotHollow={metaStyle().hollow}
        path={item().target}
        detail={hostDetail(item(), props.preview)}
        detailTone={item().state === "error" ? "destructive" : undefined}
        detailLines={item().state === "error" ? 3 : 1}
      />}
      class="group h-(--height-tree-row) flex-row items-center gap-2 rounded-(--radius-tab) px-2 hover:bg-tab-hover"
    >
      <StatusDot state={item().state} />
      <Type role="label" tone={nameTone()} lines={1}
        class={isActive() ? "min-w-0 flex-1 font-medium" : "min-w-0 flex-1"}>
        {item().label}
      </Type>
      <If when={!isRemote()}>
        <Type testID={`sidebar-host-count-${item().id}`} role="caption"
          tone={item().sessionCount > 0 ? "muted-foreground" : "subtle-foreground"}
          class="shrink-0 tabular-nums">
          {String(item().sessionCount)}
        </Type>
      </If>
      <If when={isRemote()}>
        <View class="relative h-5 w-6 shrink-0 items-center justify-end">
          <If when={item().state === "connecting"}>
            <Type role="caption" tone="git-modified">…</Type>
          </If>
          <If when={item().state === "connected"}>
            <Type testID={`sidebar-host-count-${item().id}`} role="caption"
              tone={item().sessionCount > 0 ? "muted-foreground" : "subtle-foreground"}
              class={canToggle()
                ? "tabular-nums opacity-100 group-hover:opacity-0 group-focus-within:opacity-0"
                : "tabular-nums"}>
              {String(item().sessionCount)}
            </Type>
            <If when={canToggle()}>
              <Button
                testID={`sidebar-host-action-${item().id}`}
                accessibilityLabel={actionLabel()}
                tooltip={<Hint>{actionTooltip()}</Hint>}
                onPress={() => disconnectHost(item())}
                class="absolute right-0 h-5 w-5 items-center justify-center rounded-(--radius-control) opacity-0 hover:bg-control-hover active:bg-control-pressed group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:ring-2 ring-sidebar-ring"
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
                onPress={() => { void connectHost(item()); }}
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
    rows().map((item) => `${item.label}: ${stateLabel(item.state)}`).join(" · "),
  );

  return <View testID="sidebar-hosts" class="shrink-0 border-t border-sidebar-border">
    <If when={props.expanded()}>
      <View class="px-1 pt-1.5 pb-1.5">
        <View class="h-[22px] flex-row items-center justify-between px-2">
          <Type role="label" tone="muted-foreground">HOSTS</Type>
          <View class="flex-row items-center gap-1">
            <If when={hasRemote()}>
              <Type testID="sidebar-hosts-summary" role="caption"
                tone={hasError() ? "destructive" : "subtle-foreground"}
                class="tabular-nums">
                {`${connectedCount()}/${rows().length}`}
              </Type>
            </If>
            <If when={!!props.onManageHosts}>
              <Button
                testID="sidebar-hosts-manage"
                accessibilityLabel="Manage SSH hosts"
                tooltip={<Hint>Manage SSH hosts</Hint>}
                onPress={() => props.onManageHosts?.()}
                class="h-4 w-4 items-center justify-center rounded-(--radius-control) hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring"
              >
                <Icon name="plus" size={11} color={token("subtle-foreground")} />
              </Button>
            </If>
          </View>
        </View>
        <If when={rows().length > 4}>
          <Scroll class="max-h-[104px]" scrollbar={false}
            onWheel={dismissTooltipsOnScroll} onScroll={createScrollTooltipHandler()}>
            <Each of={rows()} key={(item) => item.id}>{(item) => <HostRow item={item()} />}</Each>
          </Scroll>
        </If>
        <If when={rows().length <= 4}>
          <View>
            <Each of={rows()} key={(item) => item.id}>{(item) => <HostRow item={item()} />}</Each>
          </View>
        </If>
      </View>
    </If>
    <If when={!props.expanded()}>
      <View testID="sidebar-hosts-collapsed" class="items-center py-1.5">
        <View
          accessibilityLabel={`Hosts, ${connectedCount()} of ${rows().length} connected`}
          tooltip={<DetailHint
            title="Hosts"
            meta={hasRemote() ? `${connectedCount()}/${rows().length}` : "Local"}
            detail={collapsedSummary()}
            detailLines={2}
          />}
          class="relative h-(--height-tab) w-(--height-tab) items-center justify-center rounded-(--radius-control)"
        >
          <Icon name="hosts" size={token("size-sidebar-icon")}
            color={token(hasError() ? "destructive" : "icon")} />
          <View class="absolute right-1 top-1 h-1.5 w-1.5 rounded-full"
            style={{
              backgroundColor: hasError()
                ? token("destructive")
                : connectedCount() > 0
                  ? token("notification-success")
                  : undefined,
              borderWidth: !hasError() && connectedCount() === 0 ? 1 : 0,
              borderColor: token("subtle-foreground"),
              pointerEvents: "none",
            }} />
        </View>
      </View>
    </If>
  </View>;
}
