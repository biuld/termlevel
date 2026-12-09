import { Scroll, signal, Text, token, type Signal, type ViewRef } from "nsh";
import { Button, Input } from "nsh/base";
import { Runtime } from "termlevel/native";
import { createHostTransportRegistry, resolveTabHostId } from "../../hosts";
import type { FilesTransport } from "../../files/types";
import type { NotificationCenter } from "../../notifications/notifications";
import { NotificationPanel } from "../../notifications/NotificationPanel";
import type { SearchTransport } from "../../search/types";
import { SettingsDialog, type SettingsPage } from "../../settings/SettingsDialog";
import type { SystemSettingsModel } from "../../settings/SystemSettings";
import { Action, AppDialog, DialogActions, fieldClass } from "../../shared/controls";
import { pathBasename } from "../../shared/format";
import { Icon } from "../../shared/icons";
import type { SettingsStore } from "../../state";
import { createTransferStore, TransferPromptDialog, TransfersOverlay } from "../../transfers";
import { GroupPathDialog } from "../../workspace/GroupPathDialog";
import type { HostStatusMonitor } from "../../workspace/Sidebar";
import type { Workspace } from "../../workspace/state";
import { daemonGroupId, groupHostId, isRemoteGroup } from "../../workspace/state";
import { WorkspaceSearch } from "./WorkspaceSearch";

export type NameEditor = { title: string; value: string; save: (value: string) => void };

export function WorkspaceDialogs(props: {
  store: Workspace;
  settings: SettingsStore;
  preview: boolean;
  version: string;
  search?: SearchTransport;
  files?: FilesTransport;
  hostMonitor?: HostStatusMonitor;
  selectedHostId?: Signal<string>;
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
  settingsOpen: Signal<boolean>;
  settingsPage?: Signal<SettingsPage>;
  systemNotificationStatus: Signal<string>;
  toggleSystemNotifications: (on: boolean) => void;
  system: SystemSettingsModel;
  onHostChanged?: () => void;
  onPetsChanged?: () => void;
}) {
  const { store, notifications } = props;
  const transferStore = createTransferStore(props.preview);
  const searchResults = () => {
    const needle = props.query().toLowerCase();
    return store.tabs().filter((tab) =>
      `${tab.title} ${tab.liveCwd ?? tab.cwd} ${store.groupTitle(tab.groupId)}`.toLowerCase().includes(needle),
    );
  };
  const hostTransports = createHostTransportRegistry({ files: props.files });
  const suggestedPathsForHost = (hostId: string) => {
    if (!props.choosingPath()) return [];
    const active = store.activeTab();
    const activeHost = active ? resolveTabHostId(active.id, active.groupId ? store.group(active.groupId) : undefined) : null;
    const tabPaths = store.tabs()
      .filter((tab) => resolveTabHostId(tab.id, tab.groupId ? store.group(tab.groupId) : undefined) === hostId)
      .map((tab) => tab.liveCwd ?? tab.cwd);
    const groupPaths = store.groups()
      .filter((group) => groupHostId(group) === hostId)
      .map((group) => group.cwd);
    const homeFallback = hostId === "local" ? Runtime.home() : "~";
    return [...new Set([
      activeHost === hostId ? (active?.liveCwd ?? active?.cwd) : undefined,
      ...tabPaths,
      ...groupPaths,
      homeFallback,
    ].filter((cwd): cwd is string => !!cwd))];
  };

  const closingGroupRemote = () => {
    const id = props.closingGroup();
    return !props.preview && !!id && isRemoteGroup(store.group(id));
  };
  const closingGroupDescription = () => {
    const unsaved = store.filesUnsaved() && store.filesShowing() && props.closingGroup() === store.workspaceKey();
    if (unsaved) {
      return closingGroupRemote()
        ? "Unsaved edits in Files will be discarded. Detach keeps the group and running processes alive on the remote host; Delete closes all terminals and ends their processes."
        : "Unsaved edits in Files will be discarded. All terminals in this group will close and their processes will end.";
    }
    if (props.preview) return "All terminals in this group will close. Their preview output will be discarded.";
    if (closingGroupRemote()) return "Detach keeps this group and its running processes alive on the remote host. Delete closes all terminals and ends their processes.";
    return "All terminals in this group will close and their processes will end.";
  };

  const usedRemoteHostIds = () => {
    const used = new Set<string>();
    for (const group of store.groups()) {
      const hid = groupHostId(group);
      if (hid !== "local") used.add(hid);
    }
    for (const tab of store.tabs()) {
      const hid = resolveTabHostId(tab.id, tab.groupId ? store.group(tab.groupId) : undefined);
      if (hid !== "local") used.add(hid);
    }
    return used;
  };

  const nameComposing = signal(false);
  const searchComposing = signal(false);

  return <>
    <AppDialog testID="name-dialog" open={props.editor() !== null} label={props.editor()?.title ?? "Edit name"} title={props.editor()?.title}
      frame="w-[320px]" dismiss={() => { if (!nameComposing()) props.editor.set(null); }}>
      <Input testID="name-input" value={props.draft()}
        onCompositionChange={({ composing }) => nameComposing.set(composing)}
        onChange={({ value }) => props.draft.set(value)}
        onSubmit={() => { if (!nameComposing()) props.saveEditor(); }} autoFocus placeholder="Name" maxLength={80}
        class={fieldClass} />
      <DialogActions>
        <Action onPress={() => props.editor.set(null)}>Cancel</Action>
        <Action primary testID="save-name" onPress={props.saveEditor}>Save</Action>
      </DialogActions>
    </AppDialog>

    <AppDialog testID="search-dialog" open={props.searching()} label="Find a terminal" title="Find a terminal"
      frame="w-[380px]" dismiss={() => { if (!searchComposing()) props.searching.set(false); }}>
      <Input testID="terminal-search" value={props.query()}
        onCompositionChange={({ composing }) => searchComposing.set(composing)}
        onChange={({ value }) => props.query.set(value)}
        autoFocus placeholder="Name or group" onSubmit={() => {
          if (searchComposing()) return;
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
      description={closingGroupDescription()}
      frame="w-[380px]" dismiss={() => props.closingGroup.set(null)}>
      <DialogActions>
        <Action onPress={() => props.closingGroup.set(null)}>Cancel</Action>
        <If when={closingGroupRemote()}>
          <Action testID="confirm-detach-group" onPress={() => {
            const id = props.closingGroup(); if (id) store.detachGroup(id); props.closingGroup.set(null);
          }}>Detach group</Action>
        </If>
        <Action destructive testID="confirm-close-group" onPress={() => {
          const id = props.closingGroup(); if (id) store.closeGroup(id); props.closingGroup.set(null);
        }}>Delete group</Action>
      </DialogActions>
    </AppDialog>

    <GroupPathDialog open={props.choosingPath()} preview={props.preview} error={props.pathError()} dismiss={() => props.choosingPath.set(false)}
      defaultHostId={props.selectedHostId?.()}
      pathsForHost={suggestedPathsForHost}
      filesForHost={hostTransports.filesFor}
      hosts={props.settings.hosts()}
      openTabIds={props.choosingPath() ? store.tabs().map((tab) => tab.id) : []}
      openGroups={props.choosingPath() ? store.groups().map((g) => ({ hostId: groupHostId(g), daemonGroupId: daemonGroupId(g) })) : []}
      onChoose={(cwd, hostId) => { props.choosingPath.set(false); store.addGroup(cwd, hostId); }}
      onAttachGroup={(hostId, group, sessions) => { props.choosingPath.set(false); store.attachRemoteGroup(hostId, group, sessions); }}
      onAttachSession={(session) => { props.choosingPath.set(false); store.attachSession(session, null, true); }}
      onHostChanged={props.onHostChanged} />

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
        hostLabel={hid => props.hostMonitor?.rowById(hid)?.label ?? props.settings.hosts().find((h) => h.id === hid)?.label ?? hid}
        select={id => { if (store.tabStructural(id)) store.select(id); props.notifying.set(false); }}
        groupOpen={id => !!store.group(id)}
        openGit={id => { if (store.group(id)) store.openGitView("history", id); props.notifying.set(false); }} />
    }</If>

    <If when={props.searchOpen()}>
      <WorkspaceSearch store={store} preview={props.preview} files={props.search}
        filesTransport={props.files} hostMonitor={props.hostMonitor}
        windowHeight={props.windowHeight()} windowWidth={props.windowWidth()} indicator={props.settings.workingIndicator()}
        close={() => props.searchOpen.set(false)} report={notifications.report} />
    </If>

    <SettingsDialog open={props.settingsOpen()} page={props.settingsPage}
      dismiss={() => props.settingsOpen.set(false)}
      settings={props.settings} clipboardRead={store.clipboardRead}
      version={props.version} preview={props.preview}
      systemNotificationStatus={props.systemNotificationStatus}
      setSystemNotifications={props.toggleSystemNotifications}
      system={props.system}
      usedHostIds={usedRemoteHostIds}
      onHostChanged={props.onHostChanged}
      onRemoveHostWorkspace={(hostId) => {
        store.purgeHost(hostId);
        if (props.selectedHostId?.() === hostId) props.selectedHostId.set("local");
        props.onHostChanged?.();
      }}
      onPetsChanged={props.onPetsChanged}
      scrollbackMin={Runtime.scrollbackMin()} scrollbackMax={Runtime.scrollbackMax()} scrollbackStep={Runtime.scrollbackStep()} />

    <TransfersOverlay store={transferStore}
      hostLabel={(hid) => props.hostMonitor?.rowById(hid)?.label ?? props.settings.hosts().find((h) => h.id === hid)?.label ?? hid} />
    <TransferPromptDialog store={transferStore} />
  </>;
}
