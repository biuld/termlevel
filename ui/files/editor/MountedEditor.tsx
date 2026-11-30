import { cleanup, effect, token, untracked, View } from "nsh";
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
 * Wraps the native `Editor` so its `EditorRef` clears immediately on unmount
 * and its scroll offset is captured and restored across view/mode switches.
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
  let captureTimer: ReturnType<typeof setTimeout> | null = null;

  function captureScroll() {
    const ref = mounted;
    if (!ref || !props.onScrollChange) return;
    void ref.scrollOffset().then((offset) => {
      if (!alive || !offset) return;
      if (Number.isFinite(offset.x) && Number.isFinite(offset.y)) {
        props.onScrollChange?.({ x: Math.max(0, offset.x), y: Math.max(0, offset.y) });
      }
    }).catch(() => {});
  }

  function scheduleCapture() {
    if (!props.onScrollChange) return;
    if (captureTimer) clearTimeout(captureTimer);
    captureTimer = setTimeout(() => {
      captureTimer = null;
      if (alive) captureScroll();
    }, 120);
  }

  let wasActive = untracked(props.isActive);
  effect(() => {
    const active = props.isActive();
    if (wasActive && !active) {
      untracked(captureScroll);
    }
    wasActive = active;
  });

  cleanup(() => {
    alive = false;
    if (captureTimer) {
      clearTimeout(captureTimer);
      captureTimer = null;
    }
    if (mounted && untracked(target.editor) === mounted) {
      target.editor.set(null);
    }
    mounted = null;
  });

  return <View class="min-h-0 flex-1 flex-col" onWheel={scheduleCapture}>
    <Editor testID={props.testID}
      class="min-h-0 flex-1" defaultValue={untracked(target.text)} language={splitHostKey(props.id).raw}
      ref={(ref) => {
        mounted = ref;
        const saved = props.getScroll?.();
        if (saved && (saved.x > 0 || saved.y > 0)) ref.setScrollOffset(saved);
        target.editor.set(ref);
      }}
      readOnly={false} autoFocus={false} fontFamily={monoFont()} fontSize={token("text-body")}
      lineHeight={token("leading-body") + 4} decorations={target.lineMarks()} gutterDecorationsWidth={4}
      softWrap={props.prefs?.softWrap() ?? false}
      tabSize={props.prefs?.tabSize() ?? null}
      showWhitespaces={props.prefs?.showWhitespaces() ?? false}
      search={props.find.search()}
      onFocus={() => { if (!props.isActive()) props.onSelect(); }}
      onBlur={captureScroll}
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
