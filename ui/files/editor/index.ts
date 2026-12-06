export { createBufferStore, type BufferEntry, type BufferIO, type BufferStore, type EditorRevealRequest } from "./buffer-store";
export { buildUnifiedDiff } from "./disk-diff";
export { DiskCompareDialog } from "./DiskCompareDialog";
export { closeGroup, groupOf, groupsOf, languageLabel, orderPinnedPanels, panelsOf, sameLayout, sameStringList, splitPane, syncLayout, tabDisplayNames, topRightGroup } from "./dock-layout";
export { EditorDock, type CustomTabAdapter, type CustomTabInfo, type EditorDockProps } from "./EditorDock";
export { createEditorFind, EditorFindBar, type EditorFindState } from "./EditorFindBar";
export { EditorStatusBar, formatPositionLabel, type CustomStatusInfo } from "./EditorStatusBar";
export { GoToLineDialog, jumpEditorToLine, parseLineColumnInput } from "./GoToLineDialog";
export { LeaveDialog, type PendingEditorLeave } from "./LeaveDialog";
export { createEditorLeaveGuard, type ExternalLeaveSignal } from "./leave-guard";
export type { EditorDisplayPrefs } from "./MountedEditor";
export {
  commitTabId,
  diffTabId,
  HISTORY_TAB,
  isCommitTab,
  isDiffTab,
  isHistoryTab,
  isPreviewTab,
  isVirtualTab,
  parseCommitTab,
  parseDiffTab,
  parsePreviewTab,
  previewTabId,
} from "./tabs";
