import { batch, type Signal } from "nsh";
import { Application } from "nsh/desktop";
import type { SearchHandoffState } from "../../search/types";
import type { SessionStore, SettingsStore } from "../../state";
import type { EditorPanelMode, GitView } from "../workspace-snapshot";
import type { createFiles } from "./files";
import type { SearchTabsController } from "./search-tabs";
import type { createStandaloneEditor } from "./standalone-editor";
import type { TabGroup } from "./types";

type FilesController = ReturnType<typeof createFiles>;
type StandaloneController = ReturnType<typeof createStandaloneEditor>;

export type LeaveTarget =
  | { kind: "files"; id: string }
  | { kind: "standalone" }
  | { kind: "search"; key: string }
  | { kind: "terminal"; groupKey: string }
  | { kind: "switch-workspace"; id: string };

export function createViewActions(deps: {
  workspaceKey: Signal<string>;
  filesShowing: () => boolean;
  editorShowing: () => boolean;
  fileViews: FilesController;
  standalone: StandaloneController;
  searchTabs: SearchTabsController;
  session: SessionStore;
  settings: SettingsStore;
  group: (id: string) => TabGroup | undefined;
  patchGroup: (id: string, patch: Partial<Omit<TabGroup, "id">>) => void;
  closeTabDirect: (id: string) => void;
}) {
  const { workspaceKey, filesShowing, editorShowing, fileViews, standalone, searchTabs, session, settings, group, patchGroup, closeTabDirect } = deps;
  let closeTabGuard: ((id: string) => void) | null = null;

  function registerCloseTabGuard(guard: ((id: string) => void) | null) {
    closeTabGuard = guard;
    return () => { if (closeTabGuard === guard) closeTabGuard = null; };
  }

  function requestCloseTab(id: string) {
    if (closeTabGuard) closeTabGuard(id);
    else closeTabDirect(id);
  }

  /** Switching between editors, terminals, search, and groups never blocks on unsaved edits. */
  function leaveActiveEditor(_target: LeaveTarget, proceed: () => void): boolean {
    proceed();
    return true;
  }

  function revealGroupEditorForPrompt(id: string) {
    batch(() => {
      standalone.hide();
      searchTabs.hide(id);
      workspaceKey.set(id);
      patchGroup(id, { collapsed: false });
      fileViews.show(id);
    });
  }

  function revealStandaloneEditorForPrompt() {
    batch(() => {
      const key = workspaceKey();
      if (key) fileViews.hide(key);
      searchTabs.hide("");
      workspaceKey.set("");
      standalone.show();
    });
  }

  function requestAppQuit(onProceed?: () => void, resolvedGroups?: Set<string>, standaloneResolved = false): boolean {
    if (!standaloneResolved && standalone.state().open && standalone.unsaved()) {
      revealStandaloneEditorForPrompt();
      standalone.leave.set({
        action: "quit",
        then: () => {
          if (requestAppQuit(onProceed, resolvedGroups, true)) {
            if (onProceed) onProceed();
            else Application.quit();
          }
        },
      });
      return false;
    }
    const dirtyGroup = fileViews.firstUnsavedGroupId(resolvedGroups);
    if (dirtyGroup) {
      revealGroupEditorForPrompt(dirtyGroup);
      const nextResolved = new Set(resolvedGroups);
      nextResolved.add(dirtyGroup);
      fileViews.leave.set({
        id: dirtyGroup,
        action: "quit",
        then: () => {
          if (requestAppQuit(onProceed, nextResolved, standaloneResolved)) {
            if (onProceed) onProceed();
            else Application.quit();
          }
        },
      });
      return false;
    }
    return true;
  }

  function openFiles(id = workspaceKey(), mode?: EditorPanelMode) {
    if (!group(id)) return;
    leaveActiveEditor({ kind: "files", id }, () => {
      batch(() => {
        standalone.hide();
        searchTabs.hide(id);
        workspaceKey.set(id);
        patchGroup(id, { collapsed: false });
        fileViews.show(id, mode);
      });
    });
  }

  function openGitView(kind: GitView, id = workspaceKey()) {
    openFiles(id, kind);
  }

  function revealFileInGroup(id: string, relative: string, line?: number, column?: number): boolean {
    if (!id || !group(id)) return false;
    let opened = false;
    leaveActiveEditor({ kind: "files", id }, () => {
      batch(() => {
        standalone.hide();
        searchTabs.hide(id);
        if (!fileViews.openRelative(id, relative, line, column)) return;
        session.setActiveWorktree(id, null);
        if (relative.split("/").some((part) => part.startsWith("."))) {
          settings.showHiddenFiles.set(true);
        }
        opened = true;
        workspaceKey.set(id);
        patchGroup(id, { collapsed: false });
      });
    });
    return opened;
  }

  function revealDirectoryInGroup(id: string, relative: string): boolean {
    if (!id || !group(id)) return false;
    let opened = false;
    leaveActiveEditor({ kind: "files", id }, () => {
      batch(() => {
        standalone.hide();
        searchTabs.hide(id);
        if (!fileViews.revealDirectory(id, relative)) return;
        session.setActiveWorktree(id, null);
        if (relative.split("/").some((part) => part.startsWith("."))) {
          settings.showHiddenFiles.set(true);
        }
        opened = true;
        workspaceKey.set(id);
        patchGroup(id, { collapsed: false });
      });
    });
    return opened;
  }

  function openEditorFile(path: string, line?: number, column?: number, hostId?: string): boolean {
    if (!path) return false;
    let opened = false;
    leaveActiveEditor({ kind: "standalone" }, () => {
      batch(() => {
        const key = workspaceKey();
        if (key) fileViews.hide(key);
        searchTabs.hide("");
        if (!standalone.openFile(path, line, column, hostId)) return;
        opened = true;
        workspaceKey.set("");
      });
    });
    return opened;
  }

  function showEditor() {
    if (!standalone.state().open) return;
    leaveActiveEditor({ kind: "standalone" }, () => {
      batch(() => {
        const key = workspaceKey();
        if (key) fileViews.hide(key);
        searchTabs.hide("");
        workspaceKey.set("");
        standalone.show();
      });
    });
  }

  function openSearchTab(key: string, handoff?: SearchHandoffState | null) {
    const resolvedKey = key && group(key) ? key : "";
    leaveActiveEditor({ kind: "search", key: resolvedKey }, () => {
      batch(() => {
        standalone.hide();
        if (resolvedKey) {
          fileViews.hide(resolvedKey);
          patchGroup(resolvedKey, { collapsed: false });
        }
        workspaceKey.set(resolvedKey);
        searchTabs.open(resolvedKey, handoff ?? null);
      });
    });
  }

  function showSearchTab(key: string) {
    const resolvedKey = key && group(key) ? key : "";
    if (!searchTabs.tabs()[resolvedKey]?.open) return;
    leaveActiveEditor({ kind: "search", key: resolvedKey }, () => {
      batch(() => {
        standalone.hide();
        if (resolvedKey) {
          fileViews.hide(resolvedKey);
          patchGroup(resolvedKey, { collapsed: false });
        }
        workspaceKey.set(resolvedKey);
        searchTabs.show(resolvedKey);
      });
    });
  }

  return {
    leaveActiveEditor,
    requestAppQuit,
    registerCloseTabGuard,
    requestCloseTab,
    openFiles,
    openGitView,
    revealFileInGroup,
    revealDirectoryInGroup,
    openEditorFile,
    showEditor,
    closeEditor: () => {
      if (standalone.state().open && standalone.unsaved()) revealStandaloneEditorForPrompt();
      return standalone.close();
    },
    closeFiles: (id: string) => {
      if (fileViews.groupHasUnsaved(id)) revealGroupEditorForPrompt(id);
      return fileViews.close(id);
    },
    closeGitView: (id: string, _kind: GitView) => {
      if (fileViews.groupHasUnsaved(id)) revealGroupEditorForPrompt(id);
      return fileViews.close(id);
    },
    openSearchTab,
    showSearchTab,
    closeSearchTab: (key: string) => searchTabs.close(key),
    updateSearchTab: (key: string, handoff: SearchHandoffState) => searchTabs.updateHandoff(key, handoff),
  };
}
