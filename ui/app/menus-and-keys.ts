import { cleanup, effect, keymap, platform } from "nsh";
import { Menu } from "nsh/desktop";
import type { SidebarActions } from "../workspace/Sidebar";
import type { Workspace } from "../workspace/state";
import type { SystemIntegration } from "./system-integration";

export function installMenusAndKeys(options: {
  store: Workspace;
  actions: SidebarActions;
  system: SystemIntegration;
  openCurrentFiles: () => void;
  openSearch: () => void;
  openFindInTerminal: () => void;
  refreshWorkspace: () => void;
}) {
  const { store, actions, system, openCurrentFiles, openSearch, openFindInTerminal, refreshWorkspace } = options;
  const terminalAction = (action: () => void) => () => { if (!store.inputBlocked()) action(); };

  // Application shortcuts use Command on macOS, preserving shell Control keys.
  const shortcuts: Record<string, () => void> = {
    "mod+t": actions.newTerminal,
    "mod+r": () => {
      if (!store.inputBlocked() || store.filesShowing() || store.editorShowing()) refreshWorkspace();
    },
    "mod+s": () => {
      if (store.editorShowing() || store.filesShowing()) store.editorActions.save();
    },
    "mod+\\": () => {
      if (store.filesShowing()) store.editorActions.toggleTree?.();
    },
    "mod+w": () => {
      if (store.editorShowing() || store.filesShowing()) { store.editorActions.closeActiveTab(); return; }
      const id = store.activeId();
      if (id) store.closeTab(id);
    },
    "mod+b": actions.toggleSidebar,
    "mod+d": terminalAction(() => { store.splitTerminal("right"); }),
    "mod+shift+d": terminalAction(() => { store.splitTerminal("down"); }),
    "mod+shift+enter": terminalAction(store.toggleZoom),
    "mod+shift+g": actions.newGroup,
    "mod+k": actions.search,
    "mod+f": openFindInTerminal,
    "mod+,": actions.settings,
    "ctrl+tab": () => store.step(1),
    "ctrl+shift+tab": () => store.step(-1),
  };

  const unbind: Array<() => void> = [];
  for (const [key, handler] of Object.entries(shortcuts)) {
    unbind.push(keymap.bind(key, handler, { when: "always" }));
  }
  for (const direction of ["left", "right", "up", "down"] as const) {
    unbind.push(keymap.bind(`mod+alt+${direction}`, terminalAction(() => store.focusDirection(direction)), { when: "always" }));
    unbind.push(keymap.bind(`mod+alt+shift+${direction}`, terminalAction(() => store.focusDirection(direction, true)), { when: "always" }));
  }
  for (let n = 1; n <= 9; n++) {
    unbind.push(keymap.bind(`mod+${n}`, () => {
      const tab = store.tabs()[n - 1];
      if (tab) store.select(tab.id);
    }, { when: "always" }));
  }
  cleanup(() => {
    for (const remove of unbind) remove();
  });

  effect(() => {
    const hasSessions = store.tabs().length > 0;
    const inMenuBar = system.showInMenuBar();
    const keepRunning = system.keepSessionsOnQuit();
    Menu.setApplicationMenu([
      platform.os === "macos" && { label: "Termlevel", submenu: [
        { label: "About Termlevel", onSelect: actions.settings },
        { label: "Settings…", shortcut: "mod+,", onSelect: actions.settings },
        { type: "separator" },
        { label: "Show in Menu Bar", checked: inMenuBar, onSelect: () => system.showInMenuBar.update((value) => !value) },
        { label: "Keep Sessions Running After Quitting", checked: keepRunning, onSelect: () => system.keepSessionsOnQuit.update((value) => !value) },
        { type: "separator" },
        { role: "hide" }, { role: "hideOthers" }, { role: "showAll" },
        { type: "separator" },
        { label: "Close All Sessions", disabled: !hasSessions, onSelect: system.closeAllSessions },
        { type: "separator" },
        { role: "quit" },
        { label: "Quit and Close All Sessions", shortcut: "mod+alt+q", onSelect: () => { void system.quitAndCloseAllSessions(); } },
      ] },
      { label: "File", submenu: [
        { label: "New terminal", shortcut: "mod+t", onSelect: actions.newTerminal },
        { label: "New group…", shortcut: "mod+shift+g", onSelect: actions.newGroup },
        { label: "Editor", onSelect: openCurrentFiles },
        { label: "Save", shortcut: "mod+s", onSelect: shortcuts["mod+s"] },
        { type: "separator" },
        { label: "Close terminal or tab", shortcut: "mod+w", onSelect: shortcuts["mod+w"] },
        { label: "Close All Sessions", disabled: !hasSessions, onSelect: system.closeAllSessions },
      ] },
      { label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
      { label: "View", submenu: [
        { label: "Refresh workspace", shortcut: "mod+r", onSelect: refreshWorkspace },
        { label: "Toggle sidebar", shortcut: "mod+b", onSelect: shortcuts["mod+b"] },
        { label: "Find a terminal…", shortcut: "mod+k", onSelect: actions.search },
        { label: "Find in terminal…", shortcut: "mod+f", onSelect: openFindInTerminal },
        { label: "Search everywhere…", onSelect: openSearch },
        { type: "separator" },
        { label: "Split right", shortcut: "mod+d", onSelect: shortcuts["mod+d"] },
        { label: "Split down", shortcut: "mod+shift+d", onSelect: shortcuts["mod+shift+d"] },
        { label: "Maximize / restore pane", shortcut: "mod+shift+enter", onSelect: shortcuts["mod+shift+enter"] },
        { label: "Hide pane", onSelect: () => store.hidePane() },
        { label: "Equalize layout", onSelect: store.equalizeLayout },
        { type: "separator" }, { role: "toggleFullScreen" },
      ] },
      { label: "Window", submenu: [
        { role: "minimize" },
        { role: "zoom" },
        { role: "close" },
      ] },
    ]);
  });
}
