export {
  buildBlameIndex,
  computeBlameDecorations,
  computeCodeLenses,
  formatCodeLensText,
  formatCommitDate,
  formatInlineBlame,
  formatRelativeAge,
  formatStatusBarBlame,
  lineLengthAt,
} from "./blame-model";
export { CODE_LENS_BLOCK_HEIGHT, CodeLensBlock, lineIndentColumns } from "./CodeLensBlock";
export { CommitPopover, type CommitPopoverState } from "./CommitPopover";
export { createEditorGitLens, type EditorGitLensController } from "./controller";
export { InlineHunkBlock, inlineHunkBlockHeight } from "./InlineHunkBlock";
export { createPanelGitLens } from "./panel-bridge";
export type {
  BlameIndex,
  BlameRangeSummary,
  BlameRevisionTarget,
  CodeLensItem,
  EditorGitLensPaneAdapter,
  GitLensPrefs,
  StatusBarBlameInfo,
} from "./types";
