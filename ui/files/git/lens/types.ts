import type { JSX } from "nsh";
import type { DiffLayout, EditorBlock, EditorDecoration } from "nsh/base";
import type { GitBlameCommit, GitBlameSpan } from "../../../git/git-types";
import type { ParsedHunk } from "../hunks";

export interface GitLensPrefs {
  statusBar: () => boolean;
  heatmap: () => boolean;
  codeLens: () => boolean;
  inlineBlame: () => boolean;
  ignoreWhitespace: () => boolean;
  diffLayout: () => DiffLayout;
  editorFontSize?: () => number | null;
  editorTabSize?: () => number | null;
  toggleHeatmap: () => void;
  toggleCodeLens: () => void;
  toggleInlineBlame: () => void;
}

export interface BlameRevisionTarget {
  oid: string;
  short: string;
  path: string;
  summary?: string;
}

export interface BlameRangeSummary {
  latest: GitBlameCommit;
  authorCount: number;
  commitCount: number;
  uncommittedLines: number;
}

export interface CodeLensItem {
  id: string;
  /** 0-based line index where `EditorBlock` attaches (`placement: "above"`). */
  line: number;
  symbolName: string | null;
  kind: string | null;
  summary: BlameRangeSummary;
}

export interface BlameIndex {
  commits: readonly GitBlameCommit[];
  spans: readonly GitBlameSpan[];
  oldestTime: number;
  newestTime: number;
  totalLines: number;
  commitAtLine(line1Based: number): GitBlameCommit | null;
  spansForCommit(oid: string): readonly GitBlameSpan[];
  rangeSummary(startLine1: number, endLine1: number): BlameRangeSummary | null;
  fileSummary(): BlameRangeSummary | null;
  heatBucket(authorTime: number): 1 | 2 | 3 | 4 | 5;
}

export interface StatusBarBlameInfo {
  commit: GitBlameCommit;
  line0: number;
  text: string;
  tooltip: string;
}

/** Per-tab adapter consumed by `MountedEditor` to bind native Editor GitLens props. */
export interface EditorGitLensPaneAdapter {
  decorations(): EditorDecoration[];
  blocks(): EditorBlock[];
  renderBlock(block: EditorBlock): JSX.Element;
  commitAtLine(line0: number): GitBlameCommit | null;
  dismissPopover(): void;
  heatmapEnabled(): boolean;
  codeLensEnabled(): boolean;
  inlineBlameEnabled(): boolean;
  toggleHeatmap(): void;
  toggleCodeLens(): void;
  toggleInlineBlame(): void;
  blameRevision(): BlameRevisionTarget | null;
  blameBeforeCommit(commit: GitBlameCommit): void;
  resetBlameRevision(): void;
  openCommitDiff(commit: GitBlameCommit): void;
  revealCommitInHistory?(oid: string): void;
  showFileHistory?(): void;
  showSelectionHistory?(startLine1: number, endLine1: number): void;
  compareWithBranch?(): void;
  openFullDiff?(line?: number): void;
  stageHunk?(hunk: ParsedHunk): Promise<void>;
  copyCommitSha(commit: GitBlameCommit): void;
}
