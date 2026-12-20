import { Text, token, View } from "nsh";
import { Button } from "nsh/base";
import { Hint, IconButton } from "../shared/controls";
import { Icon } from "../shared/icons";
import { groupColor } from "../shared/theme";
import type { Workspace } from "./state";

export function filesTabVisible(store: Workspace, id: string, expanded: boolean): boolean {
  if (!store.files()[id]?.open) return false;
  return !store.group(id)?.collapsed || (!expanded && store.workspaceKey() === id && store.filesShowing());
}

export function searchTabVisible(store: Workspace, id: string, expanded: boolean): boolean {
  if (!store.searchTabs()[id]?.open) return false;
  return !store.group(id)?.collapsed || (!expanded && store.workspaceKey() === id && store.searchShowing());
}

export function hiddenToolCount(store: Workspace, id: string, expanded: boolean): number {
  const filesHidden = (store.files()[id]?.open ? 1 : 0) - (filesTabVisible(store, id, expanded) ? 1 : 0);
  const searchHidden = (store.searchTabs()[id]?.open ? 1 : 0) - (searchTabVisible(store, id, expanded) ? 1 : 0);
  return filesHidden + searchHidden;
}

/** Per-group Editor and ephemeral Search tool tabs in the Sessions sidebar. */
export function ToolTabs(props: { store: Workspace; id: string; expanded: boolean }) {
  const store = props.store;
  const id = props.id;
  const filesShown = () => filesTabVisible(store, id, props.expanded);
  const filesActive = () => store.workspaceKey() === id && store.filesShowing() && !store.session.activeWorktreeFor(id);
  const filesDirty = () => store.groupHasUnsaved(id);
  const searchShown = () => searchTabVisible(store, id, props.expanded);
  const searchActive = () => store.workspaceKey() === id && store.searchShowing();

  return <>
    <If when={filesShown()}>
      <View class="group relative my-0.5 h-(--height-tab) flex-row items-center rounded-(--radius-tab) hover:bg-tab-hover"
        classList={{ "w-(--height-tab) self-center": !props.expanded, "bg-tab-selected hover:bg-tab-selected": filesActive() }}
        onAuxClick={(event) => { if (event.button === "middle") store.closeFiles(id); }}>
        <Button testID={`files-tab-${id}`} role="tab" selected={filesActive()}
          accessibilityLabel={`Editor in ${store.groupTitle(id)}${filesDirty() ? ", unsaved changes" : ""}`}
          onPress={() => { store.session.setActiveWorktree(id, null); store.openFiles(id); }}
          tooltip={<Hint>{`Editor · ${store.groupTitle(id)}${filesDirty() ? " (unsaved changes)" : ""}`}</Hint>}
          class="h-full min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius-tab) focus-visible:ring-2 ring-sidebar-ring"
          style={{ justifyContent: props.expanded ? "flex-start" : "center", paddingHorizontal: props.expanded ? 7 : 0 }}>
          <View class="relative shrink-0">
            <Icon name="files" size={token("size-sidebar-icon")} color={groupColor(store.group(id)?.color)} />
            <If when={!props.expanded && filesDirty()}>
              <View testID={`files-tab-dirty-${id}`} class="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-notification-warning"
                style={{ pointerEvents: "none" }} />
            </If>
          </View>
          <If when={props.expanded}>
            <Text class="min-w-0 flex-1 text-(length:--text-body) text-sidebar-foreground">Editor</Text>
            <If when={filesDirty()}>
              <View testID={`files-tab-dirty-${id}`} class="h-2 w-2 shrink-0 rounded-full bg-notification-warning"
                style={{ pointerEvents: "none" }} />
            </If>
          </If>
        </Button>
        <If when={props.expanded}><View class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          style={{ opacity: filesActive() ? 1 : undefined }}>
          <IconButton icon="close" label="Close Editor" testID={`close-files-${id}`} onPress={() => store.closeFiles(id)} />
        </View></If>
      </View>
    </If>
    <If when={searchShown()}>
      <View class="group relative my-0.5 h-(--height-tab) flex-row items-center rounded-(--radius-tab) hover:bg-tab-hover"
        classList={{ "w-(--height-tab) self-center": !props.expanded, "bg-tab-selected hover:bg-tab-selected": searchActive() }}
        onAuxClick={(event) => { if (event.button === "middle") store.closeSearchTab(id); }}>
        <Button testID={`search-tab-${id}`} role="tab" selected={searchActive()}
          accessibilityLabel={`Search in ${store.groupTitle(id)}`}
          onPress={() => store.showSearchTab(id)}
          tooltip={<Hint>{`Search · ${store.groupTitle(id)}`}</Hint>}
          class="h-full min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius-tab) focus-visible:ring-2 ring-sidebar-ring"
          style={{ justifyContent: props.expanded ? "flex-start" : "center", paddingHorizontal: props.expanded ? 7 : 0 }}>
          <Icon name="search" size={token("size-sidebar-icon")} color={groupColor(store.group(id)?.color)} />
          <If when={props.expanded}><Text class="min-w-0 flex-1 text-(length:--text-body) text-sidebar-foreground">Search</Text></If>
        </Button>
        <If when={props.expanded}><View class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          style={{ opacity: searchActive() ? 1 : undefined }}>
          <IconButton icon="close" label="Close Search" testID={`close-search-${id}`} onPress={() => store.closeSearchTab(id)} />
        </View></If>
      </View>
    </If>
  </>;
}
