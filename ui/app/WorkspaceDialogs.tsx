import { Scroll, Text, token, type Signal, type ViewRef } from "nsh";
import { Button, Input } from "nsh/base";
import { Runtime } from "termlevel/native";
import type { NotificationCenter } from "../notifications/notifications";
import { NotificationPanel } from "../notifications/NotificationPanel";
import type { SearchTransport } from "../search/types";
import { SettingsDialog } from "../settings/SettingsDialog";
import type { SystemSettingsModel } from "../settings/SystemSettings";
import { Action, AppDialog, DialogActions, fieldClass } from "../shared/controls";
import { errorMessage, pathBasename } from "../shared/format";
import { Icon } from "../shared/icons";
import type { WorkingIndicatorKind } from "../shared/WorkingIndicator";
import { GroupPathDialog } from "../workspace/GroupPathDialog";
import type { Workspace } from "../workspace/state";
import type { Appearance, SidebarPosition, TabDropAction, TerminalIdentity } from "../workspace/workspace-snapshot";
import { WorkspaceSearch } from "./WorkspaceSearch";

export type NameEditor = { title: string; value: string; save: (value: string) => void };

export function WorkspaceDialogs(props: {
  store: Workspace;
  preview: boolean;
  version: string;
  search?: SearchTransport;
  notifications: NotificationCenter;
  notificationAnchor: () => ViewRef | undefined;
  windowHeight: Signal<number>;
  windowWidth: Signal<number>;
  editor: Signal<NameEditor | null>;
  draft: Signal<string>;
  saveEditor: () => void;
  searching: Signal<boolean>;
  query: Signal<string>;
  closingGroup: Signal<string | null>;
  choosingPath: Signal<boolean>;
  pathError: Signal<string>;
  notifying: Signal<boolean>;
  searchOpen: Signal<boolean>;
  settings: Signal<boolean>;
  appearance: Signal<Appearance>;
  sidebarPosition: Signal<SidebarPosition>;
  terminalIdentity: Signal<TerminalIdentity>;
  workingIndicator: Signal<WorkingIndicatorKind>;
  tabDropAction: Signal<TabDropAction>;
  systemNotifications: Signal<boolean>;
  systemNotificationStatus: Signal<string>;
  toggleSystemNotifications: (on: boolean) => void;
  system: SystemSettingsModel;
}) {
  const { store, notifications } = props;
  const searchResults = () => {
    const needle = props.query().toLowerCase();
    return store.tabs().filter((tab) =>
      `${tab.title} ${tab.liveCwd ?? tab.cwd} ${store.groupTitle(tab.groupId)}`.toLowerCase().includes(needle),
    );
  };
  const suggestedPaths = () => props.choosingPath()
    ? [...new Set([
      store.activeTab()?.liveCwd ?? store.activeTab()?.cwd,
      ...store.tabs().map((tab) => tab.liveCwd ?? tab.cwd),
      Runtime.home(),
    ].filter((cwd): cwd is string => !!cwd))]
    : [];

  return <>
    <AppDialog testID="name-dialog" open={props.editor() !== null} label={props.editor()?.title ?? "Edit name"} title={props.editor()?.title}
      frame="w-[320px]" dismiss={() => props.editor.set(null)}>
      <Input testID="name-input" value={props.draft()} onChange={({ value }) => props.draft.set(value)}
        onSubmit={props.saveEditor} autoFocus placeholder="Name" maxLength={80}
        class={fieldClass} />
      <DialogActions>
        <Action onPress={() => props.editor.set(null)}>Cancel</Action>
        <Action primary testID="save-name" onPress={props.saveEditor}>Save</Action>
      </DialogActions>
    </AppDialog>

    <AppDialog testID="search-dialog" open={props.searching()} label="Find a terminal" title="Find a terminal"
      frame="w-[380px]" dismiss={() => props.searching.set(false)}>
      <Input testID="terminal-search" value={props.query()} onChange={({ value }) => props.query.set(value)}
        autoFocus placeholder="Name or group" onSubmit={() => {
          const tab = searchResults()[0];
          if (tab) { store.select(tab.id); props.searching.set(false); }
        }} class={fieldClass} />
      <Scroll class="max-h-[240px]">
        <Each of={searchResults()} key={(tab) => tab.id}>{(tab) =>
          <Button testID={`search-${tab().id}`} onPress={() => { store.select(tab().id); props.searching.set(false); }}
            class="h-(--height-tab) flex-row items-center gap-2 rounded-(--radius-tab) px-2 hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring">
            <Icon name="terminal" size={13} color={token("icon")} />
            <Text class="min-w-0 flex-1 text-(length:--text-body) text-foreground" style={{ numberOfLines: 1 }}>{tab().title}</Text>
            <Text class="text-(length:--text-caption) text-muted-foreground">{store.groupTitle(tab().groupId)}</Text>
          </Button>
        }</Each>
        <If when={searchResults().length === 0}><Text class="px-2 py-3 text-(length:--text-body) text-muted-foreground">No matching terminals.</Text></If>
      </Scroll>
    </AppDialog>

    <AppDialog open={props.closingGroup() !== null} role="alertdialog" label="Delete group"
      title={props.closingGroup() ? `Delete ${store.groupTitle(props.closingGroup())}?` : undefined}
      description={store.filesUnsaved() && store.filesShowing() && props.closingGroup() === store.workspaceKey()
        ? "Unsaved edits in Files will be discarded. Terminals in this group will close and their processes will end."
        : props.preview ? "All terminals in this group will close. Their preview output will be discarded." : "All terminals in this group will close and their running processes will end."}
      frame="w-[340px]" dismiss={() => props.closingGroup.set(null)}>
      <DialogActions>
        <Action onPress={() => props.closingGroup.set(null)}>Cancel</Action>
        <Action destructive testID="confirm-close-group" onPress={() => {
          const id = props.closingGroup(); if (id) store.closeGroup(id); props.closingGroup.set(null);
        }}>Delete group</Action>
      </DialogActions>
    </AppDialog>

    <GroupPathDialog open={props.choosingPath()} error={props.pathError()} dismiss={() => props.choosingPath.set(false)}
      paths={suggestedPaths()}
      onChoose={(cwd) => { props.choosingPath.set(false); store.addGroup(cwd); }}
      onBrowse={() => {
        const start = store.activeTab()?.liveCwd ?? store.activeTab()?.cwd ?? "";
        void Runtime.pickFolder(start).then((picked) => {
          if (!props.choosingPath()) return;
          if (picked) { props.choosingPath.set(false); store.addGroup(picked); }
        }).catch((error: unknown) => {
          const message = errorMessage(error, "Could not open the folder dialog.");
          props.pathError.set(message);
          notifications.report("Could not open folder dialog", message);
        });
      }} />

    <If when={props.notifying() ? props.notificationAnchor() : undefined}>{(anchor) =>
      <NotificationPanel anchor={anchor()} windowHeight={props.windowHeight()} windowWidth={props.windowWidth()} entries={notifications.entries()} close={() => props.notifying.set(false)}
        clear={notifications.clear} dismiss={notifications.dismiss}
        sessionTitle={id => store.tabStructural(id)?.title}
        sessionDetail={id => {
          const tab = store.tabStructural(id);
          if (!tab) return "";
          const name = pathBasename(tab.liveCwd ?? tab.cwd);
          const group = tab.groupId ? store.groupTitle(tab.groupId) : "";
          return group ? `${name} · ${group}` : name;
        }}
        select={id => { if (store.tabStructural(id)) store.select(id); props.notifying.set(false); }}
        groupOpen={id => !!store.group(id)}
        openGit={id => { if (store.group(id)) store.openGitView("history", id); props.notifying.set(false); }} />
    }</If>

    <If when={props.searchOpen()}>
      <WorkspaceSearch store={store} preview={props.preview} files={props.search}
        windowHeight={props.windowHeight()} windowWidth={props.windowWidth()} indicator={props.workingIndicator()}
        close={() => props.searchOpen.set(false)} report={notifications.report} />
    </If>

    <SettingsDialog open={props.settings()} dismiss={() => props.settings.set(false)} appearance={props.appearance} sidebarPosition={props.sidebarPosition}
      terminalIdentity={props.terminalIdentity} fontSize={store.fontSize} version={props.version} preview={props.preview} scrollback={store.scrollback} clipboardRead={store.clipboardRead}
      workingIndicator={props.workingIndicator} tabDropAction={props.tabDropAction}
      openLinkEditor={store.openLinkEditor} openLinkCommand={store.openLinkCommand}
      linkSchemes={store.linkSchemes} linkUrls={store.linkUrls} linkPaths={store.linkPaths} linkRules={store.linkRules}
      systemNotifications={props.systemNotifications} systemNotificationStatus={props.systemNotificationStatus} setSystemNotifications={props.toggleSystemNotifications}
      system={props.system} sessionCount={() => store.tabs().length}
      scrollbackMin={Runtime.scrollbackMin()} scrollbackMax={Runtime.scrollbackMax()} scrollbackStep={Runtime.scrollbackStep()} />
  </>;
}
