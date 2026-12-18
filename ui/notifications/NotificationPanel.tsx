import { computed, Overlay, Scroll, signal, token, View, type ViewRef } from "nsh";
import { Button } from "nsh/base";
import { createScrollTooltipHandler, DialogKeys, dismissTooltipsOnScroll, IconButton, overlaySurfaceClass } from "../shared/controls";
import { Type } from "../shared/type";
import { NotificationRow } from "./NotificationRow";
import { TransferRow } from "./TransferRow";
import { Icon } from "../shared/icons";
import { gitNoticeContext } from "../shared/notify";
import type { TransferStore } from "../transfers";
import { noticeHostId } from "./notifications";
import type { Notice } from "termlevel/native";

export function NotificationPanel(props: {
  anchor: ViewRef;
  windowHeight: number;
  windowWidth: number;
  entries: Notice[];
  transfers?: TransferStore;
  close: () => void;
  clear: () => void;
  dismiss: (id: string) => void;
  sessionTitle: (id: string) => string | undefined;
  /** True when the open tab has an explicit user rename that overrides historical OSC titles. */
  sessionCustomTitle?: (id: string) => boolean;
  /** Short directory or group label, used only when two open terminals share a title. */
  sessionDetail: (id: string) => string;
  hostLabel?: (hostId: string) => string | undefined;
  select: (id: string) => void;
  groupOpen?: (id: string) => boolean;
  openGit?: (groupId: string) => void;
}) {
  const baseTitle = (entry: Notice) => {
    const id = entry.sessionId;
    if (!id) return "";
    const liveTitle = props.sessionTitle(id);
    if (liveTitle != null && props.sessionCustomTitle?.(id)) {
      return liveTitle || entry.sourceTitle || "Terminal";
    }
    return entry.sourceTitle || (liveTitle != null ? liveTitle || "Terminal" : "");
  };

  // O(N) map from display title to distinct session IDs sharing that title.
  const sharedTitles = computed(() => {
    const owners = new Map<string, Set<string>>();
    for (const entry of props.entries) {
      const id = entry.sessionId;
      if (!id) continue;
      const base = baseTitle(entry);
      if (!base) continue;
      let set = owners.get(base);
      if (!set) {
        set = new Set<string>();
        owners.set(base, set);
      }
      set.add(id);
    }
    const shared = new Set<string>();
    for (const [title, ids] of owners) {
      if (ids.size > 1) shared.add(title);
    }
    return shared;
  });

  const sourceLabel = (entry: Notice) => {
    if (entry.git) return gitNoticeContext(entry.git) || "Git";
    const id = entry.sessionId;
    if (!id) return undefined;
    const open = props.sessionTitle(id) != null;
    const base = baseTitle(entry);
    // A closed session keeps the title from when the notice arrived. Navigation stays off.
    if (!open) return base || undefined;
    const detail = sharedTitles().has(base) ? props.sessionDetail(id) : "";
    return detail && !base.endsWith(detail) ? `${base} · ${detail}` : base;
  };
  const sourceOpen = (entry: Notice) => entry.git
    ? !!entry.git.groupId && (props.groupOpen?.(entry.git.groupId) ?? false)
    : !!entry.sessionId && props.sessionTitle(entry.sessionId) != null;

  const transferTasks = () => props.transfers?.tasks() ?? [];
  const totalCount = () => transferTasks().length + props.entries.length;
  const hasClearable = () => props.entries.length > 0 || (props.transfers?.finishedCount() ?? 0) > 0;
  const topKeys = () => [
    ...transferTasks().map((task) => `transfer:${task.id}`),
    ...props.entries.map((entry) => entry.id),
  ].slice(0, 3);

  const heightMap = new Map<string, number>();
  const heightVersion = signal(0);
  const contentHeight = () => {
    heightVersion();
    return topKeys().reduce((sum, key) => sum + (heightMap.get(key) ?? token("height-notification-estimate")), 0);
  };
  function recordHeight(key: string, height: number) {
    if (height <= 0 || heightMap.get(key) === height) return;
    heightMap.set(key, height);
    if (heightMap.size > totalCount() + 16) {
      const active = new Set([
        ...transferTasks().map((task) => `transfer:${task.id}`),
        ...props.entries.map((item) => item.id),
      ]);
      for (const existing of heightMap.keys()) {
        if (!active.has(existing)) heightMap.delete(existing);
      }
    }
    // Only top-3 rows affect the scroll viewport estimate.
    if (topKeys().includes(key)) {
      heightVersion.update((v) => v + 1);
    }
  }

  const footerSummary = () => {
    const tCount = transferTasks().length;
    const active = props.transfers?.activeCount() ?? 0;
    const nCount = props.entries.length;
    const parts: string[] = [];
    if (tCount > 0) {
      parts.push(active > 0
        ? `${active} active ${active === 1 ? "transfer" : "transfers"}`
        : `${tCount} ${tCount === 1 ? "transfer" : "transfers"}`);
    }
    if (nCount > 0 || tCount === 0) {
      parts.push(`${nCount} / 100 kept this launch`);
    }
    if (totalCount() > 3) parts.push("Scroll for more");
    return parts.join(" · ");
  };

  return <Overlay testID="notification-panel" role="dialog" accessibilityLabel="Notifications"
    anchor={props.anchor} placement="bottom" align="end" offset={8} margin={8}
    onPressOutside={props.close} onCancel={props.close}
    class={`w-(--width-notifications) ${overlaySurfaceClass}`}
    style={{ maxWidth: Math.max(0, props.windowWidth - 16), boxShadow: [{ x: 0, y: 8, blur: 24, color: token("panel-shadow") }] }}>
    <DialogKeys dismiss={props.close} />
    <View class="h-(--height-toolbar) flex-row items-center gap-2 border-b border-border px-3">
      <Icon name="bell" size={16} /><Type role="body" class="flex-1 font-semibold">Notifications</Type>
      <Button testID="notifications-clear" disabled={!hasClearable()}
        onPress={() => { props.clear(); props.transfers?.clearFinished(); }}
        class="rounded-(--radius-control) px-2 py-1 hover:bg-control-hover">
        <Type role="label">Clear all</Type>
      </Button>
      <IconButton icon="close" label="Close notifications" onPress={props.close} />
    </View>
    <If when={totalCount() === 0}>
      <View testID="notifications-empty" class="items-center gap-2 px-4 py-6">
        <View class="h-10 w-10 items-center justify-center rounded-full bg-muted"><Icon name="bell" size={20} /></View>
        <Type role="body" class="font-semibold">No notifications</Type>
        <Type role="caption">Terminal messages, file transfers and app warnings will appear here.</Type>
      </View>
    </If>
    <If when={totalCount() > 0}>
      <Scroll testID="notifications-history" scrollbar={true}
        onWheel={dismissTooltipsOnScroll} onScroll={createScrollTooltipHandler()}
        style={{ height: Math.min(contentHeight(), token("height-notifications-max"), Math.max(64, props.windowHeight - token("height-titlebar") - token("height-toolbar") - token("height-notifications-footer") - 2 * token("gap-pane") - 2)) }}>
        <View>
          <Each of={transferTasks()} key={task => task.id}>{(task) =>
            <View testID={`transfer-row-${task().id}`} class="border-b border-border"
              onLayout={({ bounds }) => recordHeight(`transfer:${task().id}`, bounds.size.height)}>
              <TransferRow task={task()}
                hostLabel={(() => {
                  const hid = task().hostId;
                  return hid && hid !== "local" ? props.hostLabel?.(hid) ?? hid : undefined;
                })()}
                onCancel={() => props.transfers?.cancel(task().id)}
                onRetry={() => props.transfers?.retry(task().id)}
                onDismiss={() => props.transfers?.dismiss(task().id)}
                onReveal={(path) => props.transfers?.revealLocal(path)} />
            </View>
          }</Each>
          <Each of={props.entries} key={entry => entry.id}>{(entry) =>
            <View testID={`notification-${entry().id}`} class="border-b border-border"
              onLayout={({ bounds }) => recordHeight(entry().id, bounds.size.height)}>
              <NotificationRow entry={entry()}
                hostLabel={(() => {
                  const hid = noticeHostId(entry());
                  return hid !== "local" ? props.hostLabel?.(hid) ?? hid : undefined;
                })()}
                sourceTitle={sourceLabel(entry())} sourceOpen={sourceOpen(entry())}
                dismiss={() => props.dismiss(entry().id)} select={() => {
                  const current = entry();
                  if (!sourceOpen(current)) return;
                  if (current.git) props.openGit?.(current.git.groupId);
                  else if (current.sessionId) props.select(current.sessionId);
                }} />
            </View>
          }</Each>
        </View>
      </Scroll>
      <View class="h-(--height-notifications-footer) justify-center border-t border-border px-3">
        <Type role="caption">{footerSummary()}</Type>
      </View>
    </If>
  </Overlay>;
}
