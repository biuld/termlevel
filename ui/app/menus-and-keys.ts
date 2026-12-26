import { cleanup, effect, keymap, platform, token } from "nsh";
import { Menu } from "nsh/desktop";
import type { SidebarActions } from "../workspace/Sidebar";
import type { Workspace } from "../workspace/state";
import type { SystemIntegration } from "./system-integration";

export function installMenusAndKeys(options: {
  store: Workspace;
  actions: SidebarActions;
  system: SystemIntegration;
  openCurrentFiles: () => void;
  toggleCurrentEditor?: () => void;
  openSearch: () => void;
  openFindInTerminal: () => void;
  refreshWorkspace: () => void;
}) {
  const { store, actions, system, openCurrentFiles, toggleCurrentEditor, openSearch, openFindInTerminal, refreshWorkspace } = options;
  const terminalAction = (action: () => void) => () => { if (!store.inputBlocked()) action(); };
  const editorShowing = () => store.editorShowing() || store.filesShowing();

  // Application shortcuts use Command on macOS, preserving shell Control keys.
  const shortcuts: Record<string, () => void> = {
    "mod+t": actions.newTerminal,
    "mod+r": () => {
      if (!store.inputBlocked() || editorShowing()) refreshWorkspace();
    },
    "mod+s": () => {
      if (editorShowing()) store.editorActions.save();
    },
    "mod+\\": () => {
      if (store.filesShowing()) store.editorActions.toggleTree?.();
    },
    "mod+w": () => {
      if (editorShowing()) { store.editorActions.closeActiveTab(); return; }
      const id = store.activeId();
      if (id) store.requestCloseTab(id);
    },
    "mod+alt+f": () => {
      if (editorShowing()) store.editorActions.replace?.();
    },
    "mod+shift+[": () => {
      if (editorShowing()) store.editorActions.stepTab?.(-1);
    },
    "mod+shift+]": () => {
      if (editorShowing()) store.editorActions.stepTab?.(1);
    },
    "mod+shift+t": () => {
      if (editorShowing()) store.editorActions.reopenClosedTab?.();
    },
    "mod+shift+v": () => {
      if (editorShowing()) store.editorActions.togglePreview?.();
    },
    "mod+shift+e": () => {
      (toggleCurrentEditor ?? openCurrentFiles)();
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

  // Bind Control-based and Editor-scoped shortcuts only while an Editor view is
  // showing so terminal sessions retain Control sequences and ⌘⇧O link opening.
  effect(() => {
    if (!editorShowing()) return;
    const editorOnly = [
      keymap.bind("ctrl+g", () => { store.editorActions.goToLine?.(); }, { when: "always" }),
      keymap.bind("mod+shift+o", () => { store.editorActions.openSymbolOutline?.(); }, { when: "always" }),
      keymap.bind("ctrl+-", () => { store.editorActions.navigateBack?.(); }, { when: "always" }),
      keymap.bind("ctrl+shift+-", () => { store.editorActions.navigateForward?.(); }, { when: "always" }),
      keymap.bind("alt+f5", () => { store.editorActions.stepGitChange?.(1); }, { when: "always" }),
      keymap.bind("shift+alt+f5", () => { store.editorActions.stepGitChange?.(-1); }, { when: "always" }),
      keymap.bind("mod+=", () => {
        store.settings.editorFontSize.set(Math.min(24, (store.settings.editorFontSize() ?? token("text-body")) + 1));
      }, { when: "always" }),
      keymap.bind("mod+shift+=", () => {
        store.settings.editorFontSize.set(Math.min(24, (store.settings.editorFontSize() ?? token("text-body")) + 1));
      }, { when: "always" }),
      keymap.bind("mod+-", () => {
        store.settings.editorFontSize.set(Math.max(10, (store.settings.editorFontSize() ?? token("text-body")) - 1));
      }, { when: "always" }),
      keymap.bind("mod+0", () => {
        store.settings.editorFontSize.set(null);
      }, { when: "always" }),
    ];
    cleanup(() => {
      for (const remove of editorOnly) remove();
    });
  });

  effect(() => {
    const inMenuBar = system.showInMenuBar();
    const keepRunning = system.keepSessionsOnQuit();
    const hideCapture = system.hideFromScreenCapture();
    const inEditor = editorShowing();
    Menu.setApplicationMenu([
      platform.os === "macos" && { label: "Termlevel", submenu: [
        { label: "About Termlevel", onSelect: actions.settings },
        { label: "Settings…", symbol: "gearshape", shortcut: "mod+,", onSelect: actions.settings },
        { type: "separator" },
        { label: "Show in Menu Bar", checked: inMenuBar, onSelect: () => system.showInMenuBar.update((value) => !value) },
        { label: "Keep Sessions Running After Quitting", checked: keepRunning, onSelect: () => system.keepSessionsOnQuit.update((value) => !value) },
        { type: "separator" },
        { role: "hide" }, { role: "hideOthers" }, { role: "showAll" },
        { type: "separator" },
        { role: "quit" },
        { label: "Quit and Close All Sessions", symbol: "xmark.circle", shortcut: "mod+alt+q", destructive: true, onSelect: () => { void system.quitAndCloseAllSessions(); } },
      ] },
      { label: "File", submenu: [
        { label: "New terminal", symbol: "terminal", shortcut: "mod+t", onSelect: actions.newTerminal },
        { label: "New group…", symbol: "folder.badge.plus", shortcut: "mod+shift+g", onSelect: actions.newGroup },
        { label: "Toggle Editor", symbol: "doc.text", shortcut: "mod+shift+e", onSelect: shortcuts["mod+shift+e"] },
        { label: "Save", symbol: "square.and.arrow.down", shortcut: "mod+s", onSelect: shortcuts["mod+s"] },
        { label: "Reopen closed tab", symbol: "arrow.uturn.backward", shortcut: "mod+shift+t", onSelect: shortcuts["mod+shift+t"] },
        { type: "separator" },
        { label: "Close terminal or tab", symbol: "xmark", shortcut: "mod+w", onSelect: shortcuts["mod+w"] },
      ] },
      { label: "Edit", submenu: [
        { role: "undo" }, { role: "redo" },
        { type: "separator" },
        { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" },
        { type: "separator" },
        { label: "Find…", symbol: "magnifyingglass", shortcut: "mod+f", onSelect: openFindInTerminal },
        { label: "Find and replace…", symbol: "arrow.2.squarepath", shortcut: "mod+alt+f", onSelect: shortcuts["mod+alt+f"] },
        { label: "Go to line…", symbol: "number", ...(inEditor ? { shortcut: "ctrl+g" } : {}), disabled: !inEditor, onSelect: () => { if (editorShowing()) store.editorActions.goToLine?.(); } },
        { label: "Go to symbol in file…", symbol: "list.bullet.indent", ...(inEditor ? { shortcut: "mod+shift+o" } : {}), disabled: !inEditor, onSelect: () => { if (editorShowing()) store.editorActions.openSymbolOutline?.(); } },
        { label: "Navigate back", symbol: "arrow.uturn.backward", ...(inEditor ? { shortcut: "ctrl+-" } : {}), disabled: !inEditor, onSelect: () => { if (editorShowing()) store.editorActions.navigateBack?.(); } },
        { label: "Navigate forward", symbol: "arrow.uturn.forward", ...(inEditor ? { shortcut: "ctrl+shift+-" } : {}), disabled: !inEditor, onSelect: () => { if (editorShowing()) store.editorActions.navigateForward?.(); } },
      ] },
      { label: "View", submenu: [
        { label: "Refresh workspace", symbol: "arrow.clockwise", shortcut: "mod+r", onSelect: refreshWorkspace },
        { label: "Toggle sidebar", symbol: "sidebar.left", shortcut: "mod+b", onSelect: shortcuts["mod+b"] },
        { label: "Toggle file tree", symbol: "list.bullet.rectangle", shortcut: "mod+\\", onSelect: shortcuts["mod+\\"] },
        { label: "Toggle document preview", symbol: "eye", shortcut: "mod+shift+v", onSelect: shortcuts["mod+shift+v"] },
        { label: "Previous editor tab", symbol: "chevron.left", shortcut: "mod+shift+[", onSelect: shortcuts["mod+shift+["] },
        { label: "Next editor tab", symbol: "chevron.right", shortcut: "mod+shift+]", onSelect: shortcuts["mod+shift+]"] },
        { type: "separator" },
        { label: "Find a terminal…", symbol: "terminal", shortcut: "mod+k", onSelect: actions.search },
        { label: "Find in terminal…", symbol: "magnifyingglass", shortcut: "mod+f", onSelect: openFindInTerminal },
        { label: "Search everywhere…", symbol: "magnifyingglass", onSelect: openSearch },
        { type: "separator" },
        { label: "Split right", symbol: "rectangle.split.2x1", shortcut: "mod+d", onSelect: shortcuts["mod+d"] },
        { label: "Split down", symbol: "rectangle.split.1x2", shortcut: "mod+shift+d", onSelect: shortcuts["mod+shift+d"] },
        { label: "Maximize / restore pane", symbol: "arrow.up.left.and.arrow.down.right", shortcut: "mod+shift+enter", onSelect: shortcuts["mod+shift+enter"] },
        { label: "Hide pane", symbol: "eye.slash", onSelect: () => store.hidePane() },
        { label: "Equalize layout", symbol: "equal.square", onSelect: store.equalizeLayout },
        { type: "separator" },
        { label: "Hide from Screen Capture", symbol: "eye.slash", checked: hideCapture, onSelect: () => system.hideFromScreenCapture.update((value) => !value) },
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
