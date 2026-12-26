import { cleanup, Clipboard, computed, effect, signal, token, untracked, View, type JSX, type Signal, type ViewRef } from "nsh";
import type { EditorBlock, EditorDecoration } from "nsh/base";
import type { GitBlame, GitBlameCommit, GitTransport } from "../../../git/git-types";
import type { FileSymbolSpan } from "../../../search/types";
import type { NotifyFn } from "../../../shared/notify";
import type { BufferEntry } from "../../editor";
import type { ParsedHunk } from "../hunks";
import { repoPath, type PathGit } from "../status";
import {
  buildBlameIndex,
  computeBlameDecorations,
  computeCodeLenses,
  formatCommitDate,
  formatRelativeAge,
  formatStatusBarBlame,
  lineLengthAt,
} from "./blame-model";
import { CODE_LENS_BLOCK_HEIGHT, CodeLensBlock, lineIndentColumns } from "./CodeLensBlock";
import type { CommitPopoverState } from "./CommitPopover";
import type {
  BlameIndex,
  BlameRevisionTarget,
  CodeLensItem,
  EditorGitLensPaneAdapter,
  GitLensPrefs,
  StatusBarBlameInfo,
} from "./types";

export interface EditorGitLensController {
  statusBlame(): StatusBarBlameInfo | null;
  onStatusBlamePress(anchor: ViewRef): void;
  popover(): CommitPopoverState | null;
  dismissPopover(): void;
  paneAdapter(path: string, entry: BufferEntry): EditorGitLensPaneAdapter;
}

/**
 * Coordinates per-file `git blame` (including stepping backward across historical
 * `previous` revisions) + tree-sitter `fileSymbols` loading, caching, native
 * `EditorBlock` CodeLens pills, end-of-line inline blame, gutter heatmap
 * decorations, status-bar blame, and click-triggered commit popovers.
 */
export function createEditorGitLens(input: {
  git?: () => GitTransport | undefined;
  fileSymbols?: () => ((root: string, path: string) => Promise<FileSymbolSpan[]>) | undefined;
  root: () => string;
  repoRoot: () => string | null;
  repoPrefix: () => string | null;
  activeEntry: () => BufferEntry | undefined;
  gitMarkFor: (path: string) => PathGit | undefined;
  prefs: GitLensPrefs;
  onOpenCommitTab?: (repoRoot: string, oid: string, gitPath: string) => void;
  onRevealCommitInHistory?: (oid: string) => void;
  onShowFileHistory?: (repoRoot: string, gitPath: string, lineStart?: number, lineEnd?: number) => void;
  onCompareWithBranch?: (repoRoot: string, gitPath: string) => void;
  onOpenFullDiff?: (entryPath: string, line?: number) => void;
  onStageHunk?: (entry: BufferEntry, hunk: ParsedHunk) => Promise<void>;
  notify: NotifyFn;
}): EditorGitLensController {
  const blameByEntry = new WeakMap<BufferEntry, Signal<BlameIndex | null>>();
  const symbolsByEntry = new WeakMap<BufferEntry, Signal<readonly FileSymbolSpan[]>>();
  const revStackByEntry = new WeakMap<BufferEntry, Signal<readonly BlameRevisionTarget[]>>();
  const blameKeyByEntry = new WeakMap<BufferEntry, string>();
  const symbolKeyByEntry = new WeakMap<BufferEntry, string>();
  const popoverState = signal<CommitPopoverState | null>(null);

  let blameGen = 0;
  let symbolGen = 0;
  let disposed = false;
  cleanup(() => {
    disposed = true;
    blameGen++;
    symbolGen++;
    popoverState.set(null);
  });

  function dismissPopover() {
    if (untracked(popoverState) !== null) popoverState.set(null);
  }

  function togglePopover(next: CommitPopoverState) {
    const current = untracked(popoverState);
    if (current && current.id === next.id) {
      popoverState.set(null);
    } else {
      popoverState.set(next);
    }
  }

  function blameSignal(entry: BufferEntry) {
    let sig = blameByEntry.get(entry);
    if (!sig) {
      sig = signal<BlameIndex | null>(null);
      blameByEntry.set(entry, sig);
    }
    return sig;
  }

  function symbolsSignal(entry: BufferEntry) {
    let sig = symbolsByEntry.get(entry);
    if (!sig) {
      sig = signal<readonly FileSymbolSpan[]>([]);
      symbolsByEntry.set(entry, sig);
    }
    return sig;
  }

  function revStackSignal(entry: BufferEntry) {
    let sig = revStackByEntry.get(entry);
    if (!sig) {
      sig = signal<readonly BlameRevisionTarget[]>([]);
      revStackByEntry.set(entry, sig);
    }
    return sig;
  }

  function activeRevisionFor(entry: BufferEntry): BlameRevisionTarget | null {
    const stack = revStackSignal(entry)();
    return stack.length > 0 ? stack[stack.length - 1]! : null;
  }

  function pushBlameBefore(entry: BufferEntry, commit: GitBlameCommit) {
    if (commit.uncommitted || !commit.previousOid) return;
    const track = isTrackable(entry);
    if (!track) return;
    const currentRev = untracked(() => activeRevisionFor(entry));
    const nextPath = commit.previousPath || currentRev?.path || track.gitPath;
    const nextTarget: BlameRevisionTarget = {
      oid: commit.previousOid,
      short: commit.previousOid.slice(0, 7),
      path: nextPath,
    };
    blameKeyByEntry.delete(entry);
    revStackSignal(entry).update((stack) => [...stack, nextTarget]);
  }

  function resetBlameRevision(entry: BufferEntry) {
    if (untracked(revStackSignal(entry)).length === 0) return;
    blameKeyByEntry.delete(entry);
    revStackSignal(entry).set([]);
  }

  function isTrackable(entry: BufferEntry | undefined): { repoRoot: string; gitPath: string } | null {
    if (!entry) return null;
    if (!entry.isLoaded() || entry.loading() || entry.readOnly() || !!entry.fileNote() || entry.previewMode()) {
      return null;
    }
    const rRoot = input.repoRoot();
    if (!rRoot) return null;
    const mark = input.gitMarkFor(entry.path);
    if (mark && (mark.untracked || mark.deleted || mark.conflicted)) return null;
    const gPath = repoPath(input.repoPrefix(), entry.path);
    if (!gPath) return null;
    return { repoRoot: rRoot, gitPath: gPath };
  }

  const anyBlameConsumer = computed(() =>
    input.prefs.statusBar()
    || input.prefs.heatmap()
    || input.prefs.codeLens()
    || input.prefs.inlineBlame(),
  );

  // Dismiss any open commit popover when switching files or dirtying the buffer.
  effect(() => {
    const entry = input.activeEntry();
    entry?.path;
    entry?.dirty();
    dismissPopover();
  });

  // Load & cache `git blame --porcelain` for the active clean tracked buffer (or pinned historical revision).
  effect(() => {
    const git = input.git?.();
    const entry = input.activeEntry();
    const track = isTrackable(entry);
    const needBlame = anyBlameConsumer();
    if (!git?.blame || !entry || !track || !needBlame) {
      if (entry && (!git?.blame || !track)) {
        blameKeyByEntry.delete(entry);
        blameSignal(entry).set(null);
      }
      return;
    }
    const rev = activeRevisionFor(entry);
    if (entry.dirty() && !rev) return;
    const version = entry.diskVersion();
    const ignoreWs = input.prefs.ignoreWhitespace();
    const targetPath = rev?.path ?? track.gitPath;
    const targetRev = rev?.oid ?? null;
    const mark = input.gitMarkFor(entry.path);
    const markKey = mark ? `${mark.status}:${mark.staged ? 1 : 0}:${mark.unstaged ? 1 : 0}` : "clean";
    const key = `${git.hostId ?? "local"}\0${track.repoRoot}\0${targetPath}\0${targetRev ?? "WT"}\0${ignoreWs ? 1 : 0}\0${markKey}\0${version}`;
    if (blameKeyByEntry.get(entry) === key) return;

    const tokenId = ++blameGen;
    const blameFn = git.blame;
    void blameFn(track.repoRoot, targetPath, ignoreWs, targetRev).then((result: GitBlame) => {
      if (disposed || tokenId !== blameGen || (entry.dirty() && !untracked(() => activeRevisionFor(entry)))) return;
      if (!targetRev && untracked(entry.diskVersion) !== version) return;
      if (result.error && targetRev) {
        input.notify("error", "Could not blame previous revision", result.error);
        resetBlameRevision(entry);
        return;
      }
      blameKeyByEntry.set(entry, key);
      blameSignal(entry).set(buildBlameIndex(result));
    }).catch((err) => {
      if (disposed || tokenId !== blameGen) return;
      if (targetRev) {
        input.notify("error", "Could not blame previous revision", err instanceof Error ? err.message : String(err));
        resetBlameRevision(entry);
        return;
      }
      blameKeyByEntry.delete(entry);
      blameSignal(entry).set(null);
    });
  });

  // Load & cache tree-sitter per-file symbol ranges when CodeLens is enabled.
  effect(() => {
    const fetchSymbols = input.fileSymbols?.();
    const entry = input.activeEntry();
    const enabled = input.prefs.codeLens();
    const track = isTrackable(entry);
    if (!fetchSymbols || !entry || !enabled || !track) {
      if (entry && !enabled) {
        symbolsSignal(entry).set([]);
        symbolKeyByEntry.delete(entry);
      }
      return;
    }
    if (entry.dirty()) return;
    const root = input.root();
    const version = entry.diskVersion();
    const key = `${root}\0${entry.path}\0${version}`;
    if (symbolKeyByEntry.get(entry) === key) return;

    const tokenId = ++symbolGen;
    void fetchSymbols(root, entry.path).then((items) => {
      if (disposed || tokenId !== symbolGen || untracked(entry.diskVersion) !== version) return;
      symbolKeyByEntry.set(entry, key);
      symbolsSignal(entry).set(items);
    }).catch(() => {
      if (disposed || tokenId !== symbolGen) return;
      symbolsSignal(entry).set([]);
    });
  });

  function copyCommitSha(commit: GitBlameCommit) {
    if (commit.uncommitted) return;
    void Clipboard.writeText(commit.oid).then(() => {
      input.notify("info", "Copied commit SHA", `${commit.short} copied to clipboard.`);
    }).catch(() => {
      input.notify("error", "Could not copy SHA", "Clipboard access failed.");
    });
  }

  function openCommitDiffForEntry(entry: BufferEntry, commit: GitBlameCommit) {
    if (commit.uncommitted || !input.onOpenCommitTab) return;
    const track = isTrackable(entry);
    if (!track) return;
    const rev = untracked(() => activeRevisionFor(entry));
    input.onOpenCommitTab(track.repoRoot, commit.oid, rev?.path ?? track.gitPath);
  }

  function buildPopoverState(
    entry: BufferEntry,
    id: string,
    commit: GitBlameCommit,
    anchor: ViewRef,
    placement: "top" | "bottom",
  ): CommitPopoverState {
    const rev = untracked(() => activeRevisionFor(entry));
    return {
      id,
      commit,
      anchor,
      placement,
      revisionBadge: rev ? `Blame @ ${rev.short} (${rev.path})` : undefined,
      onOpenCommitDiff: () => openCommitDiffForEntry(entry, commit),
      onRevealInHistory: input.onRevealCommitInHistory && !commit.uncommitted
        ? () => input.onRevealCommitInHistory!(commit.oid)
        : undefined,
      onBlameBefore: !commit.uncommitted && !!commit.previousOid
        ? () => pushBlameBefore(entry, commit)
        : undefined,
      onResetBlameRevision: rev ? () => resetBlameRevision(entry) : undefined,
      onCopySha: () => copyCommitSha(commit),
    };
  }

  const statusBlame = computed<StatusBarBlameInfo | null>(() => {
    if (!input.prefs.statusBar()) return null;
    const entry = input.activeEntry();
    if (!entry || entry.previewMode() || entry.readOnly() || !!entry.fileNote()) return null;
    const rev = activeRevisionFor(entry);
    if (entry.dirty() && !rev) return null;
    const idx = blameSignal(entry)();
    if (!idx) return null;
    const line1 = entry.cursor().line;
    const commit = idx.commitAtLine(line1) ?? idx.fileSummary()?.latest ?? null;
    if (!commit) return null;
    const baseText = formatStatusBarBlame(commit);
    const text = rev ? `[Blame @ ${rev.short}] ${baseText}` : baseText;
    const tooltip = commit.uncommitted
      ? "Not committed yet"
      : `${rev ? `Historical blame @ ${rev.short} (${rev.path})\n` : ""}${commit.short} · ${commit.summary || "(no message)"}\n${commit.author} · ${formatRelativeAge(commit.authorTime)} (${formatCommitDate(commit.authorTime)})\nClick for commit actions`;
    return { commit, line0: Math.max(0, line1 - 1), text, tooltip };
  });

  function onStatusBlamePress(anchor: ViewRef) {
    const entry = untracked(input.activeEntry);
    const info = untracked(statusBlame);
    if (!entry || !info) return;
    togglePopover(buildPopoverState(
      entry,
      `statusbar:${entry.path}:${info.commit.oid}`,
      info.commit,
      anchor,
      "top",
    ));
  }

  function paneAdapter(path: string, entry: BufferEntry): EditorGitLensPaneAdapter {
    const bSig = blameSignal(entry);
    const sSig = symbolsSignal(entry);

    const lenses = computed<CodeLensItem[]>(() => {
      const rev = activeRevisionFor(entry);
      if (!input.prefs.codeLens() || (entry.dirty() && !rev)) return [];
      // Historical blame may have shifted line numbers relative to live AST symbols; keep only the file summary pill.
      return computeCodeLenses(bSig(), rev ? [] : sSig());
    });

    const lensMap = computed(() => {
      const map = new Map<string, CodeLensItem>();
      for (const item of lenses()) map.set(item.id, item);
      return map;
    });

    const decorations = computed<EditorDecoration[]>(() => {
      const diffMarks = entry.lineMarks();
      const rev = activeRevisionFor(entry);
      const idx = (entry.dirty() && !rev) ? null : bSig();
      const heatmap = input.prefs.heatmap();
      const inlineEnabled = input.prefs.inlineBlame();
      const cursorLine1 = entry.cursor().line;
      let highlightOid: string | null = null;
      if (idx && heatmap) {
        const c = idx.commitAtLine(cursorLine1);
        if (c && !c.uncommitted) highlightOid = c.oid;
      }
      const lineLength = idx && inlineEnabled ? lineLengthAt(entry.text(), cursorLine1 - 1) : 0;
      return computeBlameDecorations({
        diffMarks,
        blameIndex: idx,
        highlightOid,
        heatmapEnabled: heatmap,
        heatmapColors: [
          token("git-heatmap-1"),
          token("git-heatmap-2"),
          token("git-heatmap-3"),
          token("git-heatmap-4"),
          token("git-heatmap-5"),
        ],
        sameCommitBg: token("git-blame-line"),
        sameCommitRulerColor: token("primary"),
        inlineBlame: {
          enabled: inlineEnabled,
          cursorLine1,
          lineLength,
          prefix: rev ? `@${rev.short}` : undefined,
        },
      });
    });

    const blocks = computed<EditorBlock[]>(() => {
      const rev = activeRevisionFor(entry);
      if (entry.dirty() && !rev) return [];
      const out: EditorBlock[] = [];
      for (const item of lenses()) {
        out.push({
          id: item.id,
          line: item.line,
          placement: "above",
          height: CODE_LENS_BLOCK_HEIGHT,
        });
      }
      return out;
    });

    function renderBlock(block: EditorBlock): JSX.Element {
      const item = untracked(lensMap).get(block.id);
      if (!item) return <View />;
      const popoverId = `codelens:${entry.path}:${item.id}`;
      return <CodeLensBlock
        item={item}
        indentColumns={() => item.kind === "file"
          ? 0
          : lineIndentColumns(entry.text(), item.line, input.prefs.editorTabSize?.() ?? 4)}
        editorFontSize={input.prefs.editorFontSize}
        active={popoverState()?.id === popoverId}
        onPress={(anchor) => togglePopover(buildPopoverState(
          entry,
          popoverId,
          item.summary.latest,
          anchor,
          "bottom",
        ))} />;
    }

    return {
      decorations,
      blocks,
      renderBlock,
      commitAtLine: (line0) => {
        const rev = untracked(() => activeRevisionFor(entry));
        if (entry.dirty() && !rev) return null;
        return untracked(bSig)?.commitAtLine(line0 + 1) ?? null;
      },
      dismissPopover,
      heatmapEnabled: input.prefs.heatmap,
      codeLensEnabled: input.prefs.codeLens,
      inlineBlameEnabled: input.prefs.inlineBlame,
      toggleHeatmap: input.prefs.toggleHeatmap,
      toggleCodeLens: input.prefs.toggleCodeLens,
      toggleInlineBlame: input.prefs.toggleInlineBlame,
      blameRevision: () => activeRevisionFor(entry),
      blameBeforeCommit: (commit) => pushBlameBefore(entry, commit),
      resetBlameRevision: () => resetBlameRevision(entry),
      openCommitDiff: (commit) => openCommitDiffForEntry(entry, commit),
      revealCommitInHistory: input.onRevealCommitInHistory,
      showFileHistory: input.onShowFileHistory
        ? () => {
          const track = isTrackable(entry);
          if (track) input.onShowFileHistory!(track.repoRoot, track.gitPath);
        }
        : undefined,
      showSelectionHistory: input.onShowFileHistory
        ? (startLine1, endLine1) => {
          const track = isTrackable(entry);
          if (track) input.onShowFileHistory!(track.repoRoot, track.gitPath, startLine1, endLine1);
        }
        : undefined,
      compareWithBranch: input.onCompareWithBranch
        ? () => {
          const track = isTrackable(entry);
          if (track) input.onCompareWithBranch!(track.repoRoot, track.gitPath);
        }
        : undefined,
      openFullDiff: input.onOpenFullDiff ? (line) => input.onOpenFullDiff!(path, line) : undefined,
      stageHunk: input.onStageHunk ? (hunk) => input.onStageHunk!(entry, hunk) : undefined,
      copyCommitSha,
    };
  }

  return {
    statusBlame,
    onStatusBlamePress,
    popover: popoverState,
    dismissPopover,
    paneAdapter,
  };
}
