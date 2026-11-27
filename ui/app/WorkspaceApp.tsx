import { effect, setColorScheme, signal, token, View, type ViewRef } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { currentWindow, Menu, titleBar } from "nsh/desktop";
import { ModifierGestures, Runtime, Sessions } from "termlevel/native";
import { nativeFileTransport } from "../files/native-files";
import type { FilesTransport } from "../files/types";
import type { GitTransport } from "../git/git-types";
import { nativeGit } from "../git/native-git";
import { createNotificationCenter } from "../notifications/notifications";
import type { SearchTransport } from "../search/types";
import { IconButton, resizeHandleClass } from "../shared/controls";
import { applyFonts, interfaceFont, monoFont } from "../shared/fonts";
import { pathBasename } from "../shared/format";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import type { WorkingIndicatorKind } from "../shared/WorkingIndicator";
import type { PreviewSurface } from "../terminal/TerminalSurface";
import { Sidebar, type SidebarActions } from "../workspace/Sidebar";
import { createWorkspace, type Workspace } from "../workspace/state";
import { TilingCanvas } from "../workspace/TilingCanvas";
import type { Appearance, SidebarPosition, TabDropAction, TerminalIdentity, WorkspaceSnapshot } from "../workspace/workspace-snapshot";
import { installMenusAndKeys } from "./menus-and-keys";
import { installPersistenceSync } from "./persistence-sync";
import { createSystemIntegration } from "./system-integration";
import { WorkspaceDialogs, type NameEditor } from "./WorkspaceDialogs";

export function WorkspaceApp(props: {
  shell?: string;
  workspace?: Workspace;
  snapshot?: WorkspaceSnapshot | null;
  /** Persist the workspace document after changes. The app entry opts in. */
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
  const terminalIdentity = signal<TerminalIdentity>(props.snapshot?.terminalIdentity ?? "termlevel");
  const store = props.workspace ?? createWorkspace(preview ? undefined : {
    cwd: Runtime.cwd(), list: Sessions.list,
    open: (cwd) => Sessions.open(cwd, token("terminal-foreground"), token("terminal-background"), props.shell, terminalIdentity()),
    close: Sessions.close,
  }, { snapshot: props.snapshot ?? null });
  const win = currentWindow();
  const editor = signal<NameEditor | null>(null);
  const editingGroup = signal<string | null>(null);
  const draft = signal("");
  const searching = signal(false);
  const query = signal("");
  const settings = signal(false);
  const notifying = signal(false);
  const systemNotifications = signal(props.snapshot?.systemNotifications ?? false);
  const systemNotificationStatus = signal("");
  const windowHeight = signal(420);
  const windowWidth = signal(640);
  let notificationAnchor: ViewRef | undefined;
  const notifications = createNotificationCenter(preview, notifying, systemNotifications, (notice) => {
    if (notice.sessionId && store.tabStructural(notice.sessionId)) store.select(notice.sessionId);
    else if (notice.git?.groupId && store.group(notice.git.groupId)) store.openGitView("history", notice.git.groupId);
  });

  async function toggleSystemNotifications(on: boolean) {
    systemNotificationStatus.set("");
    if (!on) {
      systemNotifications.set(false);
      notifications.closeSystemNotifications();
      return;
    }
    const permission = await notifications.requestSystemPermission();
    if (permission === "granted") {
      systemNotifications.set(true);
      notifications.dismissToast();
      return;
    }
    systemNotifications.set(false);
    systemNotificationStatus.set(permission === "unavailable"
      ? "Unavailable in this build. Use a packaged Termlevel.app: the development host has no bundle identifier."
      : permission === "denied"
        ? "Denied in macOS System Settings. Allow Termlevel there, then turn this on again."
        : "macOS did not grant notification permission.");
  }

  const finding = signal(false);
  const findQuery = signal("");
  const searchOpen = signal(false);
  const appearance = signal<Appearance>(props.snapshot?.appearance ?? "system");
  const sidebarPosition = signal<SidebarPosition>(props.snapshot?.sidebarPosition ?? "left");
  const tabDropAction = signal<TabDropAction>(props.snapshot?.tabDropAction ?? "group");
  const workingIndicator = signal<WorkingIndicatorKind>(props.snapshot?.workingIndicator ?? "bars");
  const showInMenuBar = signal(props.snapshot?.showInMenuBar ?? true);
  const showSessionCountInMenuBar = signal(props.snapshot?.showSessionCountInMenuBar ?? true);
  const keepSessionsOnQuit = signal(props.snapshot?.keepSessionsOnQuit ?? true);
  effect(() => { setColorScheme(appearance()); });
  effect(() => { applyFonts(); });

  let flushPersistence: () => Promise<void> = async () => {};
  const system = createSystemIntegration({
    store,
    win,
    preview,
    settingsOpen: settings,
    preferences: {
      showInMenuBar,
      showSessionCountInMenuBar,
      keepSessionsOnQuit,
    },
    flushPersistence: () => flushPersistence(),
    onNewTerminal: () => { store.addTab(store.workspaceKey() || null); },
    onOpenSettings: () => settings.set(true),
  });

  const { flush } = installPersistenceSync({
    store,
    win,
    persist: !!props.persist,
    preview,
    system,
    preferences: () => ({
      terminalIdentity: terminalIdentity(),
      appearance: appearance(),
      interfaceFont: interfaceFont(),
      monoFont: monoFont(),
      workingIndicator: workingIndicator(),
      tabDropAction: tabDropAction(),
      sidebarPosition: sidebarPosition(),
      systemNotifications: systemNotifications(),
      showInMenuBar: showInMenuBar(),
      showSessionCountInMenuBar: showSessionCountInMenuBar(),
      keepSessionsOnQuit: keepSessionsOnQuit(),
    }),
  });
  flushPersistence = flush;

  const closingGroup = signal<string | null>(null);
  const choosingPath = signal(false);
  const pathError = signal("");
  const version = Runtime.version();

  const hasModalOpen = () =>
    editingGroup() !== null || editor() !== null || searching() || settings()
    || notifying() || closingGroup() !== null || choosingPath() || finding() || searchOpen();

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
  const sidebarOnRight = () => sidebarPosition() === "right";
  effect(() => {
    sidebarPosition();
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
    const name = store.groupTitle(store.workspaceKey() || null);
    return name.replace(/^./u, (initial) => initial.toLocaleUpperCase());
  };

  win.set({
    title: "Termlevel", titleBar: { style: "hidden", height: token("height-titlebar") },
    minSize: { width: 640, height: 420 },
  });
  const editorTitle = () => pathBasename(store.standaloneEditor().activePath ?? "") || "Editor";
  effect(() => win.set({
    title: store.editorShowing()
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
    settings: () => settings.set(true),
    toggleSidebar,
    newTerminal: () => { store.addTab(store.workspaceKey() || null); },
  };
  function openCurrentFiles() {
    if (!store.workspaceKey()) {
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

  installMenusAndKeys({ store, actions, system, openCurrentFiles, openSearch, openFindInTerminal });

  function SidebarToggle() {
    return <IconButton circle icon={sidebarOnRight() ? "sidebarRight" : "sidebar"} tooltipPlacement="bottom"
      label={store.expanded() ? "Collapse sidebar" : "Expand sidebar"} testID="toggle-sidebar" onPress={actions.toggleSidebar} />;
  }

  return <View class="relative flex-1 bg-chrome font-sans text-foreground"
    onLayout={({ bounds }) => { if (windowHeight() !== bounds.size.height) windowHeight.set(bounds.size.height); if (windowWidth() !== bounds.size.width) windowWidth.set(bounds.size.width); }}>
    <View testID="window-toolbar" desktop={{ windowDrag: true }}
      class="relative h-(--height-titlebar) shrink-0 flex-row items-center"
      style={{ paddingLeft: titleBar().left + token("gap-pane"), paddingRight: titleBar().right + token("gap-pane") }}>
      <If when={!sidebarOnRight()}>
        <View desktop={{ windowDrag: false }}><SidebarToggle /></View>
      </If>
      <View class="absolute inset-0 items-center justify-center" style={{ pointerEvents: "none" }}>
        <Type role="label">{store.editorShowing() ? `Editor · ${editorTitle()}` : store.filesShowing() ? `Editor · ${titleGroup()}` : "Termlevel"}</Type>
      </View>
      <View testID="global-actions" desktop={{ windowDrag: false }} class="ml-auto flex-row items-center gap-0.5">
        <IconButton icon="plus" tooltipPlacement="bottom" label={store.workspaceKey() ? `New terminal in ${store.groupTitle(store.workspaceKey())}` : "New ungrouped terminal"} testID="titlebar-new-terminal" onPress={actions.newTerminal} />
        <IconButton icon="files" tooltipPlacement="bottom" label="Editor" testID="titlebar-editor" onPress={openCurrentFiles} />
        <IconButton icon="folderPlus" tooltipPlacement="bottom" label="New group" testID="new-group" onPress={actions.newGroup} />
        <IconButton icon="search" tooltipPlacement="bottom" label="Search" testID="search-files" onPress={openSearch} />
        <View ref={ref => { notificationAnchor = ref; }} class="relative">
          <IconButton icon="bell" tooltipPlacement="bottom" label={notifications.unread() ? `Notifications (${notifications.unread()} unread)` : "Notifications"} testID="notifications" selected={notifying()}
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
              git={git} files={files} previewSurface={props.previewSurface} notify={notifications.publish} finding={finding} findQuery={findQuery} />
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
        // All navigation states share one surface; elevation signals an overlay.
        backgroundColor: token("sidebar"),
        borderWidth: sidebarFloating() ? 1 : 0,
        borderColor: token("sidebar-border"),
        borderRadius: token("radius-panel"),
        boxShadow: sidebarFloating() ? [{ x: sidebarOnRight() ? -6 : 6, y: 0, blur: 28, color: token("panel-shadow") }] : [],
      }}>
      <Sidebar workspace={store} actions={actions} groupEditor={editingGroup} position={sidebarPosition()}
        expanded={sidebarOpen} indicator={workingIndicator} tabDropAction={tabDropAction} />
    </View>

    <WorkspaceDialogs store={store} preview={preview} version={version} search={props.search}
      notifications={notifications} notificationAnchor={() => notificationAnchor}
      windowHeight={windowHeight} windowWidth={windowWidth}
      editor={editor} draft={draft} saveEditor={saveEditor}
      searching={searching} query={query} closingGroup={closingGroup}
      choosingPath={choosingPath} pathError={pathError} notifying={notifying}
      searchOpen={searchOpen} settings={settings} appearance={appearance}
      sidebarPosition={sidebarPosition} terminalIdentity={terminalIdentity}
      workingIndicator={workingIndicator} tabDropAction={tabDropAction}
      systemNotifications={systemNotifications} systemNotificationStatus={systemNotificationStatus}
      toggleSystemNotifications={toggleSystemNotifications} system={system} />

    <ModifierGestures modifier="shift" active={!preview}
      onDoubleTap={({ modifier }) => { if (modifier === "shift") openSearch(); }} />
  </View>;
}
