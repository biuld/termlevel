export {
  applyLineEnding,
  createBufferStore,
  detectLineEnding,
  matchesPathOrPrefix,
  normalizeToLf,
  remapPathPrefix,
  trimTrailingWhitespace,
  type BufferEntry,
  type BufferIO,
  type BufferStore,
  type EditorRevealRequest,
  type LineEnding,
} from "./buffer-store";
export { buildUnifiedDiff } from "./disk-diff";
export { ClipboardCompareDialog } from "./ClipboardCompareDialog";
export { DiskCompareDialog } from "./DiskCompareDialog";
export { closeGroup, groupOf, groupsOf, languageLabel, orderPinnedPanels, panelsOf, sameLayout, sameStringList, splitPane, syncLayout, tabDisplayNames, topLeftGroup, topRightGroup } from "./dock";
export { EditorDock, type CustomTabAdapter, type CustomTabInfo, type EditorDockProps } from "./EditorDock";
export { createEditorFind, EditorFindBar, normalizeFindSeed, type EditorFindState, type FindSelectionReader, type PreviewFindTarget } from "./EditorFindBar";
export { EditorStatusBar, formatPositionLabel, type CustomStatusInfo } from "./EditorStatusBar";
export { GoToLineDialog, jumpEditorToLine, parseLineColumnInput } from "./GoToLineDialog";
export { LeaveDialog, type PendingEditorLeave } from "./LeaveDialog";
export { createEditorLeaveGuard, type ExternalLeaveSignal } from "./leave-guard";
export { MountedEditor, type EditorDisplayPrefs } from "./MountedEditor";
export {
  cloneTabId,
  commitTabId,
  compareTabId,
  diffTabId,
  HISTORY_TAB,
  isBufferTab,
  isCloneTab,
  isCommitTab,
  isCompareTab,
  isDiffTab,
  isHistoryTab,
  isPreviewTab,
  isVirtualTab,
  isWorktreeFileTab,
  parseCloneTab,
  parseCommitTab,
  parseCompareTab,
  parseDiffTab,
  parsePreviewTab,
  parseWorktreeFileTab,
  previewTabId,
  unwrapWorktreePath,
  wtFileTabId,
  type CompareTabTarget,
} from "./tabs";
