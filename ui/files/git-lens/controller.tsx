import { cleanup, Clipboard, computed, effect, signal, token, untracked, View, type JSX, type Signal, type ViewRef } from "nsh";
import type { EditorBlock, EditorDecoration } from "nsh/base";
import type { GitBlame, GitBlameCommit, GitTransport } from "../../git/git-types";
import type { FileSymbolSpan } from "../../search/types";
import type { NotifyFn } from "../../shared/notify";
import type { BufferEntry } from "../editor/buffer-store";
import { repoPath, type PathGit } from "../git-status";
import {
  buildBlameIndex,
  computeBlameDecorations,
  computeCodeLenses,
  formatCommitDate,
  formatRelativeAge,
  formatStatusBarBlame,
} from "./blame-model";
import { CODE_LENS_BLOCK_HEIGHT, CodeLensBlock, lineIndentColumns } from "./CodeLensBlock";
import type { CommitPopoverState } from "./CommitPopover";
import type {
  BlameIndex,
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
 * Coordinates per-file `git blame` + tree-sitter `fileSymbols` loading, caching,
 * native `EditorBlock` CodeLens pills, gutter heatmap decorations, status-bar
 * blame, and click-triggered commit popovers for a group `FilesPanel`.
 * Leaves `Editor.onHover` untouched so future LSP hovers never collide with Git.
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
  notify: NotifyFn;
}): EditorGitLensController {
  const blameByEntry = new WeakMap<BufferEntry, Signal<BlameIndex | null>>();
  const symbolsByEntry = new WeakMap<BufferEntry, Signal<readonly FileSymbolSpan[]>>();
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
    || input.prefs.codeLens(),
  );

  // Dismiss any open commit popover when switching files or dirtying the buffer.
  effect(() => {
    const entry = input.activeEntry();
    entry?.path;
    entry?.dirty();
    dismissPopover();
  });

  // Load & cache `git blame --porcelain` for the active clean tracked buffer.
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
    if (entry.dirty()) return;
    const version = entry.diskVersion();
    const ignoreWs = input.prefs.ignoreWhitespace();
    const mark = input.gitMarkFor(entry.path);
    const markKey = mark ? `${mark.status}:${mark.staged ? 1 : 0}:${mark.unstaged ? 1 : 0}` : "clean";
    const key = `${git.hostId ?? "local"}\0${track.repoRoot}\0${track.gitPath}\0${ignoreWs ? 1 : 0}\0${markKey}\0${version}`;
    if (blameKeyByEntry.get(entry) === key) return;

    const tokenId = ++blameGen;
    const blameFn = git.blame;
    void blameFn(track.repoRoot, track.gitPath, ignoreWs).then((result: GitBlame) => {
      if (disposed || tokenId !== blameGen || entry.dirty() || untracked(entry.diskVersion) !== version) return;
      blameKeyByEntry.set(entry, key);
      blameSignal(entry).set(buildBlameIndex(result));
    }).catch(() => {
      if (disposed || tokenId !== blameGen) return;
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
    input.onOpenCommitTab(track.repoRoot, commit.oid, track.gitPath);
  }

  const statusBlame = computed<StatusBarBlameInfo | null>(() => {
    if (!input.prefs.statusBar()) return null;
    const entry = input.activeEntry();
    if (!entry || entry.dirty() || entry.previewMode() || entry.readOnly() || !!entry.fileNote()) return null;
    const idx = blameSignal(entry)();
    if (!idx) return null;
    const line1 = entry.cursor().line;
    const commit = idx.commitAtLine(line1);
    if (!commit) return null;
    const text = formatStatusBarBlame(commit);
    const tooltip = commit.uncommitted
      ? "Not committed yet"
      : `${commit.short} · ${commit.summary || "(no message)"}\n${commit.author} · ${formatRelativeAge(commit.authorTime)} (${formatCommitDate(commit.authorTime)})\nClick for commit details`;
    return { commit, line0: Math.max(0, line1 - 1), text, tooltip };
  });

  function onStatusBlamePress(anchor: ViewRef) {
    const entry = untracked(input.activeEntry);
    const info = untracked(statusBlame);
    if (!entry || !info) return;
    togglePopover({
      id: `statusbar:${entry.path}:${info.commit.oid}`,
      commit: info.commit,
      anchor,
      placement: "top",
      onOpenCommitDiff: () => openCommitDiffForEntry(entry, info.commit),
      onCopySha: () => copyCommitSha(info.commit),
    });
  }

  function paneAdapter(_path: string, entry: BufferEntry): EditorGitLensPaneAdapter {
    const bSig = blameSignal(entry);
    const sSig = symbolsSignal(entry);

    const lenses = computed<CodeLensItem[]>(() => {
      if (!input.prefs.codeLens() || entry.dirty()) return [];
      return computeCodeLenses(bSig(), sSig());
    });

    const lensMap = computed(() => {
      const map = new Map<string, CodeLensItem>();
      for (const item of lenses()) map.set(item.id, item);
      return map;
    });

    const decorations = computed<EditorDecoration[]>(() => {
      const diffMarks = entry.lineMarks();
      const idx = entry.dirty() ? null : bSig();
      const heatmap = input.prefs.heatmap();
      let highlightOid: string | null = null;
      if (idx && heatmap) {
        const c = idx.commitAtLine(entry.cursor().line);
        if (c && !c.uncommitted) highlightOid = c.oid;
      }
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
      });
    });

    const blocks = computed<EditorBlock[]>(() => {
      if (entry.dirty()) return [];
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
        onPress={(anchor) => togglePopover({
          id: popoverId,
          commit: item.summary.latest,
          anchor,
          placement: "bottom",
          onOpenCommitDiff: () => openCommitDiffForEntry(entry, item.summary.latest),
          onCopySha: () => copyCommitSha(item.summary.latest),
        })} />;
    }

    return {
      decorations,
      blocks,
      renderBlock,
      commitAtLine: (line0) => {
        if (entry.dirty()) return null;
        return untracked(bSig)?.commitAtLine(line0 + 1) ?? null;
      },
      dismissPopover,
      heatmapEnabled: input.prefs.heatmap,
      codeLensEnabled: input.prefs.codeLens,
      toggleHeatmap: input.prefs.toggleHeatmap,
      toggleCodeLens: input.prefs.toggleCodeLens,
      openCommitDiff: (commit) => openCommitDiffForEntry(entry, commit),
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
