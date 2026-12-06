export {
  buildBlameIndex,
  computeBlameDecorations,
  computeCodeLenses,
  formatCodeLensText,
  formatCommitDate,
  formatRelativeAge,
  formatStatusBarBlame,
} from "./blame-model";
export { CODE_LENS_BLOCK_HEIGHT, CodeLensBlock, lineIndentColumns } from "./CodeLensBlock";
export { CommitPopover, type CommitPopoverState } from "./CommitPopover";
export { createEditorGitLens, type EditorGitLensController } from "./controller";
export { InlineHunkBlock, inlineHunkBlockHeight } from "./InlineHunkBlock";
export { createPanelGitLens } from "./panel-bridge";
export type {
  BlameIndex,
  BlameRangeSummary,
  CodeLensItem,
  EditorGitLensPaneAdapter,
  GitLensPrefs,
  StatusBarBlameInfo,
} from "./types";
