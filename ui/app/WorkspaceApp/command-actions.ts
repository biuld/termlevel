import type { Signal } from "nsh";
import { isHomeWorkspaceKey, workspaceGroupId } from "../../hosts";
import type { SearchActionItem } from "../../search/types";
import type { SettingsPage } from "../../settings/SettingsDialog";
import type { SettingsStore } from "../../state";
import type { SidebarActions } from "../../workspace/Sidebar";
import type { Workspace } from "../../workspace/state";
import { buildGitCommandActions } from "./git-command-actions";

export interface WorkspaceActionContext {
  store: Workspace;
  settings: SettingsStore;
  actions: SidebarActions;
  settingsOpen: Signal<boolean>;
  settingsPage: Signal<SettingsPage>;
  openCurrentFiles: () => void;
  toggleCurrentEditor: () => void;
  openFindInTerminal: () => void;
  refreshWorkspace: () => void;
  openNotifications: () => void;
  openPortForwards?: () => void;
}

/**
 * Builds the live, context-aware catalog of executable workspace actions surfaced
 * in Search Everywhere's `Actions` tab, `>` command prefix, and `All` results.
 */
export function buildWorkspaceActions(ctx: WorkspaceActionContext): SearchActionItem[] {
  const { store, settings, actions } = ctx;
  const activeId = store.activeId();
  const activeTab = activeId ? store.tabStructural(activeId) : undefined;
  const groupKey = store.workspaceKey();
  const groupId = workspaceGroupId(groupKey);
  const inHome = isHomeWorkspaceKey(groupKey);
  const inEditor = store.editorShowing() || store.filesShowing();
  const inSplit = activeId ? store.inSplit(activeId) : false;

  const openSettingsAt = (page: SettingsPage) => {
    ctx.settingsPage.set(page);
    ctx.settingsOpen.set(true);
  };

  const items: SearchActionItem[] = [
    // Terminal actions
    {
      id: "new-terminal",
      title: "New terminal",
      category: "Terminal",
      detail: groupId ? `Open a shell in ${store.groupTitle(groupId)}` : "Open an ungrouped shell",
      keywords: ["shell", "tab", "open", "create"],
      shortcut: "⌘T",
      icon: "plus",
      run: actions.newTerminal,
    },
    {
      id: "find-terminal",
      title: "Find a terminal…",
      category: "Terminal",
      detail: "Quick switcher for open terminal tabs",
      keywords: ["switch", "jump", "tab"],
      shortcut: "⌘K",
      icon: "terminal",
      run: actions.search,
    },
    {
      id: "find-in-terminal",
      title: inEditor ? "Find in file…" : "Find in terminal…",
      category: inEditor ? "Editor" : "Terminal",
      detail: inEditor ? "Open editor find bar" : "Search active terminal scrollback",
      keywords: ["search", "scrollback", "buffer"],
      shortcut: "⌘F",
      icon: "search",
      run: ctx.openFindInTerminal,
    },
    {
      id: "next-terminal",
      title: "Next terminal",
      category: "Terminal",
      keywords: ["cycle", "switch", "tab"],
      shortcut: "⌃⇥",
      icon: "arrow",
      run: () => store.step(1),
    },
    {
      id: "previous-terminal",
      title: "Previous terminal",
      category: "Terminal",
      keywords: ["cycle", "switch", "tab"],
      shortcut: "⌃⇧⇥",
      icon: "arrow",
      run: () => store.step(-1),
    },
  ];

  if (activeId && activeTab) {
    items.push(
      {
        id: "rename-terminal",
        title: "Rename active terminal",
        category: "Terminal",
        detail: activeTab.title,
        keywords: ["title", "label"],
        icon: "terminal",
        run: () => actions.renameTab(activeId),
      },
      {
        id: "toggle-pin-terminal",
        title: activeTab.pinned ? "Unpin active terminal" : "Pin active terminal",
        category: "Terminal",
        detail: activeTab.title,
        keywords: ["pin", "unpin", "tab"],
        icon: "pin",
        stateLabel: activeTab.pinned ? "Pinned" : undefined,
        run: () => store.togglePin(activeId),
      },
      {
        id: "close-terminal",
        title: "Close active terminal",
        category: "Terminal",
        detail: activeTab.title,
        keywords: ["kill", "exit", "tab"],
        shortcut: "⌘W",
        icon: "close",
        run: () => store.requestCloseTab(activeId),
      },
      // Pane & Tiling
      {
        id: "split-right",
        title: "Split terminal right",
        category: "Pane",
        detail: "Open a new terminal pane to the right",
        keywords: ["tile", "vertical", "pane"],
        shortcut: "⌘D",
        icon: "splitRight",
        run: () => { store.splitTerminal("right"); },
      },
      {
        id: "split-down",
        title: "Split terminal down",
        category: "Pane",
        detail: "Open a new terminal pane below",
        keywords: ["tile", "horizontal", "pane"],
        shortcut: "⌘⇧D",
        icon: "splitDown",
        run: () => { store.splitTerminal("down"); },
      },
      {
        id: "toggle-zoom-pane",
        title: "Maximize / Restore pane",
        category: "Pane",
        detail: "Zoom the focused terminal pane",
        keywords: ["zoom", "fullscreen", "focus"],
        shortcut: "⌘⇧↵",
        icon: "maximize",
        run: store.toggleZoom,
      },
    );
  }

  if (inSplit) {
    items.push(
      {
        id: "hide-pane",
        title: "Hide active pane",
        category: "Pane",
        detail: "Remove focused pane from split without closing the session",
        keywords: ["unsplit", "layout"],
        icon: "minus",
        run: () => store.hidePane(),
      },
      {
        id: "equalize-layout",
        title: "Equalize pane layout",
        category: "Pane",
        detail: "Reset split dividers to equal sizes",
        keywords: ["balance", "resize", "split"],
        icon: "dashboard",
        run: store.equalizeLayout,
      },
    );
  }

  // Workspace & View actions
  items.push(
    {
      id: "new-group",
      title: "New group…",
      category: "Workspace",
      detail: "Create a project tab group from a directory",
      keywords: ["folder", "project", "directory"],
      shortcut: "⌘⇧G",
      icon: "groupPlus",
      run: actions.newGroup,
    },
    {
      id: "toggle-sidebar",
      title: store.expanded() ? "Collapse sidebar" : "Expand sidebar",
      category: "View",
      detail: "Toggle vertical tab sidebar",
      keywords: ["sidebar", "tabs", "toggle", "panel"],
      shortcut: "⌘B",
      icon: settings.sidebarPosition() === "right" ? "sidebarRight" : "sidebar",
      stateLabel: store.expanded() ? "Expanded" : "Collapsed",
      run: actions.toggleSidebar,
    },
    {
      id: "refresh-workspace",
      title: "Refresh workspace",
      category: "Workspace",
      detail: "Reload Files, Git status, and daemon host states",
      keywords: ["reload", "sync", "rescan"],
      shortcut: "⌘R",
      icon: "refresh",
      run: ctx.refreshWorkspace,
    },
    {
      id: "open-notifications",
      title: "Open notifications",
      category: "View",
      detail: "Show terminal and Git notification history",
      keywords: ["alerts", "bell", "history"],
      icon: "bell",
      run: ctx.openNotifications,
    },
    // Editor & Files
    {
      id: "toggle-editor",
      title: inEditor ? "Return to terminal" : "Toggle Editor",
      category: "Editor",
      detail: "Switch between terminal canvas and Editor",
      keywords: ["files", "code", "editor"],
      shortcut: "⌘⇧E",
      icon: "files",
      run: ctx.toggleCurrentEditor,
    },
  );

  if (!inHome && groupId) {
    items.push(
      {
        id: "open-files",
        title: "Open Files",
        category: "Editor",
        detail: `Browse files in ${store.groupTitle(groupId)}`,
        keywords: ["explorer", "tree", "directory"],
        icon: "folder",
        run: () => store.openFiles(),
      },
      {
        id: "open-git-changes",
        title: "Open Git Changes",
        category: "Git",
        detail: `View working-tree status and diffs in ${store.groupTitle(groupId)}`,
        keywords: ["diff", "status", "scm", "changes"],
        icon: "gitBranch",
        run: () => store.openGitView("changes", groupId),
      },
      {
        id: "open-git-history",
        title: "Open Git History",
        category: "Git",
        detail: `Browse commit graph, branches and worktrees in ${store.groupTitle(groupId)}`,
        keywords: ["log", "commits", "branches", "worktree"],
        icon: "history",
        run: () => store.openGitView("history", groupId),
      },
    );
  }

  if (inEditor) {
    items.push(
      {
        id: "editor-save",
        title: "Save file",
        category: "Editor",
        keywords: ["write", "buffer"],
        shortcut: "⌘S",
        icon: "save",
        run: () => store.editorActions.save(),
      },
      {
        id: "editor-close-tab",
        title: "Close active editor tab",
        category: "Editor",
        shortcut: "⌘W",
        icon: "close",
        run: () => store.editorActions.closeActiveTab(),
      },
      {
        id: "editor-reopen-tab",
        title: "Reopen closed editor tab",
        category: "Editor",
        shortcut: "⌘⇧T",
        icon: "history",
        run: () => { store.editorActions.reopenClosedTab?.(); },
      },
      {
        id: "editor-replace",
        title: "Find and replace in file…",
        category: "Editor",
        shortcut: "⌘⌥F",
        icon: "search",
        run: () => { store.editorActions.replace?.(); },
      },
      {
        id: "editor-go-to-line",
        title: "Go to line…",
        category: "Editor",
        shortcut: "⌃G",
        icon: "locate",
        run: () => { store.editorActions.goToLine?.(); },
      },
      {
        id: "editor-symbol-outline",
        title: "Go to symbol in file…",
        category: "Editor",
        shortcut: "⌘⇧O",
        icon: "outline",
        run: () => { store.editorActions.openSymbolOutline?.(); },
      },
      {
        id: "editor-toggle-preview",
        title: "Toggle document preview",
        category: "Editor",
        keywords: ["markdown", "render"],
        shortcut: "⌘⇧V",
        icon: "eye",
        run: () => { store.editorActions.togglePreview?.(); },
      },
    );
    if (store.filesShowing()) {
      items.push({
        id: "editor-toggle-tree",
        title: "Toggle file tree",
        category: "Editor",
        shortcut: "⌘\\",
        icon: "sidebar",
        run: () => { store.editorActions.toggleTree?.(); },
      });
    }
  }

  // Settings & Appearance
  const appearance = settings.appearance();
  const sidebarSide = settings.sidebarPosition();
  const shellIntegration = settings.shellIntegration();
  const loginShell = settings.loginShell();
  const hideFromScreenCapture = settings.hideFromScreenCapture();
  items.push(
    {
      id: "open-settings",
      title: "Open Settings…",
      category: "Settings",
      detail: "Configure appearance, terminal, editor, hosts and shortcuts",
      keywords: ["preferences", "config"],
      shortcut: "⌘,",
      icon: "settings",
      run: () => ctx.settingsOpen.set(true),
    },
    {
      id: "settings-hosts",
      title: "Manage Remote Hosts",
      category: "Settings",
      detail: "Pair, connect or inspect termleveld hosts",
      keywords: ["ssh", "remote", "daemon", "iroh", "p2p"],
      icon: "hosts",
      run: () => openSettingsAt("hosts"),
    },
    {
      id: "settings-terminal",
      title: "Settings: Terminal",
      category: "Settings",
      detail: "Scrollback, cursor style, identity and shell integration",
      keywords: ["preferences", "font", "cursor", "scrollback"],
      icon: "terminal",
      run: () => openSettingsAt("terminal"),
    },
    {
      id: "settings-editor",
      title: "Settings: Editor",
      category: "Settings",
      detail: "Soft wrap, tab size, auto-save and Git indicators",
      keywords: ["preferences", "wrap", "indent"],
      icon: "files",
      run: () => openSettingsAt("editor"),
    },
    {
      id: "settings-shortcuts",
      title: "Settings: Shortcuts",
      category: "Settings",
      detail: "View keyboard shortcuts and Double Shift search",
      keywords: ["keymap", "hotkeys", "keys"],
      icon: "settings",
      run: () => openSettingsAt("shortcuts"),
    },
    {
      id: "appearance-system",
      title: "Appearance: System",
      category: "Appearance",
      keywords: ["theme", "auto"],
      icon: "settings",
      stateLabel: appearance === "system" ? "Active" : undefined,
      run: () => settings.appearance.set("system"),
    },
    {
      id: "appearance-light",
      title: "Appearance: Light",
      category: "Appearance",
      keywords: ["theme", "bright"],
      icon: "settings",
      stateLabel: appearance === "light" ? "Active" : undefined,
      run: () => settings.appearance.set("light"),
    },
    {
      id: "appearance-dark",
      title: "Appearance: Dark",
      category: "Appearance",
      keywords: ["theme", "night"],
      icon: "settings",
      stateLabel: appearance === "dark" ? "Active" : undefined,
      run: () => settings.appearance.set("dark"),
    },
    {
      id: "toggle-sidebar-position",
      title: sidebarSide === "right" ? "Move sidebar to left" : "Move sidebar to right",
      category: "Appearance",
      keywords: ["sidebar", "position", "dock", "edge"],
      icon: sidebarSide === "right" ? "sidebar" : "sidebarRight",
      stateLabel: sidebarSide === "right" ? "Right" : "Left",
      run: () => settings.sidebarPosition.set(sidebarSide === "right" ? "left" : "right"),
    },
    {
      id: "toggle-shell-integration",
      title: "Toggle Shell Integration",
      category: "Settings",
      detail: "Automatic OSC 133 and OSC 7 hooks for new zsh, bash and fish sessions",
      keywords: ["osc", "prompt", "zsh", "bash", "fish"],
      icon: "terminal",
      stateLabel: shellIntegration ? "On" : "Off",
      run: () => settings.shellIntegration.set(!shellIntegration),
    },
    {
      id: "toggle-login-shell",
      title: "Toggle Login Shell",
      category: "Settings",
      detail: "Start new interactive shells as login shells (-l)",
      keywords: ["shell", "login", "profile", "session", "startup"],
      icon: "terminal",
      stateLabel: loginShell ? "On" : "Off",
      run: () => settings.loginShell.set(!loginShell),
    },
    {
      id: "toggle-hide-from-screen-capture",
      title: "Hide Window from Screen Capture",
      category: "Settings",
      detail: "Keep Termlevel out of screenshots, screen recordings and screen sharing",
      keywords: ["privacy", "screen", "share", "recording", "screenshot", "capture", "secret"],
      icon: "eyeOff",
      stateLabel: hideFromScreenCapture ? "On" : "Off",
      run: () => settings.hideFromScreenCapture.set(!hideFromScreenCapture),
    },
    ...(ctx.openPortForwards && settings.hosts().length > 0
      ? [{
          id: "port-forwarding",
          title: "Port Forwarding",
          category: "Hosts",
          detail: "Forward remote TCP ports over encrypted QUIC connections",
          keywords: ["port", "forward", "tunnel", "localhost", "remote", "proxy"],
          icon: "portForward" as const,
          run: () => ctx.openPortForwards?.(),
        }]
      : []),
    ...buildGitCommandActions({ store, settings, inEditor, inHome, groupId }),
  );

  return items;
}
