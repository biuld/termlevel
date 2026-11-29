import { batch, type Signal } from "nsh";
import type { SearchHandoffState } from "../../search/types";
import type { SettingsStore } from "../../state";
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
  settings: SettingsStore;
  group: (id: string) => TabGroup | undefined;
  patchGroup: (id: string, patch: Partial<Omit<TabGroup, "id">>) => void;
}) {
  const { workspaceKey, filesShowing, editorShowing, fileViews, standalone, searchTabs, settings, group, patchGroup } = deps;

  function leaveActiveEditor(target: LeaveTarget, proceed: () => void): boolean {
    if (editorShowing() && target.kind !== "standalone" && standalone.unsaved()) return standalone.hide(proceed);
    const currentKey = workspaceKey();
    if (filesShowing() && currentKey && !((target.kind === "files" || target.kind === "switch-workspace") && target.id === currentKey) && fileViews.unsaved()) {
      return target.kind === "terminal" && target.groupKey === currentKey
        ? fileViews.hide(currentKey, proceed) : fileViews.guardSwitch(currentKey, proceed);
    }
    proceed();
    return true;
  }

  function requestAppQuit(onProceed?: () => void): boolean {
    if (editorShowing() && standalone.unsaved()) { standalone.leave.set({ action: "quit", then: onProceed }); return false; }
    const currentKey = workspaceKey();
    if (filesShowing() && currentKey && fileViews.unsaved()) { fileViews.leave.set({ id: currentKey, action: "quit", then: onProceed }); return false; }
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
    openFiles,
    openGitView,
    revealFileInGroup,
    revealDirectoryInGroup,
    openEditorFile,
    showEditor,
    closeEditor: () => standalone.close(),
    closeFiles: (id: string) => fileViews.close(id),
    closeGitView: (id: string, _kind: GitView) => fileViews.close(id),
    openSearchTab,
    showSearchTab,
    closeSearchTab: (key: string) => searchTabs.close(key),
    updateSearchTab: (key: string, handoff: SearchHandoffState) => searchTabs.updateHandoff(key, handoff),
  };
}
