import { signal, type GestureResponderEvent } from "nsh";
import type { EditorScrollOffset, SessionStore } from "../../state/session";
import type { Workspace } from "../../workspace/state";
import type { EditorDisplayPrefs } from "../editor";

/** Session-backed (with local fallback) sidebar width, resize gestures, scroll memory, and editor prefs. */
export function createPanelLayoutHelpers(input: {
  session?: SessionStore;
  workspace?: Workspace;
  scope: () => string;
}) {
  const localTreeWidth = signal(260);
  const localPreviewScrolls = new Map<string, number>();
  const localEditorScrolls = new Map<string, EditorScrollOffset>();

  const treeWidth = () => input.session ? input.session.treeWidth(input.scope()) : localTreeWidth();
  const setTreeWidth = (width: number) => {
    if (input.session) input.session.setTreeWidth(input.scope(), width);
    else localTreeWidth.set(width);
  };

  let dragStart: { x: number; width: number } | null = null;
  const beginResize = (event: GestureResponderEvent) => {
    if (!dragStart) dragStart = { x: event.pageX, width: treeWidth() };
  };
  const moveResize = (event: GestureResponderEvent) => {
    if (!dragStart) return;
    setTreeWidth(Math.min(480, Math.max(220, dragStart.width + event.pageX - dragStart.x)));
  };
  const endResize = () => { dragStart = null; };

  const getPreviewScroll = (path: string) =>
    input.session ? input.session.previewScrollFor(input.scope(), path) : (localPreviewScrolls.get(path) ?? 0);
  const setPreviewScroll = (path: string, y: number) => {
    if (input.session) input.session.setPreviewScroll(input.scope(), path, y);
    else if (y > 0) localPreviewScrolls.set(path, y);
    else localPreviewScrolls.delete(path);
  };
  const getEditorScroll = (path: string) =>
    input.session ? input.session.editorScrollFor(input.scope(), path) : localEditorScrolls.get(path);
  const setEditorScroll = (path: string, offset: EditorScrollOffset) => {
    if (input.session) input.session.setEditorScroll(input.scope(), path, offset);
    else localEditorScrolls.set(path, offset);
  };

  const editorPrefs: EditorDisplayPrefs | undefined = input.workspace
    ? {
      softWrap: () => input.workspace!.settings.editorSoftWrap(),
      tabSize: () => input.workspace!.settings.editorTabSize(),
      hardTabs: () => input.workspace!.settings.editorHardTabs(),
      fontSize: () => input.workspace!.settings.editorFontSize(),
      rulers: () => input.workspace!.settings.editorRulers(),
      indentGuides: () => input.workspace!.settings.editorIndentGuides(),
      autoClose: () => input.workspace!.settings.editorAutoClose(),
      showWhitespaces: () => input.workspace!.settings.editorShowWhitespaces(),
      autoSave: () => input.workspace!.settings.editorAutoSave(),
    }
    : undefined;

  return {
    treeWidth,
    beginResize,
    moveResize,
    endResize,
    getPreviewScroll,
    setPreviewScroll,
    getEditorScroll,
    setEditorScroll,
    editorPrefs,
  };
}
