import { batch, effect, signal, untracked, type GestureResponderEvent } from "nsh";
import type { EditorScrollOffset, SessionStore } from "../../state";
import type { Workspace } from "../../workspace/state";
import type { EditorPanelMode } from "../../workspace/workspace-snapshot";
import { isBufferTab, parseWorktreeFileTab, type EditorDisplayPrefs, type EditorRevealRequest } from "../editor";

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

/** Wires external directory reveals, History mode auto-open, and Reveal-in-Files actions for `FilesPanel`. */
export function wirePanelRevealAndModeSync(input: {
  session?: SessionStore;
  scope: () => string;
  mode: () => EditorPanelMode;
  hasGit: () => boolean;
  onOpenHistoryTab?: () => void;
  reveal: () => ({ kind?: "file" | "dir"; path: string; line?: number; column?: number; nonce: number } | null | undefined);
  onRevealed?: () => void;
  revealManual: (path: string) => void;
  activeTreeFilePath: (active: string | null) => string | null;
  activeFilePath: () => string | null;
  setActiveWorktree: (root: string | null) => void;
  openVirtualTab: (id: string, focus?: boolean) => void;
  clearActiveVirtual: () => void;
  onSelectTab: (path: string) => void;
}) {
  const wtReveal = signal<EditorRevealRequest | null>(null);
  let wtRevealNonce = 0;
  const triggerWorktreeReveal = (tabId: string, line?: number) => {
    if (line != null) wtReveal.set({ path: tabId, line, column: 1, nonce: ++wtRevealNonce });
  };

  let consumedDirReveal = 0;
  effect(() => {
    const req = input.reveal();
    if (!req || req.kind !== "dir" || req.nonce === consumedDirReveal) return;
    consumedDirReveal = req.nonce;
    untracked(() => {
      input.revealManual(req.path);
      input.onRevealed?.();
    });
  });

  let localLastMode: EditorPanelMode | null = null;
  effect(() => {
    const scope = input.scope();
    const currentMode = input.mode();
    untracked(() => {
      const previousMode = input.session ? input.session.lastPanelMode(scope) : localLastMode;
      if (currentMode === "history" && previousMode !== "history" && input.hasGit()) {
        input.onOpenHistoryTab?.();
      }
      if (input.session) input.session.setLastPanelMode(scope, currentMode);
      else localLastMode = currentMode;
    });
  });

  const locateActiveFile = () => {
    const path = input.activeTreeFilePath(input.activeFilePath());
    if (path) input.revealManual(path);
  };

  const revealInFiles = (path: string) => {
    if (!path || !isBufferTab(path)) return;
    const parsed = parseWorktreeFileTab(path);
    batch(() => {
      input.setActiveWorktree(parsed?.wtRoot ?? null);
      if (parsed) {
        input.openVirtualTab(path, true);
        input.revealManual(parsed.path);
        return;
      }
      input.clearActiveVirtual();
      if (input.activeFilePath() !== path) input.onSelectTab(path);
      input.revealManual(path);
    });
  };

  return { wtReveal, triggerWorktreeReveal, locateActiveFile, revealInFiles };
}
