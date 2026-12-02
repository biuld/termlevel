import { cleanup, token, untracked, View } from "nsh";
import { Editor, type EditorRef } from "nsh/base";
import { Menu } from "nsh/desktop";
import { splitHostKey } from "../../hosts";
import { monoFont } from "../../shared/fonts";
import type { EditorScrollOffset } from "../../state/session";
import type { BufferEntry } from "./buffer-store";
import type { EditorFindState } from "./EditorFindBar";

export interface EditorDisplayPrefs {
  softWrap: () => boolean;
  tabSize: () => number | null;
  showWhitespaces: () => boolean;
}

/**
 * Wraps the native `Editor` so its `EditorRef` clears immediately on unmount,
 * its scroll offset is tracked via native `onScroll` and restored across
 * remounts, and its vertical scrollbar clears the floating Find bar when open.
 */
export function MountedEditor(props: {
  id: string;
  entry: BufferEntry;
  testID: string;
  isActive: () => boolean;
  find: EditorFindState;
  prefs?: EditorDisplayPrefs;
  onGoToLine?: () => void;
  getScroll?: () => EditorScrollOffset | undefined;
  onScrollChange?: (offset: EditorScrollOffset) => void;
  onSelect: () => void;
}) {
  const target = props.entry;
  let mounted: EditorRef | null = null;
  let alive = true;
  const initialScroll = untracked(() => props.getScroll?.());
  let pendingRestore: EditorScrollOffset | null = initialScroll && (initialScroll.x > 0 || initialScroll.y > 0)
    ? { x: Math.max(0, initialScroll.x), y: Math.max(0, initialScroll.y) }
    : null;
  let reappliedAfterLayout = false;
  let userInteracted = false;
  let lastSaved: EditorScrollOffset | null = pendingRestore ? { ...pendingRestore } : null;

  const findBarScrollbarInset = () => {
    if (!props.isActive() || !props.find.open()) return undefined;
    const base = token("gap-pane") + 42;
    return { top: props.find.showReplace() ? base + token("height-control") + 4 : base };
  };

  cleanup(() => {
    alive = false;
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
      lineHeight={token("leading-body") + 4} decorations={target.lineMarks()} gutterDecorationsWidth={4}
      scrollbarInset={findBarScrollbarInset()}
      softWrap={props.prefs?.softWrap() ?? false}
      tabSize={props.prefs?.tabSize() ?? null}
      showWhitespaces={props.prefs?.showWhitespaces() ?? false}
      search={props.find.search()}
      onFocus={() => { if (!props.isActive()) props.onSelect(); }}
      onScroll={({ offset, contentSize, size }) => {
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
      onContextMenu={({ x, y }) => {
        if (!props.isActive()) props.onSelect();
        const ref = mounted;
        if (!ref) return;
        void Menu.popup([
          { label: "Cut", shortcut: "mod+x", onSelect: () => ref.run("cut") },
          { label: "Copy", shortcut: "mod+c", onSelect: () => ref.run("copy") },
          { label: "Paste", shortcut: "mod+v", onSelect: () => ref.run("paste") },
          { label: "Select All", shortcut: "mod+a", onSelect: () => ref.run("selectAll") },
          { type: "separator" as const },
          { label: "Toggle Comment", shortcut: "mod+/", onSelect: () => ref.run("toggleComment") },
          { label: "Find…", shortcut: "mod+f", onSelect: () => props.find.openWith() },
          ...(props.onGoToLine ? [{ label: "Go to Line…", onSelect: () => props.onGoToLine!() }] : []),
        ], { x, y });
      }}
      onChange={({ value }) => target.syncFromEditor(value)}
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
  </View>;
}
