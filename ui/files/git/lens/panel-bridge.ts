import { signal } from "nsh";
import type { DiffLayout } from "nsh/base";
import type { GitTransport } from "../../../git/git-types";
import type { FileSymbolSpan } from "../../../search/types";
import { errorMessage } from "../../../shared/format";
import type { NotifyFn } from "../../../shared/notify";
import type { SettingsStore } from "../../../state";
import { commitTabId, type BufferEntry } from "../../editor";
import { findHunkAtLine, parsePatchHunks, type ParsedHunk } from "../hunks";
import { repoPath, type PathGit } from "../status";
import { createEditorGitLens, type EditorGitLensController } from "./controller";
import type { GitLensPrefs } from "./types";

function buildPrefs(settings?: SettingsStore): GitLensPrefs {
  if (settings) {
    return {
      statusBar: () => settings.editorGitBlameStatusBar(),
      heatmap: () => settings.editorGitHeatmap(),
      codeLens: () => settings.editorGitCodeLens(),
      inlineBlame: () => settings.editorGitInlineBlame(),
      ignoreWhitespace: () => settings.diffIgnoreWhitespace(),
      diffLayout: () => settings.diffLayout(),
      editorFontSize: () => settings.editorFontSize(),
      editorTabSize: () => settings.editorTabSize(),
      toggleHeatmap: () => settings.editorGitHeatmap.update((v) => !v),
      toggleCodeLens: () => settings.editorGitCodeLens.update((v) => !v),
      toggleInlineBlame: () => settings.editorGitInlineBlame.update((v) => !v),
    };
  }
  const heatmap = signal(false);
  const codeLens = signal(true);
  const inlineBlame = signal(true);
  const layout = signal<DiffLayout>("unified");
  return {
    statusBar: () => true,
    heatmap,
    codeLens,
    inlineBlame,
    ignoreWhitespace: () => false,
    diffLayout: layout,
    toggleHeatmap: () => heatmap.update((v) => !v),
    toggleCodeLens: () => codeLens.update((v) => !v),
    toggleInlineBlame: () => inlineBlame.update((v) => !v),
  };
}

/** Wires `createEditorGitLens` with persisted workspace settings for `FilesPanel`. */
export function createPanelGitLens(input: {
  settings?: SettingsStore;
  git?: () => GitTransport | undefined;
  fileSymbols?: () => ((root: string, path: string) => Promise<FileSymbolSpan[]>) | undefined;
  root: () => string;
  repoRoot: () => string | null;
  repoPrefix: () => string | null;
  activeEntry: () => BufferEntry | undefined;
  gitMarkFor: (path: string) => PathGit | undefined;
  openVirtualTab?: (id: string) => void;
  onRevealCommitInHistory?: (oid: string) => void;
  onShowFileHistory?: (repoRoot: string, gitPath: string, lineStart?: number, lineEnd?: number) => void;
  onCompareWithBranch?: (repoRoot: string, gitPath: string) => void;
  onOpenFullDiff?: (entryPath: string, line?: number) => void;
  onGitMutated?: () => void;
  preview?: () => boolean;
  notify: NotifyFn;
}): EditorGitLensController {
  async function stageEntryHunk(entry: BufferEntry, hunk: ParsedHunk): Promise<void> {
    if (input.preview?.()) return;
    const git = input.git?.();
    const rRoot = input.repoRoot();
    const gPath = repoPath(input.repoPrefix(), entry.path);
    if (!git?.applyPatch || !rRoot || !gPath) return;
    if (entry.dirty()) {
      const saved = await entry.save();
      if (!saved) return;
    }
    const mark = input.gitMarkFor(entry.path);
    try {
      let msg: string;
      if (mark?.untracked && git.stagePaths) {
        msg = await git.stagePaths(rRoot, [gPath]);
      } else {
        let patchToStage = hunk.patch;
        if (mark?.staged) {
          const unstagedDiff = await git.diff(rRoot, gPath, "unstaged");
          const unstagedHunks = parsePatchHunks(gPath, unstagedDiff);
          const matched = findHunkAtLine(unstagedHunks, hunk.startLine);
          if (!matched) {
            input.notify("info", "Already staged", "This change is already staged in the index.");
            return;
          }
          patchToStage = matched.patch;
        }
        msg = await git.applyPatch(rRoot, patchToStage, true, false);
      }
      entry.activeHunkIndex.set(null);
      input.onGitMutated?.();
      input.notify("info", "Staged change", msg);
    } catch (err) {
      input.notify("error", "Stage failed", errorMessage(err, "Could not stage change."));
    }
  }

  return createEditorGitLens({
    git: input.git,
    fileSymbols: input.fileSymbols,
    root: input.root,
    repoRoot: input.repoRoot,
    repoPrefix: input.repoPrefix,
    activeEntry: input.activeEntry,
    gitMarkFor: input.gitMarkFor,
    prefs: buildPrefs(input.settings),
    onOpenCommitTab: input.openVirtualTab
      ? (repoRoot, oid, gitPath) => input.openVirtualTab!(commitTabId(repoRoot, oid, gitPath))
      : undefined,
    onRevealCommitInHistory: input.onRevealCommitInHistory,
    onShowFileHistory: input.onShowFileHistory,
    onCompareWithBranch: input.onCompareWithBranch,
    onOpenFullDiff: input.onOpenFullDiff,
    onStageHunk: !input.preview?.() ? stageEntryHunk : undefined,
    notify: input.notify,
  });
}
