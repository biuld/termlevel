export { createBufferStore, type BufferEntry, type BufferIO, type BufferStore, type EditorRevealRequest } from "./buffer-store";
export { closeGroup, groupOf, groupsOf, languageLabel, panelsOf, sameLayout, sameStringList, splitPane, syncLayout, tabDisplayNames, topRightGroup } from "./dock-layout";
export { EditorDock, type CustomTabAdapter, type CustomTabInfo, type EditorDockProps } from "./EditorDock";
export { createEditorFind, EditorFindBar, type EditorFindState } from "./EditorFindBar";
export { EditorStatusBar, type CustomStatusInfo } from "./EditorStatusBar";
export { LeaveDialog, type PendingEditorLeave } from "./LeaveDialog";
export { createEditorLeaveGuard, type ExternalLeaveSignal } from "./leave-guard";
export {
  COMMIT_PREVIEW_TAB,
  DIFF_PREVIEW_TAB,
  HISTORY_TAB,
  isCommitTab,
  isDiffTab,
  isHistoryTab,
  isPreviewTab,
  isVirtualTab,
  parsePinnedCommitTab,
  parsePinnedDiffTab,
  pinnedCommitTabId,
  pinnedDiffTabId,
} from "./tabs";
