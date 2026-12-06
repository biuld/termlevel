import { signal, Text, token, View, type Signal, type ViewRef } from "nsh";
import { Button } from "nsh/base";
import { Menu } from "nsh/desktop";
import { splitHostKey } from "../../hosts";
import { DetailHint, Hint, IconButton } from "../../shared/controls";
import { interfaceFont } from "../../shared/fonts";
import { pathBasename } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { groupColor, groupLine, groupTint } from "../../shared/theme";
import type { WorkingIndicatorKind } from "../../shared/WorkingIndicator";
import type { Tab, Workspace } from "../state";
import type { TabDropAction } from "../workspace-snapshot";
import type { SidebarDrag } from "./drag";
import { SplitCard } from "./GroupRow";
import type { HostRowItem, HostStatusMonitor } from "./host-status";
import { TabRow } from "./TabRow";

/** Built-in `~` default group row for ungrouped sessions and standalone tools under a host. */
export function HomeGroupRow(props: {
  host: () => HostRowItem;
  store: Workspace;
  drag: SidebarDrag;
  expanded: () => boolean;
  indicator: () => WorkingIndicatorKind;
  tabDropAction: Signal<TabDropAction>;
  renameTab: (id: string) => void;
  members: (groupId: string | null) => Tab[];
  splitSessions: () => string[];
  pinnedIds: () => string[];
  unpinnedIds: () => string[];
  appendLine: () => boolean;
  monitor: HostStatusMonitor;
}) {
  const { store, drag, monitor } = props;
  const host = props.host;
  const isLocal = () => host().kind === "local";
  const collapsed = signal(false);
  const badgeHovered = signal(false);
  const badgeCorners = () => ({
    borderRadius: props.expanded() ? token("radius-group-title") : token("height-group-title") / 2,
    borderBottomLeftRadius: token("radius-group-corner"),
  });
  let badgeSize = { width: 0, height: 0 };
  let badgePressStartedInside = true;
  let trigger: ViewRef | undefined;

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

  const allTabIds = () => [...props.splitSessions(), ...props.pinnedIds(), ...props.unpinnedIds()];
  const hasStandaloneEditor = () =>
    isLocal() && store.standaloneEditor().open && store.standaloneEditor().openTabs.length > 0;
  const hasSearchTab = () => isLocal() && !!store.searchTabs()[""]?.open;
  const visibleStandaloneEditor = () =>
    hasStandaloneEditor() && (!collapsed() || (!props.expanded() && store.editorShowing()));
  const visibleSearchTab = () =>
    hasSearchTab() && (!collapsed() || (!props.expanded() && store.workspaceKey() === "" && store.searchShowing()));

  const shownSplit = () => {
    const all = props.splitSessions();
    if (all.length < 2) return [];
    if (collapsed() && props.expanded()) return [];
    if (!props.expanded()) {
      return !store.canvasBlocked() && all.includes(store.activeId() ?? "") ? [store.activeId()!] : [];
    }
    return all;
  };
  const visiblePinned = () => props.pinnedIds().filter((id) =>
    !collapsed() || (!props.expanded() && !store.canvasBlocked() && id === store.activeId()),
  );
  const visibleUnpinned = () => props.unpinnedIds().filter((id) =>
    !collapsed() || (!props.expanded() && !store.canvasBlocked() && id === store.activeId()),
  );
  const hasVisibleBody = () =>
    visibleStandaloneEditor()
    || visibleSearchTab()
    || shownSplit().length > 0
    || visiblePinned().length > 0
    || visibleUnpinned().length > 0
    || props.appendLine();

  const hiddenCount = () => {
    const visibleTabs = new Set([...shownSplit(), ...visiblePinned(), ...visibleUnpinned()]);
    const hiddenTabs = allTabIds().filter((id) => !visibleTabs.has(id)).length;
    const hiddenEditor = hasStandaloneEditor() && !visibleStandaloneEditor() ? 1 : 0;
    const hiddenSearch = hasSearchTab() && !visibleSearchTab() ? 1 : 0;
    return hiddenTabs + hiddenEditor + hiddenSearch;
  };

  const canCreateTerminal = () => isLocal() || host().state === "connected";
  const isDropTarget = () =>
    drag.drop()?.groupId === null && drag.drop()?.homeHostId === host().id;

  function activateHome() {
    if (drag.dragMoved() || drag.dragging()) return;
    if (isLocal()) {
      if (store.workspaceKey() !== "") {
        collapsed.set(false);
        store.selectUngrouped();
        return;
      }
      if (allTabIds().length === 0 && !hasStandaloneEditor() && !hasSearchTab()) {
        store.selectUngrouped();
        return;
      }
      collapsed.update((v) => !v);
      return;
    }
    const ids = allTabIds();
    const active = store.activeId();
    if (ids.length > 0 && (!active || !ids.includes(active))) {
      collapsed.set(false);
      store.select(ids[0]!);
      return;
    }
    if (ids.length > 0) collapsed.update((v) => !v);
    else openMenu();
  }

  function openMenu(position?: { x: number; y: number }) {
    const items: Array<{ label: string; disabled?: boolean; onSelect: () => void }> = [];
    if (isLocal() && store.workspaceKey() !== "") {
      items.push({
        label: "Open workspace",
        onSelect: () => {
          collapsed.set(false);
          store.selectUngrouped();
        },
      });
    }
    items.push({
      label: "New terminal in ~",
      disabled: !canCreateTerminal(),
      onSelect: () => {
        collapsed.set(false);
        store.addTab(null, true, "~", isLocal() ? undefined : host().id);
      },
    });
    void Menu.popup(items, position);
  }

  const terminalCount = () => allTabIds().length;
  const metaText = () => `${terminalCount()} ${terminalCount() === 1 ? "terminal" : "terminals"}`;

  return <View
    testID={isLocal() ? "ungrouped-section" : `ungrouped-section-${host().id}`}
    class="relative mb-2"
    classList={{ "mx-1 py-0.5": props.expanded() }}
  >
    <If when={!props.expanded()}>
      <View class="absolute w-px rounded-sm" style={{ left: 2, top: 2, bottom: 2, backgroundColor: groupLine("gray") }} />
    </If>

    <View
      ref={(ref) => drag.register(`ungrouped:${host().id}`, ref ? { ref, kind: "ungrouped", id: null, hostId: host().id } : null)}
      testID={isLocal() ? "ungrouped-drop" : `ungrouped-drop-${host().id}`}
      class="relative h-(--height-tab) flex-row items-center rounded-(--radius-control)"
      classList={{
        "justify-start gap-1.5 pl-(--inset-group-title) pr-1": props.expanded(),
        "mx-2 justify-center": !props.expanded(),
        "bg-sidebar-accent": isDropTarget(),
      }}
      style={{ marginVertical: props.expanded() ? 0 : 2 }}
    >
      <If when={isDropTarget()}>
        <View testID={`drop-home-${host().id}`} class="absolute inset-0 rounded-(--radius-control) border border-primary"
          style={{ pointerEvents: "none" }} />
      </If>
      <View
        ref={(ref) => { trigger = ref; }}
        testID={isLocal() ? "workspace-ungrouped" : `workspace-ungrouped-${host().id}`}
        role="button"
        accessibilityLabel={`~${isLocal() && store.workspaceKey() === "" ? ", current workspace" : ""}`}
        accessibilityState={{ expanded: allTabIds().length > 0 || hasStandaloneEditor() || hasSearchTab() ? !collapsed() : undefined }}
        captureKeys={["enter", "space"]}
        onKeyDown={(event) => {
          if (event.defaultPrevented && !event.repeat && (event.key === "Enter" || event.key === " ")) activateHome();
        }}
        onLayout={({ bounds }) => { badgeSize = bounds.size; }}
        onPressDown={(event) => { badgePressStartedInside = !event?.position || insideBadge(event.position); }}
        onPress={(event) => {
          if (event?.position && (!badgePressStartedInside || !insideBadge(event.position))) return;
          if (event?.position) trigger?.focus();
          activateHome();
        }}
        onContextMenu={(event) => {
          if (!event.pointerType || insideBadge(event.position)) openMenu(event.pagePosition);
        }}
        onMouseEnter={(event) => badgeHovered.set(insideBadge(event.position))}
        onMouseMove={(event) => badgeHovered.set(insideBadge(event.position))}
        onMouseLeave={() => badgeHovered.set(false)}
        class="relative h-(--height-group-title) min-w-0 shrink flex-row items-center justify-center focus-visible:ring-2 ring-sidebar-ring"
        classList={{ "px-(--padding-group-title)": props.expanded(), "w-(--height-group-title)": !props.expanded() }}
        style={{ ...badgeCorners(), backgroundColor: groupColor("gray") }}
        tooltip={badgeHovered() ? <DetailHint
          title="~"
          meta={isLocal() ? metaText() : host().label}
          path="~"
          detail={!isLocal() ? `${metaText()} · SSH` : undefined}
        /> : undefined}
      >
        <View class="absolute inset-0 bg-group-hover-overlay"
          style={{ ...badgeCorners(), opacity: badgeHovered() ? 1 : 0, pointerEvents: "none" }} />
        <Text class="min-w-0 shrink text-(length:--text-body) text-group-title-foreground"
          classList={{ "font-medium": props.expanded(), "font-semibold": !props.expanded() }}
          style={{ fontFamily: interfaceFont(), lineHeight: token("leading-body"), numberOfLines: 1, pointerEvents: "none" }}>
          ~
        </Text>
      </View>
    </View>

    <If when={hasVisibleBody()}>
      <View style={{
        marginLeft: props.expanded() ? 10 : 0,
        paddingLeft: props.expanded() ? token("gap-group-guide") : 4,
        paddingRight: props.expanded() ? 0 : 4,
        borderLeftWidth: props.expanded() ? 1 : 0,
        borderColor: groupLine("gray"),
      }}>
        <If when={visibleStandaloneEditor()}>
          <View class="group relative my-0.5 h-(--height-tab) flex-row items-center rounded-(--radius-tab) hover:bg-tab-hover"
            classList={{ "w-(--height-tab) self-center": !props.expanded(), "bg-tab-selected hover:bg-tab-selected": store.editorShowing() }}>
            <Button testID="standalone-editor-tab" role="tab" selected={store.editorShowing()}
              accessibilityLabel={`Editor ${pathBasename(splitHostKey(store.standaloneEditor().activePath ?? "").raw)}${store.standaloneUnsaved() ? ", unsaved changes" : ""}`}
              onPress={store.showEditor}
              tooltip={<Hint>{(store.standaloneEditor().openTabs.length > 1
                ? `Editor · ${store.standaloneEditor().openTabs.length} open files`
                : `Editor · ${splitHostKey(store.standaloneEditor().activePath ?? "").raw}`)
                + (store.standaloneUnsaved() ? " (unsaved changes)" : "")}</Hint>}
              class="h-full min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius-tab) focus-visible:ring-2 ring-sidebar-ring"
              style={{ justifyContent: props.expanded() ? "flex-start" : "center", paddingHorizontal: props.expanded() ? 7 : 0 }}>
              <View class="relative shrink-0">
                <Icon name="file" size={token("size-sidebar-icon")} color={token(store.editorShowing() ? "icon-active" : "icon")} />
                <If when={!props.expanded() && store.standaloneUnsaved()}>
                  <View testID="standalone-editor-dirty" class="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-notification-warning"
                    style={{ pointerEvents: "none" }} />
                </If>
              </View>
              <If when={props.expanded()}>
                <Text class="min-w-0 flex-1 text-(length:--text-body) text-sidebar-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
                  {pathBasename(splitHostKey(store.standaloneEditor().activePath ?? "").raw)}
                </Text>
                <If when={store.standaloneUnsaved()}>
                  <View testID="standalone-editor-dirty" class="h-2 w-2 shrink-0 rounded-full bg-notification-warning"
                    style={{ pointerEvents: "none" }} />
                </If>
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

        <If when={visibleSearchTab()}>
          <View class="group relative my-0.5 h-(--height-tab) flex-row items-center rounded-(--radius-tab) hover:bg-tab-hover"
            classList={{ "w-(--height-tab) self-center": !props.expanded(), "bg-tab-selected hover:bg-tab-selected": store.workspaceKey() === "" && store.searchShowing() }}>
            <Button testID="ungrouped-search-tab" role="tab" selected={store.workspaceKey() === "" && store.searchShowing()}
              accessibilityLabel="Search in ~"
              onPress={() => store.showSearchTab("")}
              tooltip={<Hint>Search · ~</Hint>}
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

        <If when={shownSplit().length > 0}>
          <SplitCard groupId={null} store={store} drag={drag} expanded={props.expanded}
            indicator={props.indicator} tabDropAction={props.tabDropAction}
            renameTab={props.renameTab} members={props.members}
            splitSessions={props.splitSessions} hostMonitor={monitor} />
        </If>

        <Each of={visiblePinned()}>{(id) =>
          <TabRow id={id()} store={store} drag={drag} expanded={props.expanded}
            indicator={props.indicator} tabDropAction={props.tabDropAction}
            renameTab={props.renameTab} members={props.members} hostMonitor={monitor} />
        }</Each>

        <Each of={visibleUnpinned()}>{(id) =>
          <TabRow id={id()} store={store} drag={drag} expanded={props.expanded}
            indicator={props.indicator} tabDropAction={props.tabDropAction}
            renameTab={props.renameTab} members={props.members} hostMonitor={monitor} />
        }</Each>

        <If when={props.appendLine()}>
          <View testID="drop-line" accessibilityLabel="Insert terminal" class="mx-3 h-0.5 bg-primary" />
        </If>
      </View>
    </If>

    <If when={!props.expanded() && hiddenCount() > 0}>
      <Button testID={`home-hidden-${host().id}`} accessibilityLabel={`Show ${hiddenCount()} hidden tabs in ~`}
        onPress={() => collapsed.set(false)}
        class="mx-2 my-0.5 h-(--height-tab) items-center justify-center rounded-(--radius-tab) focus-visible:ring-2 ring-sidebar-ring">
        <View class="size-(--size-sidebar-count-badge) items-center justify-center rounded-full"
          style={{ backgroundColor: groupTint("gray") }}>
          <Text class="text-(length:--text-label) font-medium text-group-count-foreground"
            style={{ fontFamily: interfaceFont(), lineHeight: token("leading-label"), numberOfLines: 1 }}>
            {hiddenCount() > 99 ? "99+" : `+${hiddenCount()}`}
          </Text>
        </View>
      </Button>
    </If>
  </View>;
}
