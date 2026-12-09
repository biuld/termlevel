import { cleanup, effect, setColorScheme, signal, token, View, type ViewRef } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { currentWindow, Menu, titleBar } from "nsh/desktop";
import { Hosts, ModifierGestures, Runtime, Sessions, type HostStatusInfo } from "termlevel/native";
import { nativeFileTransport } from "../../files/native-files";
import type { FilesTransport } from "../../files/types";
import type { GitTransport } from "../../git/git-types";
import { nativeGit } from "../../git/native-git";
import { homeWorkspaceHostId, isHomeWorkspaceKey, sessionHostId, splitHostKey, workspaceGroupId } from "../../hosts";
import { createNotificationCenter } from "../../notifications/notifications";
import { createSearchHistoryStore } from "../../search/history";
import type { SearchTransport } from "../../search/types";
import type { SettingsPage } from "../../settings/SettingsDialog";
import { IconButton, resizeHandleClass } from "../../shared/controls";
import { applyFonts } from "../../shared/fonts";
import { pathBasename } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import { createSettingsStore, parseSettingsRecord, type SettingsSnapshot } from "../../state";
import type { PreviewSurface } from "../../terminal/TerminalSurface";
import { Sidebar, type SidebarActions } from "../../workspace/Sidebar";
import { createHostStatusMonitor } from "../../workspace/Sidebar";
import { createWorkspace, type Workspace } from "../../workspace/state";
import { TilingCanvas } from "../../workspace/TilingCanvas";
import type { WorkspaceSnapshot } from "../../workspace/workspace-snapshot";
import { createCloseGuard } from "../close-guard";
import { createWorkspaceNoticeFilter, installDaemonSyncCoordinator, supportsNativeDaemonWatch } from "../daemon-sync";
import { createGlobalRefresh } from "../global-refresh";
import { installMenusAndKeys } from "../menus-and-keys";
import { installPersistenceSync } from "../persistence-sync";
import { createSystemIntegration } from "../system-integration";
import { rootViewBackdrop, windowBackdropAttributes, windowFloorColor } from "../window-backdrop";
import { buildWorkspaceActions } from "./command-actions";
import { WorkspaceDialogs, type NameEditor } from "./WorkspaceDialogs";
import { WorkspaceSearchTab } from "./WorkspaceSearch";

export function WorkspaceApp(props: {
  shell?: string;
  workspace?: Workspace;
  snapshot?: WorkspaceSnapshot | null;
  settingsSnapshot?: SettingsSnapshot | null;
  /** Persist settings and workspace documents after changes. The app entry opts in. */
  persist?: boolean;
  /** Git transport, injectable for isolated tests. */
  git?: GitTransport;
  files?: FilesTransport;
  /** Text search, injectable for isolated tests. */
  search?: SearchTransport;
  previewSurface?: PreviewSurface;
} = {}) {
  const preview = Runtime.previewMode();
  const git = props.git ?? (preview ? undefined : nativeGit);
  const files = props.files ?? (preview ? undefined : nativeFileTransport);
  const settings = props.workspace?.settings
    ?? createSettingsStore(
      props.settingsSnapshot
        ?? (props.snapshot ? parseSettingsRecord(props.snapshot as unknown as Record<string, unknown>) : null),
    );
  const store = props.workspace ?? createWorkspace(preview ? undefined : {
    cwd: Runtime.cwd(), list: Sessions.list,
    open: (cwd, hostId, groupId) => Sessions.open({
      cwd,
      foreground: token("terminal-foreground"),
      background: token("terminal-background"),
      shell: props.shell,
      identity: settings.terminalIdentity(),
      hostId: hostId ?? null,
      groupId: groupId ?? null,
      shellIntegration: settings.shellIntegration(),
    }),
    retry: (opts) => Sessions.retry({
      sessionId: opts.sessionId, cwd: opts.cwd ?? null, foreground: token("terminal-foreground"),
      background: token("terminal-background"), shell: opts.shell ?? props.shell ?? null,
      identity: settings.terminalIdentity(), groupId: opts.groupId ?? null, shellIntegration: settings.shellIntegration(),
    }),
    close: Sessions.close,
    detach: (id) => (Sessions as { detach?: (sessionId: string) => void }).detach?.(id),
    isHostConnected: (hostId) => {
      if (!hostId || hostId === "local") return true;
      try {
        const statusFn = (Hosts as unknown as { status?: (id: string) => HostStatusInfo }).status;
        if (typeof statusFn === "function") {
          const info = statusFn(hostId);
          if (info && typeof info === "object" && "state" in info) return info.state === "connected";
        }
        const list = Hosts.list();
        if (Array.isArray(list)) return list.some((h) => h.id === hostId && h.state === "connected");
      } catch {
        // Ignore unavailable native host status in headless mocks.
      }
      return false;
    },
    listGroups: (hostId) => (Sessions as { listGroups?: (hid?: string | null) => Array<{ id: string; title: string; cwd: string; color: string }> }).listGroups?.(hostId ?? null) ?? [],
    upsertGroup: (hostId, g) => (Sessions as { upsertGroup?: (hid: string | null, group: { id: string; title: string; cwd: string; color: string }) => void }).upsertGroup?.(hostId ?? null, g),
    removeGroup: (hostId, groupId) => (Sessions as { removeGroup?: (hid: string | null, gid: string) => void }).removeGroup?.(hostId ?? null, groupId),
    setSessionGroup: (sessionId, groupId) => (Sessions as { setGroup?: (sid: string, gid: string | null) => void }).setGroup?.(sessionId, groupId),
  }, { snapshot: props.snapshot ?? null, settings });
  const win = currentWindow();
  const editor = signal<NameEditor | null>(null);
  const editingGroup = signal<string | null>(null);
  const draft = signal("");
  const searching = signal(false);
  const query = signal("");
  const petRefreshTick = signal(0);
  const settingsOpen = signal(false);
  const settingsPage = signal<SettingsPage>("appearance");
  const notifying = signal(false);
  const systemNotificationStatus = signal("");
  const windowHeight = signal(420);
  const windowWidth = signal(640);
  let notificationAnchor: ViewRef | undefined;
  const pushDrivenSync = !preview && supportsNativeDaemonWatch();
  const notifications = createNotificationCenter(preview, notifying, settings.systemNotifications, (notice) => {
    if (notice.sessionId && store.tabStructural(notice.sessionId)) store.select(notice.sessionId);
    else if (notice.git?.groupId && store.group(notice.git.groupId)) store.openGitView("history", notice.git.groupId);
  }, {
    pushDriven: pushDrivenSync,
    hostLabel: (hid) => settings.hosts().find((h) => h.id === hid)?.label ?? hid,
    acceptNotice: createWorkspaceNoticeFilter(store),
  });
  effect(() => {
    store.tabs();
    store.groups();
    if (!preview) notifications.refresh();
  });

  async function toggleSystemNotifications(on: boolean) {
    systemNotificationStatus.set("");
    if (!on) {
      settings.systemNotifications.set(false);
      notifications.closeSystemNotifications();
      return;
    }
    const permission = await notifications.requestSystemPermission();
    if (permission === "granted") {
      settings.systemNotifications.set(true);
      notifications.dismissToast();
      return;
    }
    settings.systemNotifications.set(false);
    systemNotificationStatus.set(permission === "unavailable"
      ? "Unavailable in this build. Use a packaged Termlevel.app: the development host has no bundle identifier."
      : permission === "denied"
        ? "Denied in macOS System Settings. Allow Termlevel there, then turn this on again."
        : "macOS did not grant notification permission.");
  }

  const finding = signal(false);
  const findQuery = signal("");
  const searchOpen = signal(false);
  const searchHistory = createSearchHistoryStore({ persist: !!props.persist && !preview });
  effect(() => { setColorScheme(settings.appearance()); });
  effect(() => { applyFonts(); });

  let prepareShutdown: () => Promise<void> = async () => {};
  let stopDaemonSync = () => {};
  let focusAppWindow = () => {};
  const closeGuard = createCloseGuard({ store, preview, onFocusWindow: () => focusAppWindow() });
  cleanup(store.registerCloseTabGuard(closeGuard.requestCloseTab));
  const system = createSystemIntegration({
    store,
    win,
    preview,
    settingsOpen,
    preferences: {
      showInMenuBar: settings.showInMenuBar,
      showSessionCountInMenuBar: settings.showSessionCountInMenuBar,
      keepSessionsOnQuit: settings.keepSessionsOnQuit,
    },
    prepareShutdown: () => prepareShutdown(),
    confirmShutdownSessions: (onConfirm, onKeep) => { closeGuard.requestShutdown(onConfirm, onKeep); },
    onNewTerminal: () => {
      const key = store.workspaceKey();
      const gid = workspaceGroupId(key);
      const hid = homeWorkspaceHostId(key);
      store.addTab(gid, true, "", hid && hid !== "local" ? hid : undefined);
    },
    onOpenSettings: () => settingsOpen.set(true),
  });
  focusAppWindow = system.focusWindow;

  const persistence = installPersistenceSync({
    store,
    settings,
    win,
    persist: !!props.persist,
    preview,
    system,
    onShutdownStart: () => stopDaemonSync(),
  });
  prepareShutdown = persistence.prepareShutdown;

  const closingGroup = signal<string | null>(null);
  const choosingPath = signal(false);
  const pathError = signal("");
  const version = Runtime.version();

  const hasModalOpen = () =>
    editingGroup() !== null || editor() !== null || searching() || settingsOpen()
    || notifying() || closingGroup() !== null || choosingPath() || finding() || searchOpen() || closeGuard.pending() !== null;

  effect(() => {
    const blocked = hasModalOpen() || store.canvasBlocked();
    if (blocked) { store.resizing.set(false); store.cancelPaneDrag(); }
    store.inputBlocked.set(blocked || store.resizing());
  });

  /** Search is global, but it does not stack over another dialog. */
  function openSearch() {
    if (!hasModalOpen()) searchOpen.set(true);
  }
  function openFindInTerminal() {
    if (hasModalOpen()) return;
    if (store.filesShowing() || store.editorShowing()) {
      store.editorActions.find();
      return;
    }
    if (!store.canvasBlocked()) finding.set(true);
  }

  const sidebarHovered = signal(false);
  const sidebarOnRight = () => settings.sidebarPosition() === "right";
  effect(() => {
    settings.sidebarPosition();
    sidebarHovered.set(false);
  });
  const sidebarLayoutWidth = signal(store.sidebarWidth() + token("gap-pane") / 2);
  const sidebarOpen = () => store.expanded() || sidebarHovered() || editingGroup() !== null;
  const sidebarFloating = () => !store.expanded() && sidebarOpen();
  function toggleSidebar() {
    sidebarHovered.set(false);
    store.expanded.update((value) => !value);
  }

  const titleGroup = () => {
    const name = store.groupTitle(workspaceGroupId(store.workspaceKey()));
    return name.replace(/^./u, (initial) => initial.toLocaleUpperCase());
  };

  win.set({ title: "Termlevel", titleBar: { style: "hidden", height: token("height-titlebar") }, minSize: { width: 640, height: 420 } });
  effect(() => win.set(windowBackdropAttributes(settings.windowTranslucency())));
  const editorTitle = () => pathBasename(splitHostKey(store.standaloneEditor().activePath ?? "").raw) || "Editor";
  effect(() => win.set({
    title: store.searchShowing()
      ? `Search — ${titleGroup()} — Termlevel`
      : store.editorShowing()
        ? `${editorTitle()} — Editor — Termlevel`
        : store.filesShowing()
          ? `Editor — ${titleGroup()} — Termlevel`
          : `${store.activeTab()?.title ?? "Termlevel"} — Termlevel`,
  }));

  function edit(title: string, value: string, save: (value: string) => void) {
    draft.set(value);
    editor.set({ title, value, save });
  }
  function saveEditor() {
    const value = draft().trim();
    if (!value) return;
    editor()?.save(value);
    editor.set(null);
  }

  const actions: SidebarActions = {
    renameTab: (id) => edit("Rename terminal", store.tabStructural(id)?.title ?? "", (title) => store.patchTab(id, { title, customTitle: true })),
    newGroup: () => { pathError.set(""); choosingPath.set(true); },
    closeGroup: closingGroup.set,
    search: () => { query.set(""); searching.set(true); },
    settings: () => settingsOpen.set(true),
    manageHosts: () => { settingsPage.set("hosts"); settingsOpen.set(true); },
    toggleSidebar,
    newTerminal: () => {
      const key = store.workspaceKey();
      const gid = workspaceGroupId(key);
      const hid = homeWorkspaceHostId(key);
      store.addTab(gid, true, "", hid && hid !== "local" ? hid : undefined);
    },
  };
  function openCurrentFiles() {
    if (isHomeWorkspaceKey(store.workspaceKey())) {
      void Menu.popup([
        {
          label: "Open file in Editor…",
          disabled: !files?.pickFile,
          onSelect: () => {
            if (!files?.pickFile) return;
            const start = store.activeTab()?.liveCwd ?? store.activeTab()?.cwd ?? "~";
            void files.pickFile(start).then((picked) => {
              if (picked) store.openEditorFile(picked);
            }).catch((error) => {
              notifications.publish("error", "Could not open file", String(error));
            });
          },
        },
        { type: "separator" },
        { label: "Select a tab group to browse a folder", disabled: true },
      ]);
      return;
    }
    store.openFiles();
  }

  const hostRefreshTick = signal(0);
  const hostMonitor = createHostStatusMonitor({
    store,
    preview,
    refreshTick: hostRefreshTick,
    pushDriven: pushDrivenSync,
    onHostConnected: (hid) => notifications.seedHost(hid),
    onHostDisconnected: (hid) => notifications.unseedHost(hid),
    notify: notifications.publish,
  });
  const selectedHostId = signal<string>(hostMonitor.activeHostId());
  const daemonSync = installDaemonSyncCoordinator({
    store,
    hostMonitor,
    notifications,
    preview,
  });
  stopDaemonSync = daemonSync.stop;
  const globalRefresh = createGlobalRefresh({
    store,
    preview,
    notifications,
    hostMonitor,
    onHostsRefresh: () => hostRefreshTick.update((value) => value + 1),
  });
  const triggerGlobalRefresh = () => {
    if (!hasModalOpen()) void globalRefresh.refresh();
  };

  function toggleCurrentEditor() {
    if (hasModalOpen()) return;
    if (store.editorShowing()) {
      const target = store.activeId() ?? store.tabs().find((t) => !t.groupId && sessionHostId(t.id) === "local")?.id;
      if (target) store.select(target);
      else store.selectUngrouped("local");
      return;
    }
    if (store.filesShowing()) {
      const gid = workspaceGroupId(store.workspaceKey());
      const target = store.activeId() ?? store.tabs().find((t) => t.groupId === gid)?.id;
      if (target) store.select(target);
      else if (gid) store.patchFiles(gid, { showing: false });
      return;
    }
    if (!isHomeWorkspaceKey(store.workspaceKey())) {
      store.openFiles();
    } else if (store.standaloneEditor().open) {
      store.showEditor();
    } else {
      openCurrentFiles();
    }
  }

  const searchActions = () => buildWorkspaceActions({
    store, settings, actions, settingsOpen, settingsPage, openCurrentFiles, toggleCurrentEditor,
    openFindInTerminal, refreshWorkspace: triggerGlobalRefresh,
    openNotifications: () => { notifying.set(true); notifications.read(); },
  });

  installMenusAndKeys({ store, actions, system, openCurrentFiles, toggleCurrentEditor, openSearch, openFindInTerminal, refreshWorkspace: triggerGlobalRefresh });

  function SidebarToggle() {
    return <IconButton circle icon={sidebarOnRight() ? "sidebarRight" : "sidebar"} tooltipPlacement="bottom"
      expanded={store.expanded()} label={store.expanded() ? "Collapse sidebar" : "Expand sidebar"} testID="toggle-sidebar" onPress={actions.toggleSidebar} />;
  }

  return <View class="relative flex-1 font-sans text-foreground" macos={rootViewBackdrop(settings.windowTranslucency())}
    style={{ backgroundColor: windowFloorColor(settings.windowTranslucency()) }}
    onLayout={({ bounds }) => { if (windowHeight() !== bounds.size.height) windowHeight.set(bounds.size.height); if (windowWidth() !== bounds.size.width) windowWidth.set(bounds.size.width); }}>
    <View testID="window-toolbar" desktop={{ windowDrag: true }}
      class="relative h-(--height-titlebar) shrink-0 flex-row items-center"
      style={{ paddingLeft: titleBar().left + token("gap-pane"), paddingRight: titleBar().right + token("gap-pane") }}>
      <If when={!sidebarOnRight()}>
        <View desktop={{ windowDrag: false }}><SidebarToggle /></View>
      </If>
      <View class="absolute inset-0 items-center justify-center" style={{ pointerEvents: "none" }}>
        <Type role="label">{store.searchShowing() ? `Search · ${titleGroup()}` : store.editorShowing() ? `Editor · ${editorTitle()}` : store.filesShowing() ? `Editor · ${titleGroup()}` : "Termlevel"}</Type>
      </View>
      <View testID="global-actions" desktop={{ windowDrag: false }} class="ml-auto flex-row items-center gap-0.5">
        <IconButton icon="plus" tooltipPlacement="bottom" label={workspaceGroupId(store.workspaceKey()) ? `New terminal in ${store.groupTitle(store.workspaceKey())}` : "New ungrouped terminal"} testID="titlebar-new-terminal" onPress={actions.newTerminal} />
        <IconButton icon="files" tooltipPlacement="bottom" label="Editor" testID="titlebar-editor" onPress={openCurrentFiles} />
        <IconButton icon="groupPlus" tooltipPlacement="bottom" label="New group" testID="new-group" onPress={actions.newGroup} />
        <IconButton icon="search" tooltipPlacement="bottom" label="Search" testID="search-files" onPress={openSearch} />
        <IconButton icon="refresh" tooltipPlacement="bottom"
          label={globalRefresh.refreshing() ? "Refreshing…" : "Refresh workspace"}
          testID="titlebar-refresh"
          disabled={globalRefresh.refreshing()}
          onPress={triggerGlobalRefresh} />
        <View ref={ref => { notificationAnchor = ref; }} class="relative">
          <IconButton icon="bell" tooltipPlacement="bottom" label={notifications.unread() ? `Notifications (${notifications.unread()} unread)` : "Notifications"} testID="notifications" selected={notifying()} hasPopup expanded={notifying()}
            onPress={() => { notifying.update(value => !value); if (notifying()) notifications.read(); }} />
          <If when={notifications.unread() > 0}>
            <View testID="notifications-unread" class="absolute right-0 top-0 h-2 w-2 rounded-full bg-primary" style={{ pointerEvents: "none" }} />
          </If>
        </View>
        <IconButton icon="settings" tooltipPlacement="bottom" label="Settings" testID="settings" onPress={actions.settings} />
        <If when={sidebarOnRight()}><SidebarToggle /></If>
      </View>
    </View>
    <View class="min-h-0 flex-1 px-(--gap-pane) pb-(--gap-pane)">
      <ResizablePanelGroup class="min-h-0 flex-1"
        style={{ flexDirection: sidebarOnRight() ? "row-reverse" : "row" }}
        disabled={!store.expanded()}
        handleClass={store.expanded() ? resizeHandleClass : "bg-transparent"}
        handleAccessibilityLabel="Resize terminal sidebar">
        <ResizablePanel fixed size={(store.expanded() ? store.sidebarWidth() : token("width-sidebar-collapsed")) + token("gap-pane") / 2}
          minSize={(store.expanded() ? 176 : token("width-sidebar-collapsed")) + token("gap-pane") / 2}
          maxSize={(store.expanded() ? 288 : token("width-sidebar-collapsed")) + token("gap-pane") / 2}
          onResize={({ size }) => { if (store.expanded()) store.sidebarWidth.set(size - token("gap-pane") / 2); }}>
          {/* Measure native layout during drag; onResize only persists the final size. */}
          <View testID="sidebar-allocation" class="h-full w-full"
            onLayout={({ bounds }) => sidebarLayoutWidth.set(bounds.size.width)} />
        </ResizablePanel>
        <ResizablePanel minSize={320}>
          <View class="h-full min-w-0 flex-1" style={{
            paddingLeft: sidebarOnRight() ? 0 : token("gap-pane") / 2,
            paddingRight: sidebarOnRight() ? token("gap-pane") / 2 : 0,
          }}>
            <TilingCanvas workspace={store} preview={preview} rename={actions.renameTab} newGroup={actions.newGroup}
              git={git} files={files} hostMonitor={hostMonitor} previewSurface={props.previewSurface} notify={notifications.publish} finding={finding} findQuery={findQuery}
              renderSearchTab={(groupKey) => <WorkspaceSearchTab store={store} groupKey={groupKey} preview={preview} search={props.search} files={files} hostMonitor={hostMonitor} indicator={settings.workingIndicator()} searchActions={searchActions} searchHistory={searchHistory} report={notifications.report} />} />
          </View>
        </ResizablePanel>
      </ResizablePanelGroup>
    </View>

    <If when={notifications.toast()}>{(notice) => {
      const toastIcon = () => notice().level === "error" ? "xCircle"
        : notice().git?.action === "fetch" ? "gitFetch"
        : notice().git?.action === "pull" ? "gitPull"
        : notice().git?.action === "push" ? "gitPush"
        : notice().level === "success" ? "check" : "info";
      const toastTone = () => notice().level === "error" ? "destructive"
        : notice().level === "success" ? "notification-success" : "notification-info";
      const toastTint = () => notice().level === "error" ? "bg-notification-error-muted"
        : notice().level === "success" ? "bg-notification-success-muted" : "bg-notification-info-muted";
      return <View testID="notification-toast" class="absolute flex-row items-center gap-2.5 rounded-(--radius-overlay) border border-border bg-popover px-3 py-2.5"
        style={{ top: token("height-titlebar") + token("gap-pane"), right: token("gap-pane"), width: Math.min(360, windowWidth() - 2 * token("gap-pane")), zIndex: 100, boxShadow: [{ x: 0, y: 8, blur: 24, color: token("panel-shadow") }] }}>
        <View class={`h-7 w-7 shrink-0 items-center justify-center rounded-(--radius-tab) ${toastTint()}`}>
          <Icon name={toastIcon()} size={15} color={token(toastTone())} />
        </View>
        <View class="min-w-0 flex-1 gap-0.5">
          <Type role="body" class="font-semibold" tone="popover-foreground" lines={1}>{notice().title}</Type>
          <If when={!!notice().body}><Type role="caption" tone="muted-foreground" lines={2}>{notice().body}</Type></If>
        </View>
        <IconButton icon="close" label="Dismiss notification" testID="toast-dismiss" onPress={notifications.dismissToast} />
      </View>;
    }}</If>

    {/* Window-level presentation escapes the narrow panel's native clipping. */}
    <View testID="sidebar-panel" class="absolute"
      onMouseEnter={() => { if (!store.expanded()) sidebarHovered.set(true); }}
      onMouseLeave={() => sidebarHovered.set(false)}
      style={{
        top: token("height-titlebar"),
        bottom: token("gap-pane"),
        left: sidebarOnRight() ? undefined : token("gap-pane"),
        right: sidebarOnRight() ? token("gap-pane") : undefined,
        width: store.expanded() ? sidebarLayoutWidth() - token("gap-pane") / 2 : sidebarOpen() ? store.sidebarWidth() : token("width-sidebar-collapsed"),
        zIndex: 10,
        backgroundColor: token("sidebar"),
        borderWidth: 1,
        borderColor: token(sidebarFloating() ? "sidebar-border" : "pane-border"),
        borderRadius: token("radius-panel"),
        boxShadow: sidebarFloating() ? [{ x: sidebarOnRight() ? -6 : 6, y: 0, blur: 28, color: token("panel-shadow") }] : [{ x: 0, y: 1, blur: 4, color: token("panel-shadow") }],
      }}>
      <Sidebar workspace={store} actions={actions} groupEditor={editingGroup} position={settings.sidebarPosition()}
        expanded={sidebarOpen} indicator={settings.workingIndicator} tabDropAction={settings.tabDropAction}
        preview={preview} hostMonitor={hostMonitor} selectedHostId={selectedHostId}
        hostRefreshTick={hostRefreshTick}
        showPet={settings.sidebarPet}
        petId={settings.sidebarPetId}
        petHeight={settings.sidebarPetHeight}
        onDisablePet={() => settings.sidebarPet.set(false)}
        petRefreshTick={petRefreshTick}
        notify={notifications.publish} />
    </View>

    <WorkspaceDialogs store={store} settings={settings} preview={preview} version={version} search={props.search}
      files={files} hostMonitor={hostMonitor} selectedHostId={selectedHostId}
      notifications={notifications} notificationAnchor={() => notificationAnchor}
      windowHeight={windowHeight} windowWidth={windowWidth} editor={editor} draft={draft} saveEditor={saveEditor}
      searching={searching} query={query} closingGroup={closingGroup} closeGuard={closeGuard}
      choosingPath={choosingPath} pathError={pathError} notifying={notifying}
      searchOpen={searchOpen} searchActions={searchActions} searchHistory={searchHistory}
      settingsOpen={settingsOpen} settingsPage={settingsPage} systemNotificationStatus={systemNotificationStatus}
      toggleSystemNotifications={toggleSystemNotifications} system={system}
      onHostChanged={() => hostMonitor.refreshStatuses()} onPetsChanged={() => petRefreshTick.update((n) => n + 1)} />

    <ModifierGestures modifier="shift" active={!preview && settings.doubleShiftSearch()}
      onDoubleTap={({ modifier }) => { if (modifier === "shift") openSearch(); }} />
  </View>;
}
