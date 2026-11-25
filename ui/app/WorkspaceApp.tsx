import { effect, keymap, platform, Scroll, setColorScheme, signal, Text, token, View, type ViewRef } from "nsh";
import { Button, Input, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Application, currentWindow, Menu, titleBar } from "nsh/desktop";
import { ModifierGestures, Runtime, Sessions, TerminalEngine } from "termlevel/native";
import { TilingCanvas } from "../workspace/TilingCanvas";
import { nativeGit } from "../git/native-git";
import { nativeFileTransport } from "../files/native-files";
import { revealInFiles } from "../files/open-at";
import { nativeSearch } from "../search/native-search";
import { SearchPanel } from "../search/SearchPanel";
import type { SearchTransport, TerminalHit } from "../search/types";
import type { GitTransport } from "../git/git-types";
import type { FilesTransport } from "../files/types";
import { Action, AppDialog, DialogActions, fieldClass, IconButton } from "../shared/controls";
import { Icon } from "../shared/icons";
import { GroupPathDialog } from "../workspace/GroupPathDialog";
import { createNotificationCenter } from "../notifications/notifications";
import { NotificationPanel } from "../notifications/NotificationPanel";
import { SettingsDialog } from "../settings/SettingsDialog";
import { Sidebar, type SidebarActions } from "../workspace/Sidebar";
import { Type } from "../shared/type";
import { groupColor } from "../shared/theme";
import { applyFonts, interfaceFont, monoFont } from "../shared/fonts";
import { writeWorkspaceSnapshot } from "../workspace/persistence";
import { createWorkspace, type Tab, type Workspace } from "../workspace/state";
import type { Appearance, TabDropAction, TerminalIdentity, WorkspaceSnapshot } from "../workspace/workspace-snapshot";
import type { WorkingIndicatorKind } from "../shared/WorkingIndicator";
import type { PreviewSurface } from "../terminal/TerminalSurface";

type Editor = { title: string; value: string; save: (value: string) => void };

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
  const search = props.search ?? (preview ? undefined : nativeSearch);
  const terminalIdentity = signal<TerminalIdentity>(props.snapshot?.terminalIdentity ?? "termlevel");
  const store = props.workspace ?? createWorkspace(preview ? undefined : {
    cwd: Runtime.cwd(), list: Sessions.list,
    open: (cwd) => Sessions.open(cwd, token("terminal-foreground"), token("terminal-background"), props.shell, terminalIdentity()),
    close: Sessions.close,
  }, { snapshot: props.snapshot ?? null });
  const win = currentWindow();
  const editor = signal<Editor | null>(null);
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
    if (notice.sessionId && store.tab(notice.sessionId)) store.select(notice.sessionId);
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
  let searchAnchor: ViewRef | undefined;
  const appearance = signal<Appearance>(props.snapshot?.appearance ?? "system");
  const tabDropAction = signal<TabDropAction>(props.snapshot?.tabDropAction ?? "group");
  const workingIndicator = signal<WorkingIndicatorKind>(props.snapshot?.workingIndicator ?? "bars");
  effect(() => { setColorScheme(appearance()); });
  effect(() => { applyFonts(); });

  // Workspace changes are low frequency; coalesce bursts and flush on exit.
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSaved = "";
  const serializedWorkspace = () => JSON.stringify(store.snapshot({
    terminalIdentity: terminalIdentity(), appearance: appearance(), interfaceFont: interfaceFont(), monoFont: monoFont(),
    workingIndicator: workingIndicator(), tabDropAction: tabDropAction(),
    systemNotifications: systemNotifications(),
  }));
  async function flushWorkspace() {
    if (!props.persist) return;
    if (saveTimer !== undefined) { clearTimeout(saveTimer); saveTimer = undefined; }
    const serialized = serializedWorkspace();
    if (serialized === lastSaved) return;
    lastSaved = serialized;
    await writeWorkspaceSnapshot(serialized);
  }
  if (props.persist) {
    effect(() => {
      const serialized = serializedWorkspace();
      if (serialized === lastSaved) return;
      if (saveTimer !== undefined) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { saveTimer = undefined; void flushWorkspace(); }, 250);
    });
  }

  win.on("close", () => {
    void flushWorkspace();
    if (!preview) Sessions.shutdown();
  });
  Application.on("quit", async () => {
    await flushWorkspace();
    if (preview) return;
    Sessions.shutdown();
    // NSH allows at most 200 ms for quit cleanup. Children get a brief
    // hangup grace period in Rust; wait for reaping within that budget.
    for (let attempt = 0; attempt < 30 && !Sessions.settled(); attempt++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
  });
  const closingGroup = signal<string | null>(null);
  const choosingPath = signal(false);
  const pathError = signal("");
  const version = Runtime.version();
  effect(() => {
    const modal = editingGroup() !== null || editor() !== null || searching() || settings() || notifying() || closingGroup() !== null || choosingPath() || finding() || searchOpen() || store.canvasBlocked();
    if (modal) { store.resizing.set(false); store.cancelPaneDrag(); }
    store.inputBlocked.set(modal || store.resizing());
  });
  const terminalAction = (action: () => void) => () => { if (!store.inputBlocked()) action(); };

  /** Search is global, but it does not stack over another dialog. */
  function canOpenSearch() {
    return !searchOpen() && editingGroup() === null && editor() === null && !searching()
      && !settings() && !notifying() && closingGroup() === null && !choosingPath() && !finding();
  }
  function openSearch() {
    if (canOpenSearch()) searchOpen.set(true);
  }
  function openSearchResult(path: string, line: number, column: number) {
    const id = store.workspaceKey();
    if (!id || !revealInFiles(store, id, path, line, column)) {
      notifications.report("Could not open search result", "Save the file open in Files first, or select a group.");
      return;
    }
    searchOpen.set(false);
  }
  const sidebarHovered = signal(false);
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
  effect(() => win.set({
    title: store.filesShowing()
      ? `Files — ${titleGroup()} — Termlevel`
      : store.canvasBlocked()
      ? `${store.activeGitView() === "changes" ? "Changes" : "History"} — ${titleGroup()} — Termlevel`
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
    renameTab: (id) => edit("Rename terminal", store.tab(id)?.title ?? "", (title) => store.patchTab(id, { title, customTitle: true })),
    newGroup: () => { pathError.set(""); choosingPath.set(true); },
    closeGroup: closingGroup.set,
    search: () => { query.set(""); searching.set(true); },
    settings: () => settings.set(true),
    toggleSidebar,
    newTerminal: () => { store.addTab(store.workspaceKey() || null); },
  };
  function openCurrentFiles() {
    if (!store.workspaceKey()) {
      void Menu.popup([{ label: "Select a tab group to open Files", disabled: true }]);
      return;
    }
    store.openFiles();
  }

  // Application shortcuts use Command on macOS, preserving shell Control keys.
  const shortcuts: Record<string, () => void> = {
    "mod+t": actions.newTerminal,
    "mod+w": () => {
      if (store.filesShowing()) { store.closeFiles(store.workspaceKey()); return; }
      const view = store.activeGitView(); if (view) { store.closeGitView(store.workspaceKey(), view); return; }
      const id = store.activeId(); if (id) store.closeTab(id);
    },
    "mod+b": toggleSidebar,
    "mod+d": terminalAction(() => { store.splitTerminal("right"); }),
    "mod+shift+d": terminalAction(() => { store.splitTerminal("down"); }),
    "mod+shift+enter": terminalAction(store.toggleZoom),
    "mod+shift+g": actions.newGroup,
    "mod+k": actions.search,
    "mod+f": () => { if (editor() === null && !searching() && !settings() && editingGroup() === null && closingGroup() === null && !choosingPath() && !store.canvasBlocked()) finding.set(true); },
    "mod+,": actions.settings,
    "ctrl+tab": () => store.step(1),
    "ctrl+shift+tab": () => store.step(-1),
  };
  for (const [key, handler] of Object.entries(shortcuts)) keymap.bind(key, handler, { when: "always" });
  for (const [key, direction] of [["left", "left"], ["right", "right"], ["up", "up"], ["down", "down"]] as const) {
    keymap.bind(`mod+alt+${key}`, terminalAction(() => store.focusDirection(direction)), { when: "always" });
    keymap.bind(`mod+alt+shift+${key}`, terminalAction(() => store.focusDirection(direction, true)), { when: "always" });
  }
  for (let n = 1; n <= 9; n++) keymap.bind(`mod+${n}`, () => {
    const tab = store.tabs()[n - 1];
    if (tab) store.select(tab.id);
  }, { when: "always" });

  Menu.setApplicationMenu([
    platform.os === "macos" && { label: "Termlevel", submenu: [
      { label: "About Termlevel", onSelect: actions.settings },
      { label: "Settings…", shortcut: "mod+,", onSelect: actions.settings },
      { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "showAll" },
      { type: "separator" }, { role: "quit" },
    ] },
    { label: "File", submenu: [
      { label: "New terminal", shortcut: "mod+t", onSelect: actions.newTerminal },
      { label: "New group…", shortcut: "mod+shift+g", onSelect: actions.newGroup },
      { label: "Files", onSelect: openCurrentFiles },
      { type: "separator" },
      { label: "Close terminal", shortcut: "mod+w", onSelect: shortcuts["mod+w"] },
    ] },
    { label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
    { label: "View", submenu: [
      { label: "Toggle sidebar", shortcut: "mod+b", onSelect: shortcuts["mod+b"] },
      { label: "Find a terminal…", shortcut: "mod+k", onSelect: actions.search },
      { label: "Find in terminal…", shortcut: "mod+f", onSelect: () => finding.set(true) },
      { label: "Search everywhere…", onSelect: openSearch },
      { type: "separator" },
      { label: "Split right", shortcut: "mod+d", onSelect: shortcuts["mod+d"] },
      { label: "Split down", shortcut: "mod+shift+d", onSelect: shortcuts["mod+shift+d"] },
      { label: "Maximize / restore pane", shortcut: "mod+shift+enter", onSelect: shortcuts["mod+shift+enter"] },
      { label: "Hide pane", onSelect: () => store.hidePane() },
      { label: "Equalize layout", onSelect: store.equalizeLayout },
      { type: "separator" }, { role: "toggleFullScreen" },
    ] },
    { label: "Window", submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "close" }] },
  ]);

  const terminalMatches = (needle: string) => store.tabs().filter((tab) =>
    `${tab.title} ${tab.liveCwd ?? tab.cwd} ${store.groupTitle(tab.groupId)}`.toLowerCase().includes(needle.toLowerCase()));
  const searchResults = () => terminalMatches(query());
  function terminalState(tab: Tab): { state: string; color: string } {
    const state = tab.status?.state;
    const group = tab.groupId ? groupColor(store.group(tab.groupId)?.color) : token("primary");
    if (state === "blocked") return { state, color: token("notification-warning") };
    if (state === "done") return { state, color: token("notification-success") };
    if (state === "error" || state === "hostError" || state === "exited" || tab.state === "error") {
      return { state: state ?? "error", color: token("destructive") };
    }
    if (state === "working" || state === "idle" || tab.state === "running") {
      return { state: state ?? tab.state ?? "running", color: group };
    }
    return { state: state ?? tab.state ?? "idle", color: token("subtle-foreground") };
  }
  function searchTerminals(needle: string): TerminalHit[] {
    const trimmed = needle.trim();
    return terminalMatches(trimmed).slice(0, trimmed ? 20 : 8).map((tab) => {
      const { state, color } = terminalState(tab);
      return {
        id: tab.id,
        title: tab.title,
        detail: `${store.groupTitle(tab.groupId)} · ${tab.liveCwd ?? tab.cwd}`,
        state,
        color,
      };
    });
  }
  function openTerminal(id: string) {
    if (!store.tab(id)) return;
    store.select(id);
    searchOpen.set(false);
  }

  return <TerminalEngine class="relative flex-1 bg-chrome font-sans text-foreground"
    onLayout={({ bounds }) => { if (windowHeight() !== bounds.size.height) windowHeight.set(bounds.size.height); if (windowWidth() !== bounds.size.width) windowWidth.set(bounds.size.width); }}>
    <View testID="window-toolbar" desktop={{ windowDrag: true }}
      class="relative h-(--height-titlebar) shrink-0 flex-row items-center"
      style={{ paddingLeft: titleBar().left + token("gap-pane"), paddingRight: titleBar().right + token("gap-pane") }}>
      <View desktop={{ windowDrag: false }}>
        <IconButton circle icon="sidebar" label={store.expanded() ? "Collapse sidebar" : "Expand sidebar"}
          testID="toggle-sidebar" onPress={actions.toggleSidebar} />
      </View>
      <View class="absolute inset-0 items-center justify-center" style={{ pointerEvents: "none" }}
        ref={(ref) => { searchAnchor = ref; }}>
        <Type role="label">{store.filesShowing() ? `Files · ${titleGroup()}` : store.canvasBlocked() ? `${store.activeGitView() === "changes" ? "Changes" : "History"} · ${titleGroup()}` : "Termlevel"}</Type>
      </View>
      <View testID="global-actions" desktop={{ windowDrag: false }} class="ml-auto flex-row items-center gap-0.5">
        <IconButton icon="plus" label={store.workspaceKey() ? `New terminal in ${store.groupTitle(store.workspaceKey())}` : "New ungrouped terminal"} testID="titlebar-new-terminal" onPress={actions.newTerminal} />
        <IconButton icon="gitBranch" label="Git" testID="titlebar-git" onPress={() => {
          if (!store.workspaceKey()) {
            void Menu.popup([{ label: "Select a tab group to open Git", disabled: true }]);
            return;
          }
          void Menu.popup([
            { label: "Changes", onSelect: () => store.openGitView("changes") },
            { label: "History", onSelect: () => store.openGitView("history") },
          ]);
        }} />
        <IconButton icon="files" label="Files" testID="titlebar-files" onPress={openCurrentFiles} />
        <IconButton icon="folderPlus" label="New group" testID="new-group" onPress={actions.newGroup} />
        <IconButton icon="search" label="Search" testID="search-files" onPress={openSearch} />
        <View ref={ref => { notificationAnchor = ref; }} class="relative">
          <IconButton icon="bell" label={notifications.unread() ? `Notifications (${notifications.unread()} unread)` : "Notifications"} testID="notifications" selected={notifying()}
            onPress={() => { notifying.update(value => !value); if (notifying()) notifications.read(); }} />
          <If when={notifications.unread() > 0}>
            <View testID="notifications-unread" class="absolute right-0 top-0 h-2 w-2 rounded-full bg-primary" style={{ pointerEvents: "none" }} />
          </If>
        </View>
        <IconButton icon="settings" label="Settings" testID="settings" onPress={actions.settings} />
      </View>
    </View>
    <View class="min-h-0 flex-1 px-(--gap-pane) pb-(--gap-pane)">
      <ResizablePanelGroup class="min-h-0 flex-1"
        disabled={!store.expanded()}
        handleClass={store.expanded() ? "bg-transparent group-hover:bg-sidebar-border group-active:bg-ring" : "bg-transparent"}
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
          <View class="h-full min-w-0 flex-1" style={{ paddingLeft: token("gap-pane") / 2 }}>
            <TilingCanvas workspace={store} preview={preview} rename={actions.renameTab} newGroup={actions.newGroup}
              git={git} files={files} previewSurface={props.previewSurface} notify={notifications.publish} finding={finding} findQuery={findQuery} />
          </View>
        </ResizablePanel>
      </ResizablePanelGroup>
    </View>

    <If when={notifications.toast()}>{(notice) =>
      <View testID="notification-toast" class="absolute flex-row items-start gap-2 rounded-(--radius-overlay) border border-border bg-popover p-3"
        style={{ top: token("height-titlebar") + token("gap-pane"), right: token("gap-pane"), width: Math.min(360, windowWidth() - 2 * token("gap-pane")), zIndex: 100, boxShadow: [{ x: 0, y: 8, blur: 24, color: token("panel-shadow") }] }}>
        <Icon name={notice().level === "error" ? "xCircle" : "check"} size={16} color={token(notice().level === "error" ? "destructive" : "notification-info")} />
        <View class="min-w-0 flex-1 gap-1">
          <Type role="label" tone="popover-foreground">{notice().title}</Type>
          <Type role="caption" tone="popover-foreground" lines={3}>{notice().body}</Type>
        </View>
        <IconButton icon="close" label="Dismiss notification" testID="toast-dismiss" onPress={notifications.dismissToast} />
      </View>
    }</If>

    {/* Window-level presentation escapes the narrow panel's native clipping. */}
    <View testID="sidebar-panel" class="absolute"
      onMouseEnter={() => { if (!store.expanded()) sidebarHovered.set(true); }}
      onMouseLeave={() => sidebarHovered.set(false)}
      style={{
        top: token("height-titlebar"),
        bottom: token("gap-pane"),
        left: token("gap-pane"),
        width: store.expanded() ? sidebarLayoutWidth() - token("gap-pane") / 2 : sidebarOpen() ? store.sidebarWidth() : token("width-sidebar-collapsed"),
        zIndex: 10,
        // All navigation states share one surface; elevation signals an overlay.
        backgroundColor: token("sidebar"),
        borderWidth: sidebarFloating() ? 1 : 0,
        borderColor: token("sidebar-border"),
        borderRadius: token("radius-panel"),
        boxShadow: sidebarFloating() ? [{ x: 6, y: 0, blur: 28, color: token("panel-shadow") }] : [],
      }}>
      <Sidebar workspace={store} actions={actions} groupEditor={editingGroup} expanded={sidebarOpen} indicator={workingIndicator} tabDropAction={tabDropAction} />
    </View>

    <AppDialog testID="name-dialog" open={editor() !== null} label={editor()?.title ?? "Edit name"} title={editor()?.title}
      frame="w-[320px]" dismiss={() => editor.set(null)}>
      <Input testID="name-input" value={draft()} onChange={({ value }) => draft.set(value)}
        onSubmit={saveEditor} autoFocus placeholder="Name" maxLength={80}
        class={fieldClass} />
      <DialogActions>
        <Action onPress={() => editor.set(null)}>Cancel</Action>
        <Action primary testID="save-name" onPress={saveEditor}>Save</Action>
      </DialogActions>
    </AppDialog>

    <AppDialog testID="search-dialog" open={searching()} label="Find a terminal" title="Find a terminal"
      frame="w-[380px]" dismiss={() => searching.set(false)}>
      <Input testID="terminal-search" value={query()} onChange={({ value }) => query.set(value)}
        autoFocus placeholder="Name or group" onSubmit={() => {
          const tab = searchResults()[0];
          if (tab) { store.select(tab.id); searching.set(false); }
        }} class={fieldClass} />
      <Scroll class="max-h-[240px]">
        <Each of={searchResults()} key={(tab) => tab.id}>{(tab) =>
          <Button testID={`search-${tab().id}`} onPress={() => { store.select(tab().id); searching.set(false); }}
            class="h-(--height-tab) flex-row items-center gap-2 rounded-(--radius-tab) px-2 hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring">
            <Icon name="terminal" size={13} color={token("icon")} />
            <Text class="min-w-0 flex-1 text-(length:--text-body) text-foreground" style={{ numberOfLines: 1 }}>{tab().title}</Text>
            <Text class="text-(length:--text-caption) text-muted-foreground">{store.groupTitle(tab().groupId)}</Text>
          </Button>
        }</Each>
        <If when={searchResults().length === 0}><Text class="px-2 py-3 text-(length:--text-body) text-muted-foreground">No matching terminals.</Text></If>
      </Scroll>
    </AppDialog>

    <AppDialog open={closingGroup() !== null} role="alertdialog" label="Delete group"
      title={closingGroup() ? `Delete ${store.groupTitle(closingGroup())}?` : undefined}
      description={store.filesUnsaved() && store.filesShowing() && closingGroup() === store.workspaceKey()
        ? "Unsaved edits in Files will be discarded. Terminals in this group will close and their processes will end."
        : preview ? "All terminals in this group will close. Their preview output will be discarded." : "All terminals in this group will close and their running processes will end."}
      frame="w-[340px]" dismiss={() => closingGroup.set(null)}>
      <DialogActions>
        <Action onPress={() => closingGroup.set(null)}>Cancel</Action>
        <Action destructive testID="confirm-close-group" onPress={() => {
          const id = closingGroup(); if (id) store.closeGroup(id); closingGroup.set(null);
        }}>Delete group</Action>
      </DialogActions>
    </AppDialog>

    <GroupPathDialog open={choosingPath()} error={pathError()} dismiss={() => choosingPath.set(false)}
      paths={[...new Set([
        store.activeTab()?.liveCwd ?? store.activeTab()?.cwd,
        ...store.tabs().map((tab) => tab.liveCwd ?? tab.cwd),
        Runtime.home(),
      ].filter((cwd): cwd is string => !!cwd))]}
      onChoose={(cwd) => { choosingPath.set(false); store.addGroup(cwd); }}
      onBrowse={() => {
        const start = store.activeTab()?.liveCwd ?? store.activeTab()?.cwd ?? "";
        void Runtime.pickFolder(start).then((picked) => {
          if (!choosingPath()) return;
          if (picked) { choosingPath.set(false); store.addGroup(picked); }
        }).catch((error: unknown) => {
          const message = error instanceof Error ? error.message : "Could not open the folder dialog.";
          pathError.set(message);
          notifications.report("Could not open folder dialog", message);
        });
      }} />
    <If when={notifying() ? notificationAnchor : undefined}>{(anchor) =>
      <NotificationPanel anchor={anchor()} windowHeight={windowHeight()} windowWidth={windowWidth()} entries={notifications.entries()} close={() => notifying.set(false)}
        clear={notifications.clear} dismiss={notifications.dismiss}
        sessionTitle={id => store.tab(id)?.title}
        sessionDetail={id => {
          const tab = store.tab(id);
          if (!tab) return "";
          const path = tab.liveCwd ?? tab.cwd;
          const name = path.split(/[\\/]/).filter(Boolean).at(-1) || path;
          const group = tab.groupId ? store.groupTitle(tab.groupId) : "";
          return group ? `${name} · ${group}` : name;
        }}
        select={id => { if (store.tab(id)) store.select(id); notifying.set(false); }} />
    }</If>
    <If when={searchOpen() ? searchAnchor : undefined}>{(anchor) =>
      <SearchPanel anchor={anchor()} groupId={store.workspaceKey()}
        root={store.group(store.workspaceKey())?.cwd ?? ""}
        groupTitle={store.groupTitle(store.workspaceKey() || null)}
        transport={search} windowHeight={windowHeight()} windowWidth={windowWidth()}
        searchTerminals={searchTerminals} openTerminal={openTerminal}
        close={() => searchOpen.set(false)} openResult={openSearchResult} />
    }</If>
    <ModifierGestures modifier="shift" active={!preview}
      onDoubleTap={({ modifier }) => { if (modifier === "shift") openSearch(); }} />
    <SettingsDialog open={settings()} dismiss={() => settings.set(false)} appearance={appearance}
      terminalIdentity={terminalIdentity} fontSize={store.fontSize} version={version} preview={preview} scrollback={store.scrollback} clipboardRead={store.clipboardRead}
      workingIndicator={workingIndicator} tabDropAction={tabDropAction}
      openLinkEditor={store.openLinkEditor} openLinkCommand={store.openLinkCommand}
      linkSchemes={store.linkSchemes} linkUrls={store.linkUrls} linkPaths={store.linkPaths} linkRules={store.linkRules}
      systemNotifications={systemNotifications} systemNotificationStatus={systemNotificationStatus} setSystemNotifications={toggleSystemNotifications}
      scrollbackMin={Runtime.scrollbackMin()} scrollbackMax={Runtime.scrollbackMax()} scrollbackStep={Runtime.scrollbackStep()} />
  </TerminalEngine>;
}

