import { signal, cleanup, computed, token, untracked, View, type JSX } from "nsh";
import { Clipboard } from "nsh";
import { Editor, type EditorBlock, type EditorRef } from "nsh/base";
import { Menu } from "nsh/desktop";
import { splitHostKey } from "../../hosts";
import { monoFont } from "../../shared/fonts";
import type { EditorScrollOffset } from "../../state";
import { computeHunkRollbackEdit, findHunkAtLine, nextHunk, type ParsedHunk } from "../git";
import {
  InlineHunkBlock,
  inlineHunkBlockHeight,
  type EditorGitLensPaneAdapter,
} from "../git";
import type { EditorNavigationPaneAdapter } from "../navigation";
import type { BufferEntry } from "./buffer-store";
import { MAX_FIND_SEED_LENGTH, type EditorFindState } from "./EditorFindBar";
import { unwrapWorktreePath } from "./tabs";

export interface EditorDisplayPrefs {
  softWrap: () => boolean;
  tabSize: () => number | null;
  hardTabs?: () => boolean | null;
  fontSize?: () => number | null;
  rulers?: () => number[];
  indentGuides?: () => boolean;
  autoClose?: () => boolean;
  showWhitespaces: () => boolean;
  autoSave?: () => "off" | "afterDelay" | "onFocusChange";
}

function computeSelectionStats(
  text: string,
  selections: ReadonlyArray<{ anchor: { line: number; column: number }; head: { line: number; column: number } }>,
): { selectionCount: number; selectedChars: number; selectedLines: number; primaryText: string } {
  if (selections.length === 0) return { selectionCount: 1, selectedChars: 0, selectedLines: 0, primaryText: "" };
  let selectedChars = 0;
  let selectedLines = 0;
  let primaryText = "";
  let lineOffsets: number[] | null = null;
  const offsetOf = (line: number, column: number) => {
    if (!lineOffsets) {
      lineOffsets = [0];
      for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 10) lineOffsets.push(i + 1);
      }
    }
    const clampedLine = Math.max(0, Math.min(line, lineOffsets.length - 1));
    const lineStart = lineOffsets[clampedLine] ?? text.length;
    const lineEnd = clampedLine + 1 < lineOffsets.length ? lineOffsets[clampedLine + 1] - 1 : text.length;
    return Math.min(lineEnd, lineStart + Math.max(0, column));
  };
  for (let i = 0; i < selections.length; i++) {
    const sel = selections[i];
    if (sel.anchor.line === sel.head.line && sel.anchor.column === sel.head.column) continue;
    const a = offsetOf(sel.anchor.line, sel.anchor.column);
    const b = offsetOf(sel.head.line, sel.head.column);
    const start = Math.min(a, b);
    const end = Math.max(a, b);
    selectedChars += end - start;
    selectedLines += Math.abs(sel.head.line - sel.anchor.line) + 1;
    if (i === selections.length - 1 && sel.anchor.line === sel.head.line && end - start <= MAX_FIND_SEED_LENGTH) {
      primaryText = text.slice(start, end);
    }
  }
  return { selectionCount: selections.length, selectedChars, selectedLines, primaryText };
}

/**
 * Wraps the native `Editor` so its `EditorRef` clears immediately on unmount,
 * its scroll offset is tracked via native `onScroll` and restored across
 * remounts, its vertical scrollbar clears the floating Find bar when open,
 * and native GitLens CodeLens/heatmap/context-menu hooks stay bound while
 * leaving `Editor.onHover` free for future LSP hovers.
 */
export function MountedEditor(props: {
  id: string;
  entry: BufferEntry;
  testID: string;
  isActive: () => boolean;
  find: EditorFindState;
  prefs?: EditorDisplayPrefs;
  gitLens?: EditorGitLensPaneAdapter;
  navigation?: EditorNavigationPaneAdapter;
  onGoToLine?: () => void;
  onCompareWithClipboard?: (selectionOnly: boolean) => void;
  getScroll?: () => EditorScrollOffset | undefined;
  onScrollChange?: (offset: EditorScrollOffset) => void;
  onSelect: () => void;
}) {
  const target = props.entry;
  const lens = props.gitLens;
  let mounted: EditorRef | null = null;
  let alive = true;
  const initialScroll = untracked(() => props.getScroll?.());
  let pendingRestore: EditorScrollOffset | null = initialScroll && (initialScroll.x > 0 || initialScroll.y > 0)
    ? { x: Math.max(0, initialScroll.x), y: Math.max(0, initialScroll.y) }
    : null;
  let reappliedAfterLayout = false;
  let userInteracted = false;
  let lastSaved: EditorScrollOffset | null = pendingRestore ? { ...pendingRestore } : null;
  let primarySelectionRange: { startLine1: number; endLine1: number; nonEmpty: boolean } = {
    startLine1: 1,
    endLine1: 1,
    nonEmpty: false,
  };

  const findBarScrollbarInset = () => {
    if (!props.isActive() || !props.find.open()) return undefined;
    const base = token("gap-pane") + 42;
    return { top: props.find.showReplace() ? base + token("height-control") + 4 : base };
  };

  const jumpToHunk = (hunk: ParsedHunk, openPreview: boolean) => {
    const pos = { line: hunk.startLine, column: 0 };
    mounted?.setSelections([{ anchor: pos, head: pos }]);
    mounted?.revealPosition(pos, true);
    mounted?.focus();
    target.cursor.set({ line: hunk.startLine + 1, column: 1 });
    if (openPreview) target.activeHunkIndex.set(hunk.index);
  };

  const stepHunk = (delta: 1 | -1, keepPreview: boolean) => {
    const hunks = untracked(target.hunks);
    if (hunks.length === 0) return;
    const curLine0 = Math.max(0, untracked(target.cursor).line - 1);
    const picked = nextHunk(hunks, curLine0, delta);
    if (picked) jumpToHunk(picked, keepPreview);
  };

  const hunkBusy = signal(false);

  const rollbackHunkInBuffer = (hunk: ParsedHunk) => {
    if (!mounted) return;
    const edit = computeHunkRollbackEdit(untracked(target.text), hunk);
    target.activeHunkIndex.set(null);
    mounted.edit([edit]);
    mounted.focus();
  };

  const stageHunkFromEditor = (hunk: ParsedHunk) => {
    if (!lens?.stageHunk || untracked(hunkBusy)) return;
    hunkBusy.set(true);
    void lens.stageHunk(hunk).finally(() => hunkBusy.set(false));
  };

  const mergedBlocks = computed<EditorBlock[]>(() => {
    const base = lens ? lens.blocks() : [];
    const activeIdx = target.activeHunkIndex();
    const hunks = target.hunks();
    if (activeIdx === null || activeIdx < 0 || activeIdx >= hunks.length) {
      return base;
    }
    const hunk = hunks[activeIdx];
    return [
      ...base,
      {
        id: `githunk:${hunk.index}:${hunk.endLine}`,
        line: hunk.endLine,
        placement: "below" as const,
        height: inlineHunkBlockHeight(hunk),
      },
    ];
  });

  const renderMergedBlock = (block: EditorBlock): JSX.Element => {
    if (block.id.startsWith("githunk:")) {
      const activeIdx = untracked(target.activeHunkIndex);
      const hunks = untracked(target.hunks);
      const hunk = activeIdx !== null ? hunks[activeIdx] : undefined;
      if (!hunk) return <View />;
      return <InlineHunkBlock
        hunk={hunk}
        total={hunks.length}
        busy={hunkBusy()}
        onPrev={() => stepHunk(-1, true)}
        onNext={() => stepHunk(1, true)}
        onStage={lens?.stageHunk ? () => stageHunkFromEditor(hunk) : undefined}
        onRollback={() => rollbackHunkInBuffer(hunk)}
        onOpenFullDiff={lens?.openFullDiff ? () => lens.openFullDiff!(hunk.startLine) : undefined}
        onClose={() => target.activeHunkIndex.set(null)} />;
    }
    return lens ? lens.renderBlock(block) : <View />;
  };

  cleanup(() => {
    alive = false;
    if (mounted && untracked(target.editor) === mounted) {
      target.editor.set(null);
    }
    mounted = null;
  });

  const editorFontSize = () => props.prefs?.fontSize?.() ?? token("text-body");
  const initialText = untracked(target.text);
  return <View class="min-h-0 flex-1 flex-col"
    onWheel={() => {
      userInteracted = true;
      pendingRestore = null;
      lens?.dismissPopover();
    }}>
    <Editor testID={props.testID}
      class="min-h-0 flex-1" defaultValue={initialText} language={splitHostKey(unwrapWorktreePath(props.id)).raw}
      ref={(ref) => {
        mounted = ref;
        const latest = untracked(target.text);
        if (latest !== initialText) ref.setValue(latest);
        const cur = untracked(target.cursor);
        if (cur.line > 1 || cur.column > 1) {
          const pos = { line: Math.max(0, cur.line - 1), column: Math.max(0, cur.column - 1) };
          ref.setSelections([{ anchor: pos, head: pos }]);
        }
        const savedFolds = untracked(target.folds);
        if (savedFolds.length > 0) ref.setFolds([...savedFolds]);
        if (pendingRestore) ref.setScrollOffset(pendingRestore);
        target.editor.set(ref);
      }}
      readOnly={false} autoFocus={false} fontFamily={monoFont()} fontSize={editorFontSize()}
      lineHeight={editorFontSize() + 8}
      decorations={lens ? lens.decorations() : target.lineMarks()}
      blocks={mergedBlocks()}
      renderBlock={renderMergedBlock}
      gutterDecorationsWidth={4}
      scrollbarInset={findBarScrollbarInset()}
      softWrap={props.prefs?.softWrap() ?? false}
      tabSize={props.prefs?.tabSize() ?? null}
      hardTabs={props.prefs?.hardTabs?.() ?? null}
      rulers={props.prefs?.rulers?.()}
      indentGuides={props.prefs?.indentGuides?.() ?? true}
      autoClose={props.prefs?.autoClose?.() ?? true}
      showWhitespaces={props.prefs?.showWhitespaces() ?? false}
      search={props.find.search()}
      onFocus={() => { if (!props.isActive()) props.onSelect(); }}
      onBlur={() => {
        if (props.prefs?.autoSave?.() === "onFocusChange" && target.dirty() && !target.diskConflict() && !target.saving()) {
          void target.save();
        }
      }}
      onLineNumberPress={({ line }) => {
        lens?.dismissPopover();
        if (!props.isActive()) props.onSelect();
        const hunk = findHunkAtLine(untracked(target.hunks), line);
        if (hunk) {
          target.activeHunkIndex.update((cur) => (cur === hunk.index ? null : hunk.index));
        }
      }}
      onDefinitionRequest={props.navigation ? (req) => {
        if (mounted) props.navigation!.onDefinitionRequest(mounted, req);
      } : undefined}
      onScroll={({ offset, contentSize, size }) => {
        lens?.dismissPopover();
        if (!alive || !props.onScrollChange) return;
        const x = Number.isFinite(offset.x) ? Math.max(0, offset.x) : 0;
        const y = Number.isFinite(offset.y) ? Math.max(0, offset.y) : 0;
        if (pendingRestore && !userInteracted) {
          const maxX = Math.max(0, contentSize.width - size.width);
          const maxY = Math.max(0, contentSize.height - size.height);
          const targetX = Math.min(pendingRestore.x, maxX);
          const targetY = Math.min(pendingRestore.y, maxY);
          if (x === 0 && y === 0) {
            if (maxX <= 1 && maxY <= 1) return;
            if (targetX > 2 || targetY > 2) {
              if (!reappliedAfterLayout) {
                reappliedAfterLayout = true;
                mounted?.setScrollOffset(pendingRestore);
              }
              return;
            }
          }
          if (Math.abs(x - targetX) <= 2 && Math.abs(y - targetY) <= 2) {
            pendingRestore = null;
          }
        }
        if (lastSaved && Math.abs(lastSaved.x - x) <= 0.5 && Math.abs(lastSaved.y - y) <= 0.5) return;
        lastSaved = { x, y };
        props.onScrollChange({ x, y });
      }}
      onContextMenu={({ position, x, y }) => {
        lens?.dismissPopover();
        if (!props.isActive()) props.onSelect();
        const ref = mounted;
        if (!ref) return;
        const commit = lens?.commitAtLine(position.line) ?? null;
        const activeRev = lens?.blameRevision() ?? null;
        const allHunks = untracked(target.hunks);
        const lineHunk = findHunkAtLine(allHunks, position.line);
        const hunkItems = allHunks.length > 0
          ? [
            { type: "separator" as const },
            ...(lineHunk ? [
              {
                label: untracked(target.activeHunkIndex) === lineHunk.index ? "Hide Inline Change" : "Preview Inline Change",
                onSelect: () => target.activeHunkIndex.update((cur) => (cur === lineHunk.index ? null : lineHunk.index)),
              },
              ...(lens?.stageHunk ? [{
                label: "Stage Change",
                onSelect: () => stageHunkFromEditor(lineHunk),
              }] : []),
              {
                label: "Rollback Change",
                onSelect: () => rollbackHunkInBuffer(lineHunk),
              },
            ] : []),
            ...(lens?.openFullDiff ? [{ label: "Open Full Diff", onSelect: () => lens.openFullDiff!(position.line) }] : []),
            { label: "Next Change", shortcut: "alt+f5", onSelect: () => stepHunk(1, untracked(target.activeHunkIndex) !== null) },
            { label: "Previous Change", shortcut: "shift+alt+f5", onSelect: () => stepHunk(-1, untracked(target.activeHunkIndex) !== null) },
          ]
          : [];
        const selRange = primarySelectionRange;
        const selectionHistoryLabel = selRange.startLine1 === selRange.endLine1
          ? `Show History for Line ${selRange.startLine1}`
          : `Show History for Selection (Ln ${selRange.startLine1}–${selRange.endLine1})`;
        const gitItems = lens
          ? [
            { type: "separator" as const },
            ...(lens.showFileHistory ? [{ label: "Show File History", onSelect: () => lens.showFileHistory!() }] : []),
            ...(lens.showSelectionHistory && selRange.nonEmpty
              ? [{ label: selectionHistoryLabel, onSelect: () => lens.showSelectionHistory!(selRange.startLine1, selRange.endLine1) }]
              : []),
            ...(lens.compareWithBranch ? [{ label: "Compare with Branch or Tag…", onSelect: () => lens.compareWithBranch!() }] : []),
            ...(commit && !commit.uncommitted
              ? [
                { label: `Open Commit Diff (${commit.short})`, onSelect: () => lens.openCommitDiff(commit) },
                ...(lens.revealCommitInHistory
                  ? [{ label: `Reveal Commit in History (${commit.short})`, onSelect: () => lens.revealCommitInHistory!(commit.oid) }]
                  : []),
                ...(commit.previousOid
                  ? [{ label: "Blame Before This Commit", onSelect: () => lens.blameBeforeCommit(commit) }]
                  : []),
                { label: "Copy Commit SHA", onSelect: () => lens.copyCommitSha(commit) },
              ]
              : []),
            ...(activeRev
              ? [{ label: `Back to Live Blame (from @${activeRev.short})`, onSelect: () => lens.resetBlameRevision() }]
              : []),
            {
              label: lens.inlineBlameEnabled() ? "Hide Inline Blame" : "Show Inline Blame",
              onSelect: () => lens.toggleInlineBlame(),
            },
            {
              label: lens.codeLensEnabled() ? "Hide Git CodeLens" : "Show Git CodeLens",
              onSelect: () => lens.toggleCodeLens(),
            },
            {
              label: lens.heatmapEnabled() ? "Hide Blame Heatmap" : "Show Blame Heatmap",
              onSelect: () => lens.toggleHeatmap(),
            },
          ]
          : [];
        void Menu.popup([
          { label: "Cut", shortcut: "mod+x", onSelect: () => ref.run("cut") },
          { label: "Copy", shortcut: "mod+c", onSelect: () => ref.run("copy") },
          {
            label: "Copy Reference (path:line)",
            onSelect: () => {
              const rel = splitHostKey(unwrapWorktreePath(props.id)).raw;
              const line = position.line + 1;
              void Clipboard.writeText(`${rel}:${line}`);
            },
          },
          { label: "Paste", shortcut: "mod+v", onSelect: () => ref.run("paste") },
          ...(props.onCompareWithClipboard ? [{
            label: selRange.nonEmpty ? "Compare Selection with Clipboard" : "Compare with Clipboard",
            onSelect: () => props.onCompareWithClipboard!(selRange.nonEmpty),
          }] : []),
          { label: "Select All", shortcut: "mod+a", onSelect: () => ref.run("selectAll") },
          { type: "separator" as const },
          { label: "Toggle Comment", shortcut: "mod+/", onSelect: () => ref.run("toggleComment") },
          {
            label: "Folding",
            submenu: [
              { label: "Fold", onSelect: () => ref.run("fold") },
              { label: "Unfold", onSelect: () => ref.run("unfold") },
              { type: "separator" as const },
              { label: "Fold All", onSelect: () => ref.run("foldAll") },
              { label: "Unfold All", onSelect: () => ref.run("unfoldAll") },
            ],
          },
          { label: "Find…", shortcut: "mod+f", onSelect: () => props.find.openWith() },
          { label: "Replace…", shortcut: "mod+alt+f", onSelect: () => props.find.openReplace() },
          ...(props.onGoToLine ? [{ label: "Go to Line…", shortcut: "ctrl+g", onSelect: () => props.onGoToLine!() }] : []),
          ...(props.navigation ? [
            { label: "Go to Symbol…", shortcut: "mod+shift+o", onSelect: () => props.navigation!.onOpenOutline() },
            { label: "Go to Definition", shortcut: "f12", onSelect: () => ref.run("goToDefinition") },
          ] : []),
          ...hunkItems,
          ...gitItems,
        ], { x, y });
      }}
      onChange={({ value }) => {
        lens?.dismissPopover();
        target.syncFromEditor(value);
      }}
      onFoldChange={({ folds }) => {
        target.folds.set(folds);
      }}
      onSelectionChange={({ selections }) => {
        const primary = selections[selections.length - 1];
        if (!primary) return;
        const nonEmpty = primary.anchor.line !== primary.head.line || primary.anchor.column !== primary.head.column;
        const minLine0 = Math.min(primary.anchor.line, primary.head.line);
        let maxLine0 = Math.max(primary.anchor.line, primary.head.line);
        if (nonEmpty && maxLine0 > minLine0) {
          const endPos = primary.head.line >= primary.anchor.line ? primary.head : primary.anchor;
          if (endPos.column === 0) maxLine0 -= 1;
        }
        primarySelectionRange = {
          startLine1: minLine0 + 1,
          endLine1: Math.max(minLine0 + 1, maxLine0 + 1),
          nonEmpty,
        };
        const line = primary.head.line + 1;
        const column = primary.head.column + 1;
        const prev = untracked(target.cursor);
        if (prev.line !== line || prev.column !== column) {
          target.cursor.set({ line, column });
        }
        const stats = computeSelectionStats(untracked(target.text), selections);
        const prevStats = untracked(target.selectionStats);
        if (
          prevStats.selectionCount !== stats.selectionCount
          || prevStats.selectedChars !== stats.selectedChars
          || prevStats.selectedLines !== stats.selectedLines
        ) {
          target.selectionStats.set({
            selectionCount: stats.selectionCount,
            selectedChars: stats.selectedChars,
            selectedLines: stats.selectedLines,
          });
        }
        if (untracked(target.selectedText) !== stats.primaryText) {
          target.selectedText.set(stats.primaryText);
        }
      }}
      onSearchChange={({ result }) => props.find.setResultFor(props.id, result, props.isActive())}
      onFindWithSelection={({ query }) => {
        props.onSelect();
        props.find.openWith(query);
      }} />
  </View>;
}
