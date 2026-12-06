export {
  buildBlameIndex,
  computeBlameDecorations,
  computeCodeLenses,
  formatCodeLensText,
  formatCommitDate,
  formatRelativeAge,
  formatStatusBarBlame,
} from "./blame-model";
export { BlameHoverOverlay, type BlameHoverState } from "./BlameHoverOverlay";
export { CODE_LENS_BLOCK_HEIGHT, CodeLensBlock, lineIndentColumns } from "./CodeLensBlock";
export { createEditorGitLens, type EditorGitLensController } from "./controller";
export { createPanelGitLens } from "./panel-bridge";
export {
  INLINE_COMMIT_DIFF_HEIGHT,
  INLINE_COMMIT_SUMMARY_HEIGHT,
  InlineCommitBlock,
} from "./InlineCommitBlock";
export type {
  BlameIndex,
  BlameRangeSummary,
  CodeLensItem,
  EditorGitLensPaneAdapter,
  GitLensPrefs,
  StatusBarBlameInfo,
} from "./types";
