import { splitHostKey } from "../../hosts";
import type { SessionStore } from "../../state/session";
import type { EditorCommandTarget } from "../../workspace/state";
import { previewKind } from "../FilePreview";
import { nextHunk } from "../git-hunks";
import { isSearchablePreviewKind } from "../preview-find";
import { HISTORY_TAB, isVirtualTab, jumpEditorToLine, type BufferEntry, type BufferStore, type EditorFindState } from "../editor";

/** Whether a file path supports toggling between source editing and document/diagram preview. */
export function isPreviewToggleablePath(path: string, entry: BufferEntry | undefined): boolean {
  if (!entry || entry.readOnly() || entry.loading() || !!entry.fileNote()) return false;
  const raw = splitHostKey(path).raw;
  return ["markdown", "html", "mermaid"].includes(previewKind(raw)) || raw.toLowerCase().endsWith(".svg");
}

/** Cycles through `tabs` by `delta` (`+1` next, `-1` previous) with wraparound. */
export function nextTabInOrder(tabs: readonly string[], active: string | null, delta: 1 | -1): string | null {
  if (tabs.length < 2) return null;
  const idx = active ? tabs.indexOf(active) : -1;
  if (idx < 0) return tabs[0] ?? null;
  return tabs[(idx + delta + tabs.length) % tabs.length] ?? null;
}

/** Builds the `EditorCommandTarget` wired into global shortcuts for a group `FilesPanel`. */
export function buildFilesEditorTarget(deps: {
  scope: () => string;
  session?: SessionStore;
  buffers: BufferStore;
  find: EditorFindState;
  allTabs: () => readonly string[];
  activeTabId: () => string | null;
  activeFilePath: () => string | null;
  activeEntry: () => BufferEntry | undefined;
  selectTab: (id: string) => void;
  openRealTab: (path: string) => void;
  closeTabGuarded: (id: string) => void;
  closeFiles: () => void;
  openGoToLine: () => void;
  openSymbolOutline?: () => void;
  navigateBack?: () => void;
  navigateForward?: () => void;
  openHistorySearch?: () => void;
  toggleTree: () => void;
  refresh: () => void;
}): EditorCommandTarget {
  return {
    save: () => {
      const path = deps.activeFilePath();
      if (path) void deps.buffers.save(path);
    },
    find: () => {
      if (deps.activeTabId() === HISTORY_TAB && deps.openHistorySearch) {
        deps.openHistorySearch();
        return;
      }
      const current = deps.activeEntry();
      if (current && !current.loading() && (
        (!current.fileNote() && !current.readOnly())
        || (current.isOversized() && deps.buffers.hasReadRange())
      )) {
        if (current.previewMode() && !isSearchablePreviewKind(previewKind(current.path))) {
          current.previewMode.set(false);
        }
        deps.find.openWith();
      }
    },
    replace: () => {
      const current = deps.activeEntry();
      if (!current || current.loading() || current.fileNote() || current.readOnly()) return;
      if (current.previewMode()) current.previewMode.set(false);
      deps.find.openReplace();
    },
    goToLine: () => {
      const current = deps.activeEntry();
      if (!current || current.loading() || current.fileNote() || current.readOnly()) return;
      if (current.previewMode()) current.previewMode.set(false);
      deps.openGoToLine();
    },
    openSymbolOutline: () => {
      const current = deps.activeEntry();
      if (!current || current.loading() || current.fileNote() || current.readOnly()) return;
      if (current.previewMode()) current.previewMode.set(false);
      deps.openSymbolOutline?.();
    },
    navigateBack: () => deps.navigateBack?.(),
    navigateForward: () => deps.navigateForward?.(),
    stepGitChange: (delta) => {
      const current = deps.activeEntry();
      if (!current || current.loading() || current.readOnly() || current.previewMode()) return;
      const hunks = current.hunks();
      if (hunks.length === 0) return;
      const curLine0 = Math.max(0, current.cursor().line - 1);
      const picked = nextHunk(hunks, curLine0, delta);
      if (!picked) return;
      jumpEditorToLine(current, picked.startLine + 1, 1);
      if (current.activeHunkIndex() !== null) current.activeHunkIndex.set(picked.index);
    },
    stepTab: (delta) => {
      const next = nextTabInOrder(deps.allTabs(), deps.activeTabId(), delta);
      if (next) deps.selectTab(next);
    },
    reopenClosedTab: () => {
      const reopened = deps.session?.popClosedTab(deps.scope());
      if (reopened && !isVirtualTab(reopened)) deps.openRealTab(reopened);
    },
    togglePreview: () => {
      const path = deps.activeFilePath();
      const current = deps.activeEntry();
      if (path && isPreviewToggleablePath(path, current)) {
        current!.previewMode.update((value) => !value);
      }
    },
    closeActiveTab: () => {
      const id = deps.activeTabId();
      if (id) deps.closeTabGuarded(id);
      else deps.closeFiles();
    },
    toggleTree: deps.toggleTree,
    refresh: deps.refresh,
  };
}
