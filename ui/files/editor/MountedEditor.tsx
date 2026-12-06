import { cleanup, signal, token, untracked, View } from "nsh";
import { Editor, type EditorHoverEvent, type EditorRef } from "nsh/base";
import { Menu } from "nsh/desktop";
import { splitHostKey } from "../../hosts";
import { monoFont } from "../../shared/fonts";
import type { EditorScrollOffset } from "../../state/session";
import { BlameHoverOverlay, type BlameHoverState, type EditorGitLensPaneAdapter } from "../git-lens";
import type { EditorNavigationPaneAdapter } from "../navigation";
import type { BufferEntry } from "./buffer-store";
import type { EditorFindState } from "./EditorFindBar";

export interface EditorDisplayPrefs {
  softWrap: () => boolean;
  tabSize: () => number | null;
  showWhitespaces: () => boolean;
  autoSave?: () => "off" | "afterDelay" | "onFocusChange";
}

const HOVER_OPEN_DELAY_MS = 450;
const HOVER_CLOSE_DELAY_MS = 180;

/**
 * Wraps the native `Editor` so its `EditorRef` clears immediately on unmount,
 * its scroll offset is tracked via native `onScroll` and restored across
 * remounts, its vertical scrollbar clears the floating Find bar when open,
 * and native GitLens decorations/blocks/hover/context-menu hooks stay bound.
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

  const hoverState = signal<BlameHoverState | null>(null);
  let hoverOpenTimer: ReturnType<typeof setTimeout> | null = null;
  let hoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
  let pointerInHoverCard = false;

  const clearHoverTimers = () => {
    if (hoverOpenTimer !== null) { clearTimeout(hoverOpenTimer); hoverOpenTimer = null; }
    if (hoverCloseTimer !== null) { clearTimeout(hoverCloseTimer); hoverCloseTimer = null; }
  };

  const dismissHover = () => {
    clearHoverTimers();
    pointerInHoverCard = false;
    if (untracked(hoverState) !== null) hoverState.set(null);
  };

  const handleHover = (event: EditorHoverEvent) => {
    if (!lens || !lens.hoverEnabled()) return;
    clearHoverTimers();
    const line0 = event.position.line;
    const commit = lens.commitAtLine(line0);
    if (!commit) {
      if (untracked(hoverState) !== null) hoverState.set(null);
      return;
    }
    const pageBounds = event.pageBounds;
    const delay = untracked(hoverState) !== null ? 80 : HOVER_OPEN_DELAY_MS;
    hoverOpenTimer = setTimeout(() => {
      hoverOpenTimer = null;
      if (!alive || !lens.hoverEnabled()) return;
      const latest = lens.commitAtLine(line0);
      if (latest) hoverState.set({ line0, commit: latest, pageBounds });
    }, delay);
  };

  const handleHoverEnd = () => {
    if (hoverOpenTimer !== null) { clearTimeout(hoverOpenTimer); hoverOpenTimer = null; }
    if (untracked(hoverState) === null) return;
    if (hoverCloseTimer !== null) clearTimeout(hoverCloseTimer);
    hoverCloseTimer = setTimeout(() => {
      hoverCloseTimer = null;
      if (alive && !pointerInHoverCard) hoverState.set(null);
    }, HOVER_CLOSE_DELAY_MS);
  };

  const findBarScrollbarInset = () => {
    if (!props.isActive() || !props.find.open()) return undefined;
    const base = token("gap-pane") + 42;
    return { top: props.find.showReplace() ? base + token("height-control") + 4 : base };
  };

  cleanup(() => {
    alive = false;
    clearHoverTimers();
    if (mounted && untracked(target.editor) === mounted) {
      target.editor.set(null);
    }
    mounted = null;
  });

  const initialText = untracked(target.text);
  return <View class="min-h-0 flex-1 flex-col"
    onWheel={() => {
      userInteracted = true;
      pendingRestore = null;
      dismissHover();
    }}>
    <Editor testID={props.testID}
      class="min-h-0 flex-1" defaultValue={initialText} language={splitHostKey(props.id).raw}
      ref={(ref) => {
        mounted = ref;
        const latest = untracked(target.text);
        if (latest !== initialText) ref.setValue(latest);
        if (pendingRestore) ref.setScrollOffset(pendingRestore);
        target.editor.set(ref);
      }}
      readOnly={false} autoFocus={false} fontFamily={monoFont()} fontSize={token("text-body")}
      lineHeight={token("leading-body") + 4}
      decorations={lens ? lens.decorations() : target.lineMarks()}
      blocks={lens ? lens.blocks() : undefined}
      renderBlock={lens ? lens.renderBlock : undefined}
      gutterDecorationsWidth={4}
      scrollbarInset={findBarScrollbarInset()}
      softWrap={props.prefs?.softWrap() ?? false}
      tabSize={props.prefs?.tabSize() ?? null}
      showWhitespaces={props.prefs?.showWhitespaces() ?? false}
      search={props.find.search()}
      onFocus={() => { if (!props.isActive()) props.onSelect(); }}
      onBlur={() => {
        dismissHover();
        if (props.prefs?.autoSave?.() === "onFocusChange" && target.dirty() && !target.diskConflict() && !target.saving()) {
          void target.save();
        }
      }}
      onLineNumberPress={lens ? ({ line }) => {
        dismissHover();
        if (!props.isActive()) props.onSelect();
        lens.toggleInlineCommit(line);
      } : undefined}
      onHover={lens ? handleHover : undefined}
      onHoverEnd={lens ? handleHoverEnd : undefined}
      onDefinitionRequest={props.navigation ? (req) => {
        if (mounted) props.navigation!.onDefinitionRequest(mounted, req);
      } : undefined}
      onScroll={({ offset, contentSize, size }) => {
        dismissHover();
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
        dismissHover();
        if (!props.isActive()) props.onSelect();
        const ref = mounted;
        if (!ref) return;
        const commit = lens?.commitAtLine(position.line) ?? null;
        const gitItems = lens
          ? [
            { type: "separator" as const },
            ...(commit
              ? [
                { label: "Inspect Line Commit", onSelect: () => lens.toggleInlineCommit(position.line) },
                ...(!commit.uncommitted
                  ? [
                    { label: `Open Commit Diff (${commit.short})`, onSelect: () => lens.openCommitDiff(commit) },
                    { label: "Copy Commit SHA", onSelect: () => lens.copyCommitSha(commit) },
                  ]
                  : []),
              ]
              : []),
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
          { label: "Paste", shortcut: "mod+v", onSelect: () => ref.run("paste") },
          { label: "Select All", shortcut: "mod+a", onSelect: () => ref.run("selectAll") },
          { type: "separator" as const },
          { label: "Toggle Comment", shortcut: "mod+/", onSelect: () => ref.run("toggleComment") },
          { label: "Find…", shortcut: "mod+f", onSelect: () => props.find.openWith() },
          { label: "Replace…", shortcut: "mod+alt+f", onSelect: () => props.find.openReplace() },
          ...(props.onGoToLine ? [{ label: "Go to Line…", shortcut: "ctrl+g", onSelect: () => props.onGoToLine!() }] : []),
          ...(props.navigation ? [
            { label: "Go to Symbol…", shortcut: "mod+shift+o", onSelect: () => props.navigation!.onOpenOutline() },
            { label: "Go to Definition", shortcut: "f12", onSelect: () => ref.run("goToDefinition") },
          ] : []),
          ...gitItems,
        ], { x, y });
      }}
      onChange={({ value }) => {
        dismissHover();
        target.syncFromEditor(value);
      }}
      onSelectionChange={({ selections }) => {
        const primary = selections[selections.length - 1];
        if (!primary) return;
        const line = primary.head.line + 1;
        const column = primary.head.column + 1;
        const prev = untracked(target.cursor);
        if (prev.line !== line || prev.column !== column) {
          target.cursor.set({ line, column });
        }
      }}
      onSearchChange={({ result }) => props.find.setResultFor(props.id, result, props.isActive())}
      onFindWithSelection={({ query }) => {
        props.onSelect();
        props.find.openWith(query);
      }} />
    <If when={!!lens}>
      <BlameHoverOverlay
        hover={hoverState}
        onCardEnter={() => {
          pointerInHoverCard = true;
          if (hoverCloseTimer !== null) { clearTimeout(hoverCloseTimer); hoverCloseTimer = null; }
        }}
        onCardLeave={() => {
          pointerInHoverCard = false;
          handleHoverEnd();
        }}
        onInspectInline={(line0) => lens?.toggleInlineCommit(line0)}
        onOpenCommitDiff={(commit) => lens?.openCommitDiff(commit)}
        onCopySha={(commit) => lens?.copyCommitSha(commit)}
        onDismiss={dismissHover} />
    </If>
  </View>;
}
