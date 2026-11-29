import { computed, Overlay, Scroll, signal, token, View, type ViewRef } from "nsh";
import { Button } from "nsh/base";
import { createScrollTooltipHandler, DialogKeys, dismissTooltipsOnScroll, IconButton, overlaySurfaceClass } from "../shared/controls";
import { Type } from "../shared/type";
import { NotificationRow } from "./NotificationRow";
import { Icon } from "../shared/icons";
import { gitNoticeContext } from "../shared/notify";
import { noticeHostId } from "./notifications";
import type { Notice } from "termlevel/native";

export function NotificationPanel(props: {
  anchor: ViewRef;
  windowHeight: number;
  windowWidth: number;
  entries: Notice[];
  close: () => void;
  clear: () => void;
  dismiss: (id: string) => void;
  sessionTitle: (id: string) => string | undefined;
  /** Short directory or group label, used only when two open terminals share a title. */
  sessionDetail: (id: string) => string;
  hostLabel?: (hostId: string) => string | undefined;
  select: (id: string) => void;
  groupOpen?: (id: string) => boolean;
  openGit?: (groupId: string) => void;
}) {
  // O(N) map from display title to distinct session IDs sharing that title.
  const sharedTitles = computed(() => {
    const owners = new Map<string, Set<string>>();
    for (const entry of props.entries) {
      const id = entry.sessionId;
      if (!id) continue;
      const base = entry.sourceTitle || props.sessionTitle(id);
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
    const base = entry.sourceTitle || (open ? props.sessionTitle(id) || "Terminal" : "");
    // A closed session keeps the title from when the notice arrived. Navigation stays off.
    if (!open) return base || undefined;
    const detail = sharedTitles().has(base) ? props.sessionDetail(id) : "";
    return detail && !base.endsWith(detail) ? `${base} · ${detail}` : base;
  };
  const sourceOpen = (entry: Notice) => entry.git
    ? !!entry.git.groupId && (props.groupOpen?.(entry.git.groupId) ?? false)
    : !!entry.sessionId && props.sessionTitle(entry.sessionId) != null;

  const heightMap = new Map<string, number>();
  const heightVersion = signal(0);
  const contentHeight = () => {
    heightVersion();
    return props.entries.slice(0, 3).reduce((sum, entry) => sum + (heightMap.get(entry.id) ?? token("height-notification-estimate")), 0);
  };
  function recordHeight(id: string, height: number) {
    if (height <= 0 || heightMap.get(id) === height) return;
    heightMap.set(id, height);
    if (heightMap.size > props.entries.length + 16) {
      const active = new Set(props.entries.map((item) => item.id));
      for (const key of heightMap.keys()) {
        if (!active.has(key)) heightMap.delete(key);
      }
    }
    // Only top-3 rows affect the scroll viewport estimate.
    if (props.entries.slice(0, 3).some((entry) => entry.id === id)) {
      heightVersion.update((v) => v + 1);
    }
  }

  return <Overlay testID="notification-panel" role="dialog" accessibilityLabel="Notifications"
    anchor={props.anchor} placement="bottom" align="end" offset={8} margin={8}
    onPressOutside={props.close} onCancel={props.close}
    class={`w-(--width-notifications) ${overlaySurfaceClass}`}
    style={{ maxWidth: Math.max(0, props.windowWidth - 16), boxShadow: [{ x: 0, y: 8, blur: 24, color: token("panel-shadow") }] }}>
    <DialogKeys dismiss={props.close} />
    <View class="h-(--height-toolbar) flex-row items-center gap-2 border-b border-border px-3">
      <Icon name="bell" size={16} /><Type role="body" class="flex-1 font-semibold">Notifications</Type>
      <Button testID="notifications-clear" disabled={!props.entries.length} onPress={props.clear} class="rounded-(--radius-control) px-2 py-1 hover:bg-control-hover">
        <Type role="label">Clear all</Type>
      </Button>
      <IconButton icon="close" label="Close notifications" onPress={props.close} />
    </View>
    <If when={!props.entries.length}>
      <View testID="notifications-empty" class="items-center gap-2 px-4 py-6">
        <View class="h-10 w-10 items-center justify-center rounded-full bg-muted"><Icon name="bell" size={20} /></View>
        <Type role="body" class="font-semibold">No notifications</Type>
        <Type role="caption">Terminal messages and app warnings will appear here.</Type>
      </View>
    </If>
    <If when={props.entries.length > 0}>
      <Scroll testID="notifications-history" scrollbar={true}
        onWheel={dismissTooltipsOnScroll} onScroll={createScrollTooltipHandler()}
        style={{ height: Math.min(contentHeight(), token("height-notifications-max"), Math.max(64, props.windowHeight - token("height-titlebar") - token("height-toolbar") - token("height-notifications-footer") - 2 * token("gap-pane") - 2)) }}>
        <View>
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
        <Type role="caption">{props.entries.length} / 100 kept this launch{props.entries.length > 3 ? " · Scroll for more" : ""}</Type>
      </View>
    </If>
  </Overlay>;
}
