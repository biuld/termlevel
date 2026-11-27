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

export function hiddenToolCount(store: Workspace, id: string, expanded: boolean): number {
  return (store.files()[id]?.open ? 1 : 0) - (filesTabVisible(store, id, expanded) ? 1 : 0);
}

/** Single unified Editor tab per group in the Sessions sidebar. */
export function ToolTabs(props: { store: Workspace; id: string; expanded: boolean }) {
  const store = props.store;
  const id = props.id;
  const shown = () => filesTabVisible(store, id, props.expanded);
  const active = () => store.workspaceKey() === id && store.filesShowing();
  return <If when={shown()}>
    <View class="group relative my-0.5 h-(--height-tab) flex-row items-center rounded-(--radius-tab) hover:bg-tab-hover"
      classList={{ "w-(--height-tab) self-center": !props.expanded, "bg-tab-selected hover:bg-tab-selected": active() }}>
      <Button testID={`files-tab-${id}`} role="tab" selected={active()}
        accessibilityLabel={`Editor in ${store.groupTitle(id)}`}
        onPress={() => store.openFiles(id)}
        tooltip={<Hint>{`Editor · ${store.groupTitle(id)}`}</Hint>}
        class="h-full min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius-tab) focus-visible:ring-2 ring-sidebar-ring"
        style={{ justifyContent: props.expanded ? "flex-start" : "center", paddingHorizontal: props.expanded ? 7 : 0 }}>
        <Icon name="files" size={token("size-sidebar-icon")} color={groupColor(store.group(id)?.color)} />
        <If when={props.expanded}><Text class="min-w-0 flex-1 text-(length:--text-body) text-sidebar-foreground">Editor</Text></If>
      </Button>
      <If when={props.expanded}><View class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
        style={{ opacity: active() ? 1 : undefined }}>
        <IconButton icon="close" label="Close Editor" testID={`close-files-${id}`} onPress={() => store.closeFiles(id)} />
      </View></If>
    </View>
  </If>;
}
