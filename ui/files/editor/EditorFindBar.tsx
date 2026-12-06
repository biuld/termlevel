import { cleanup, effect, signal, Text, token, untracked, View, type InputRef, type Signal } from "nsh";
import { Input, Toggle, type EditorRef, type EditorSearch, type EditorSearchResult } from "nsh/base";
import { Action, IconButton } from "../../shared/controls";
import { FloatingFindBar } from "../../shared/FindBar";
import { interfaceFont, monoFont } from "../../shared/fonts";

export const MAX_FIND_SEED_LENGTH = 512;

/**
 * Normalizes editor/preview selection text before seeding the single-line Find
 * input. Ignores empty, multi-line, or overly long selections, and escapes
 * regex metacharacters when regex search mode is active.
 */
export function normalizeFindSeed(
  raw: string | null | undefined,
  options?: { escapeRegex?: boolean },
): string | undefined {
  if (!raw || raw.length > MAX_FIND_SEED_LENGTH) return undefined;
  if (raw.includes("\n") || raw.includes("\r")) return undefined;
  return options?.escapeRegex
    ? raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    : raw;
}

export interface PreviewFindTarget {
  step(delta: 1 | -1): void;
  selectedText?: () => Promise<string>;
}

export interface FindSelectionReader {
  readSync?: () => string;
  readAsync?: () => Promise<string> | null;
}

export interface EditorFindState {
  open: Signal<boolean>;
  focusNonce: Signal<number>;
  replaceFocusNonce: Signal<number>;
  inputFocused: Signal<boolean>;
  query: Signal<string>;
  replacement: Signal<string>;
  showReplace: Signal<boolean>;
  caseSensitive: Signal<boolean>;
  wholeWord: Signal<boolean>;
  regex: Signal<boolean>;
  result: Signal<EditorSearchResult>;
  resultFor(panelId: string): EditorSearchResult;
  setResultFor(panelId: string, next: EditorSearchResult, isActive: boolean): void;
  activatePanel(panelId: string | null): void;
  registerSelectionReader(reader: FindSelectionReader): () => void;
  search: () => EditorSearch | null;
  openWith(initial?: string): void;
  openReplace(initial?: string): void;
  consumeFocus(): boolean;
  consumeReplaceFocus(): boolean;
  close(): void;
}

export function createEditorFind(): EditorFindState {
  const open = signal(false);
  const focusNonce = signal(0);
  const replaceFocusNonce = signal(0);
  const inputFocused = signal(false);
  const query = signal("");
  const replacement = signal("");
  const showReplace = signal(false);
  const caseSensitive = signal(false);
  const wholeWord = signal(false);
  const regex = signal(false);
  const result = signal<EditorSearchResult>({ count: 0, current: null });
  const resultsByPanel = new Map<string, EditorSearchResult>();
  let selectionReader: FindSelectionReader | null = null;
  let focusedNonce = 0;
  let focusedReplaceNonce = 0;

  const search = (): EditorSearch | null => {
    if (!open() || !query()) return null;
    return {
      query: query(),
      caseSensitive: caseSensitive(),
      wholeWord: wholeWord(),
      regex: regex(),
    };
  };

  function seedAndOpen(mode: "find" | "replace", initial?: string) {
    const escapeRegex = untracked(regex);
    let seededSync = false;
    if (initial !== undefined) {
      const seed = normalizeFindSeed(initial, { escapeRegex });
      if (seed !== undefined) {
        query.set(seed);
        seededSync = true;
      }
    } else if (!untracked(inputFocused) && selectionReader?.readSync) {
      const seed = normalizeFindSeed(selectionReader.readSync(), { escapeRegex });
      if (seed !== undefined) {
        query.set(seed);
        seededSync = true;
      }
    }

    if (mode === "replace") showReplace.set(true);
    open.set(true);
    if (mode === "replace" && untracked(query)) {
      replaceFocusNonce.update((n) => n + 1);
    } else {
      focusNonce.update((n) => n + 1);
    }

    if (initial === undefined && !seededSync && !untracked(inputFocused) && selectionReader?.readAsync) {
      const pendingFocus = untracked(focusNonce);
      const pendingReplace = untracked(replaceFocusNonce);
      const prevQuery = untracked(query);
      const asyncRead = selectionReader.readAsync();
      if (asyncRead) {
        void asyncRead.then((raw) => {
          if (!untracked(open)) return;
          if (untracked(focusNonce) !== pendingFocus || untracked(replaceFocusNonce) !== pendingReplace) return;
          if (untracked(query) !== prevQuery) return;
          const asyncSeed = normalizeFindSeed(raw, { escapeRegex: untracked(regex) });
          if (asyncSeed === undefined) return;
          query.set(asyncSeed);
          if (mode === "replace") replaceFocusNonce.update((n) => n + 1);
          else focusNonce.update((n) => n + 1);
        }).catch(() => {});
      }
    }
  }

  return {
    open, focusNonce, replaceFocusNonce, inputFocused, query, replacement, showReplace, caseSensitive, wholeWord, regex, result, search,
    resultFor(panelId: string) {
      return resultsByPanel.get(panelId) ?? { count: 0, current: null };
    },
    setResultFor(panelId: string, next: EditorSearchResult, isActive: boolean) {
      resultsByPanel.set(panelId, next);
      if (isActive) result.set(next);
    },
    activatePanel(panelId: string | null) {
      result.set(panelId ? (resultsByPanel.get(panelId) ?? { count: 0, current: null }) : { count: 0, current: null });
    },
    registerSelectionReader(reader: FindSelectionReader) {
      selectionReader = reader;
      return () => {
        if (selectionReader === reader) selectionReader = null;
      };
    },
    openWith(initial?: string) {
      seedAndOpen("find", initial);
    },
    openReplace(initial?: string) {
      seedAndOpen("replace", initial);
    },
    consumeFocus() {
      const nonce = untracked(focusNonce);
      if (nonce === 0 || nonce === focusedNonce) return false;
      focusedNonce = nonce;
      return true;
    },
    consumeReplaceFocus() {
      const nonce = untracked(replaceFocusNonce);
      if (nonce === 0 || nonce === focusedReplaceNonce) return false;
      focusedReplaceNonce = nonce;
      return true;
    },
    close() {
      open.set(false);
      inputFocused.set(false);
      focusedNonce = untracked(focusNonce);
      focusedReplaceNonce = untracked(replaceFocusNonce);
      resultsByPanel.clear();
    },
  };
}

function OptionToggle(props: {
  label: string;
  caption: string;
  testID: string;
  pressed: boolean;
  onChange: (value: boolean) => void;
}) {
  return <Toggle testID={props.testID} accessibilityLabel={props.label} pressed={props.pressed}
    onChange={({ pressed }) => props.onChange(pressed)}
    class="h-(--height-control) shrink-0 items-center justify-center rounded-(--radius-control) px-1.5 hover:bg-control-hover aria-pressed:bg-control-selected focus-visible:ring-2 ring-ring">
    <Text style={{
      fontFamily: monoFont(),
      fontSize: token("text-caption"),
      color: token(props.pressed ? "control-selected-foreground" : "muted-foreground"),
    }}>{props.caption}</Text>
  </Toggle>;
}

const editorFindTestIDs = {
  root: "editor-find-bar",
  input: "editor-find-input",
  count: "editor-find-count",
  previous: "editor-find-prev",
  next: "editor-find-next",
  close: "editor-find-close",
};

/** Floating Find & Replace overlay scoped to the active editor or searchable document preview pane. */
export function EditorFindBar(props: {
  state: EditorFindState;
  panelId?: string;
  editor: () => EditorRef | null;
  previewTarget?: () => PreviewFindTarget | null;
  selectedText?: () => string;
  readOnly: () => boolean;
  paneWidth: () => number;
}) {
  const find = props.state;
  const inputRef = signal<InputRef | null>(null);
  const replaceInputRef = signal<InputRef | null>(null);
  let lastSource: EditorRef | PreviewFindTarget | null = null;

  const activeSource = () => props.editor() ?? props.previewTarget?.() ?? null;
  const isPreviewMode = () => !props.editor() && !!props.previewTarget?.();

  effect(() => {
    const unregister = find.registerSelectionReader({
      readSync: () => (!props.previewTarget?.() ? (props.selectedText?.() ?? "") : ""),
      readAsync: () => {
        const ed = props.editor();
        if (ed) return ed.selectedText();
        const preview = props.previewTarget?.();
        if (preview?.selectedText) return preview.selectedText();
        return null;
      },
    });
    cleanup(() => {
      unregister();
      find.inputFocused.set(false);
    });
  });

  effect(() => {
    const current = activeSource();
    if (current !== lastSource) {
      lastSource = current;
      if (!props.previewTarget?.()) {
        if (props.panelId) find.activatePanel(props.panelId);
        else find.result.set({ count: 0, current: null });
      }
    }
  });

  // Focus the find input only when opening or explicitly invoking `openWith()`,
  // never when switching tabs or clicking another split pane while Find is open.
  effect(() => {
    const isOpen = find.open();
    find.focusNonce();
    const input = inputRef();
    if (!isOpen) return;
    if (input && untracked(activeSource) && find.consumeFocus()) {
      input.focus();
      queueMicrotask(() => {
        if (untracked(inputRef) === input && untracked(find.open)) {
          const len = untracked(find.query).length;
          if (len > 0) input.setSelection(0, len);
        }
      });
    }
  });

  effect(() => {
    const isOpen = find.open();
    const showingReplace = find.showReplace();
    find.replaceFocusNonce();
    const input = replaceInputRef();
    if (!isOpen || !showingReplace) return;
    if (input && untracked(props.editor) && find.consumeReplaceFocus()) {
      input.focus();
      queueMicrotask(() => {
        if (untracked(replaceInputRef) === input && untracked(find.open) && untracked(find.showReplace)) {
          const len = untracked(find.replacement).length;
          if (len > 0) input.setSelection(0, len);
        }
      });
    }
  });

  const closeAndReturnFocus = () => {
    find.close();
    props.editor()?.focus();
  };

  const countText = () => {
    if (!find.query()) return "";
    const r = find.result();
    if (r.count === 0) return "No matches";
    return r.current != null ? `${r.current + 1} / ${r.count}` : `${r.count}`;
  };

  const step = (direction: "findNext" | "findPrevious") => {
    const ed = props.editor();
    if (ed) {
      ed.run(direction);
      return;
    }
    props.previewTarget?.()?.step(direction === "findNext" ? 1 : -1);
  };

  return <If when={find.open() && !!activeSource()}>
    <FloatingFindBar
      paneWidth={props.paneWidth()}
      maxWidth={token("width-editor-find")}
      query={find.query()}
      placeholder={isPreviewMode() ? "Find in preview" : "Find in file"}
      accessibilityLabel={isPreviewMode() ? "Find in preview" : "Find in file"}
      countText={countText()}
      noMatches={!!find.query() && find.result().count === 0}
      canNavigate={find.result().count > 0}
      inputRef={(ref) => inputRef.set(ref)}
      testIDs={editorFindTestIDs}
      leading={!isPreviewMode()
        ? <IconButton icon={find.showReplace() ? "down" : "chevron"}
          label={find.showReplace() ? "Hide replace" : "Show replace"}
          testID="editor-find-toggle-replace"
          expanded={find.showReplace()}
          onPress={() => find.showReplace.update((v) => !v)} />
        : null}
      options={<>
        <OptionToggle label="Match case" caption="Aa" testID="editor-find-case"
          pressed={find.caseSensitive()} onChange={(v) => find.caseSensitive.set(v)} />
        <OptionToggle label="Whole word" caption="W" testID="editor-find-word"
          pressed={find.wholeWord()} onChange={(v) => find.wholeWord.set(v)} />
        <OptionToggle label="Regular expression" caption=".*" testID="editor-find-regex"
          pressed={find.regex()} onChange={(v) => find.regex.set(v)} />
      </>}
      extraRow={!isPreviewMode() && find.showReplace()
        ? <View class="flex-row items-center gap-1">
          <View class="w-(--height-control) shrink-0" />
          <Input ref={(ref) => replaceInputRef.set(ref)} testID="editor-replace-input"
            accessibilityLabel="Replace with" placeholder="Replace"
            value={find.replacement()} onChange={({ value }) => find.replacement.set(value)}
            onSubmit={() => { if (!props.readOnly()) props.editor()?.replace(find.replacement()); }}
            class="h-(--height-control) min-w-0 flex-1 rounded-(--radius-control) border border-border bg-search-field px-2 text-(length:--text-body) text-foreground"
            style={{ fontFamily: interfaceFont() }} />
          <Action testID="editor-replace-one" disabled={props.readOnly() || find.result().count === 0}
            onPress={() => props.editor()?.replace(find.replacement())}>Replace</Action>
          <Action testID="editor-replace-all" disabled={props.readOnly() || find.result().count === 0}
            onPress={() => { void props.editor()?.replaceAll(find.replacement()); }}>All</Action>
        </View>
        : null}
      onQuery={(value) => find.query.set(value)}
      onInputFocus={() => find.inputFocused.set(true)}
      onInputBlur={() => find.inputFocused.set(false)}
      onPrevious={() => step("findPrevious")}
      onNext={() => step("findNext")}
      onClose={closeAndReturnFocus} />
  </If>;
}
