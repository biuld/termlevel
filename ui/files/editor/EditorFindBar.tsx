import { effect, signal, Text, token, untracked, View, type InputRef, type Signal } from "nsh";
import { Input, Toggle, type EditorRef, type EditorSearch, type EditorSearchResult } from "nsh/base";
import { Action, DialogKeys, IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";

export interface EditorFindState {
  open: Signal<boolean>;
  focusNonce: Signal<number>;
  query: Signal<string>;
  replacement: Signal<string>;
  showReplace: Signal<boolean>;
  caseSensitive: Signal<boolean>;
  wholeWord: Signal<boolean>;
  regex: Signal<boolean>;
  result: Signal<EditorSearchResult>;
  search: () => EditorSearch | null;
  openWith(initial?: string): void;
  close(): void;
}

export function createEditorFind(): EditorFindState {
  const open = signal(false);
  const focusNonce = signal(0);
  const query = signal("");
  const replacement = signal("");
  const showReplace = signal(false);
  const caseSensitive = signal(false);
  const wholeWord = signal(false);
  const regex = signal(false);
  const result = signal<EditorSearchResult>({ count: 0, current: null });

  const search = (): EditorSearch | null => {
    if (!open() || !query()) return null;
    return {
      query: query(),
      caseSensitive: caseSensitive(),
      wholeWord: wholeWord(),
      regex: regex(),
    };
  };

  return {
    open, focusNonce, query, replacement, showReplace, caseSensitive, wholeWord, regex, result, search,
    openWith(initial?: string) {
      if (initial !== undefined && initial !== "") query.set(initial);
      open.set(true);
      focusNonce.update((n) => n + 1);
    },
    close() {
      open.set(false);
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

/** Inline Find & Replace bar docked above the editor status bar. */
export function EditorFindBar(props: {
  state: EditorFindState;
  editor: () => EditorRef | null;
  readOnly: () => boolean;
}) {
  const find = props.state;
  const inputRef = signal<InputRef | null>(null);
  let lastEditor: EditorRef | null = null;

  effect(() => {
    const current = props.editor();
    if (current !== lastEditor) {
      lastEditor = current;
      find.result.set({ count: 0, current: null });
    }
  });

  // Focus the find input only when opening or explicitly invoking `openWith()`,
  // never when switching tabs or clicking another split pane while Find is open.
  let focusedNonce = -1;
  effect(() => {
    const isOpen = find.open();
    const nonce = find.focusNonce();
    const input = inputRef();
    if (!isOpen) {
      focusedNonce = -1;
      return;
    }
    if (input && nonce !== focusedNonce && untracked(props.editor)) {
      focusedNonce = nonce;
      input.focus();
    }
  });

  const countText = () => {
    if (!find.query()) return "";
    const r = find.result();
    if (r.count === 0) return "No matches";
    return r.current != null ? `${r.current + 1} / ${r.count}` : `${r.count}`;
  };

  const step = (direction: "findNext" | "findPrevious") => {
    props.editor()?.run(direction);
  };

  return <If when={find.open() && !!props.editor()}>
    <View testID="editor-find-bar" role="search" class="shrink-0 gap-1.5 border-t border-border bg-editor-statusbar px-2 py-1.5">
      <DialogKeys dismiss={find.close} />
      <View class="flex-row items-center gap-1">
        <IconButton icon={find.showReplace() ? "down" : "chevron"}
          label={find.showReplace() ? "Hide replace" : "Show replace"}
          testID="editor-find-toggle-replace"
          onPress={() => find.showReplace.update((v) => !v)} />
        <Input ref={(ref) => inputRef.set(ref)} testID="editor-find-input"
          accessibilityLabel="Find in file" placeholder="Find"
          value={find.query()} onChange={({ value }) => find.query.set(value)}
          onSubmit={() => step("findNext")}
          class="h-(--height-control) min-w-0 flex-1 rounded-(--radius-control) border border-border bg-terminal-background px-2 text-(length:--text-body) text-foreground" />
        <OptionToggle label="Match case" caption="Aa" testID="editor-find-case"
          pressed={find.caseSensitive()} onChange={(v) => find.caseSensitive.set(v)} />
        <OptionToggle label="Whole word" caption="W" testID="editor-find-word"
          pressed={find.wholeWord()} onChange={(v) => find.wholeWord.set(v)} />
        <OptionToggle label="Regular expression" caption=".*" testID="editor-find-regex"
          pressed={find.regex()} onChange={(v) => find.regex.set(v)} />
        <If when={!!countText()}>
          <Text testID="editor-find-count" class="shrink-0 px-1.5 tabular-nums"
            style={{
              fontFamily: monoFont(),
              fontSize: token("text-caption"),
              color: token(find.result().count === 0 ? "destructive" : "muted-foreground"),
            }}>{countText()}</Text>
        </If>
        <IconButton icon="up" label="Previous match" testID="editor-find-prev"
          disabled={find.result().count === 0} onPress={() => step("findPrevious")} />
        <IconButton icon="down" label="Next match" testID="editor-find-next"
          disabled={find.result().count === 0} onPress={() => step("findNext")} />
        <IconButton icon="close" label="Close find" testID="editor-find-close" onPress={find.close} />
      </View>
      <If when={find.showReplace()}>
        <View class="flex-row items-center gap-1">
          <View class="w-(--height-control) shrink-0" />
          <Input testID="editor-replace-input"
            accessibilityLabel="Replace with" placeholder="Replace"
            value={find.replacement()} onChange={({ value }) => find.replacement.set(value)}
            onSubmit={() => { if (!props.readOnly()) props.editor()?.replace(find.replacement()); }}
            class="h-(--height-control) min-w-0 flex-1 rounded-(--radius-control) border border-border bg-terminal-background px-2 text-(length:--text-body) text-foreground" />
          <Action testID="editor-replace-one" disabled={props.readOnly() || find.result().count === 0}
            onPress={() => props.editor()?.replace(find.replacement())}>Replace</Action>
          <Action testID="editor-replace-all" disabled={props.readOnly() || find.result().count === 0}
            onPress={() => { void props.editor()?.replaceAll(find.replacement()); }}>All</Action>
        </View>
      </If>
    </View>
  </If>;
}
