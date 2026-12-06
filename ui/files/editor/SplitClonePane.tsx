import { computed, effect, token, View } from "nsh";
import { Editor } from "nsh/base";
import { splitHostKey } from "../../hosts";
import { monoFont } from "../../shared/fonts";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";
import type { BufferStore } from "./buffer-store";
import type { EditorDisplayPrefs } from "./MountedEditor";

/**
 * Synchronized read-only secondary split view (`\0clone\0<path>`) of an open
 * file buffer so users can inspect two regions of the same file side by side
 * with independent scroll positions while editing in the primary pane.
 */
export function SplitClonePane(props: {
  sourcePath: string;
  visible: () => boolean;
  buffers: BufferStore;
  editorPrefs?: EditorDisplayPrefs;
}) {
  const { raw: rawPath } = splitHostKey(props.sourcePath);
  const entry = computed(() => props.buffers.entry(props.sourcePath));
  const editorFontSize = () => props.editorPrefs?.fontSize?.() ?? token("text-body");

  effect(() => {
    if (props.visible()) entry()?.ensureLoaded();
  });

  return <View testID="split-clone-pane" class="h-full min-h-0 flex-col bg-terminal-background">
    <View class="h-7 shrink-0 flex-row items-center gap-2 border-b border-border px-2.5">
      <MaterialFileIcon path={rawPath} size={14} />
      <Type role="caption" family="mono" tone="muted-foreground" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">
        {rawPath}
      </Type>
      <Type role="caption" tone="subtle-foreground" class="shrink-0">Read-only split</Type>
    </View>
    <If when={!entry() || !entry()!.isLoaded() || entry()!.loading()}>
      <View class="flex-1 items-center justify-center">
        <Type role="body" tone="muted-foreground">Loading split view…</Type>
      </View>
    </If>
    <If when={!!entry() && entry()!.isLoaded() && !entry()!.loading() && !!entry()!.fileNote()}>
      <View class="flex-1 items-center justify-center px-6">
        <Type role="body" tone="muted-foreground" class="text-center">{entry()!.fileNote()}</Type>
      </View>
    </If>
    <If when={!!entry() && entry()!.isLoaded() && !entry()!.loading() && !entry()!.fileNote()}>
      <Editor testID="split-clone-editor"
        class="min-h-0 flex-1"
        value={entry()!.text()}
        language={rawPath}
        readOnly={true}
        autoFocus={false}
        fontFamily={monoFont()}
        fontSize={editorFontSize()}
        lineHeight={editorFontSize() + 8}
        softWrap={props.editorPrefs?.softWrap() ?? false}
        tabSize={props.editorPrefs?.tabSize() ?? null}
        hardTabs={props.editorPrefs?.hardTabs?.() ?? null}
        rulers={props.editorPrefs?.rulers?.()}
        indentGuides={props.editorPrefs?.indentGuides?.() ?? true}
        showWhitespaces={props.editorPrefs?.showWhitespaces() ?? false} />
    </If>
  </View>;
}
