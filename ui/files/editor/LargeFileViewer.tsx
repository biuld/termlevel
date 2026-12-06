import { cleanup, effect, signal, token, untracked, View } from "nsh";
import { Editor, type EditorRef } from "nsh/base";
import { splitHostKey } from "../../hosts";
import { Action, IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { errorMessage } from "../../shared/format";
import { Type } from "../../shared/type";
import type { FileRangeText } from "../types";
import type { EditorFindState } from "./EditorFindBar";

const CHUNK_BYTES = 128 * 1024;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

/**
 * Read-only paginated chunk viewer for files larger than the 2 MiB editing cap,
 * backed by `FilesService.ReadRange` / `ReadRangeAbsolute`, with in-chunk Find
 * (`⌘F`) and percentage/tail offset jumps.
 */
export function LargeFileViewer(props: {
  id: string;
  totalBytes: number;
  readRange: (offset: number, maxBytes: number) => Promise<FileRangeText>;
  isActive?: () => boolean;
  find?: EditorFindState;
  onEditorRef?: (ref: EditorRef | null) => void;
  fontSize?: number | null;
  softWrap?: boolean;
  tabSize?: number | null;
  showWhitespaces?: boolean;
  openWith?: () => void;
}) {
  const chunk = signal<FileRangeText | null>(null);
  const offset = signal(0);
  const loading = signal(true);
  const error = signal("");
  let gen = 0;
  let alive = true;
  cleanup(() => {
    alive = false;
    gen++;
    props.onEditorRef?.(null);
  });

  effect(() => {
    const start = offset();
    const tokenId = ++gen;
    untracked(() => {
      loading.set(true);
      error.set("");
    });
    void props.readRange(start, CHUNK_BYTES).then((next) => {
      if (!alive || tokenId !== gen) return;
      chunk.set(next);
    }).catch((err) => {
      if (!alive || tokenId !== gen) return;
      error.set(errorMessage(err, "Could not read file range."));
    }).finally(() => {
      if (alive && tokenId === gen) loading.set(false);
    });
  });

  const total = () => chunk()?.totalBytes ?? props.totalBytes;
  const currentStart = () => chunk()?.offset ?? offset();
  const currentEnd = () => chunk()?.nextOffset ?? currentStart();
  const percent = () => total() > 0 ? Math.min(100, Math.round((currentEnd() / total()) * 100)) : 100;
  const canPrev = () => !loading() && currentStart() > 0;
  const canNext = () => !loading() && !!chunk() && !chunk()!.eof && currentEnd() < total();

  const jumpToPercent = (pct: number) => {
    const size = total();
    const target = pct <= 0 ? 0 : pct >= 100 ? Math.max(0, size - CHUNK_BYTES) : Math.floor((size * pct) / 100);
    if (target !== currentStart()) offset.set(target);
  };
  const jumpStart = () => jumpToPercent(0);
  const jumpPrev = () => { offset.set(Math.max(0, currentStart() - CHUNK_BYTES)); };
  const jumpNext = () => { if (canNext()) offset.set(currentEnd()); };
  const jumpEnd = () => jumpToPercent(100);

  const editorFontSize = () => props.fontSize ?? token("text-body");

  return <View testID="large-file-viewer" class="min-h-0 flex-1 flex-col bg-terminal-background">
    <View class="h-8 shrink-0 flex-row items-center gap-2 border-b border-border bg-editor-tab-bar px-3">
      <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1 tabular-nums" lines={1} overflow="ellipsis">
        {`Large file (read-only) · ${formatBytes(currentStart())} – ${formatBytes(currentEnd())} of ${formatBytes(total())} (${percent()}%)`}
      </Type>
      <View class="shrink-0 flex-row items-center gap-1">
        <Action testID="large-file-start" disabled={!canPrev()} onPress={jumpStart}>Start</Action>
        <Action testID="large-file-50" disabled={loading() || total() <= CHUNK_BYTES} onPress={() => jumpToPercent(50)}>50%</Action>
        <IconButton icon="chevronLeft" label="Previous chunk" testID="large-file-prev" disabled={!canPrev()} onPress={jumpPrev} />
        <IconButton icon="chevron" label="Next chunk" testID="large-file-next" disabled={!canNext()} onPress={jumpNext} />
        <Action testID="large-file-end" disabled={!canNext()} onPress={jumpEnd}>Tail</Action>
        <If when={!!props.openWith}>
          <Action testID="large-file-open-with" onPress={() => props.openWith?.()}>Open with default app</Action>
        </If>
      </View>
    </View>
    <If when={!!error()}>
      <View class="flex-1 items-center justify-center gap-2 px-6">
        <Type role="body" tone="muted-foreground" class="text-center">{error()}</Type>
      </View>
    </If>
    <If when={!error() && loading() && !chunk()}>
      <View class="flex-1 items-center justify-center">
        <Type role="body" tone="muted-foreground">Loading chunk…</Type>
      </View>
    </If>
    <If when={!error() && !!chunk()?.binary}>
      <View class="flex-1 items-center justify-center gap-2 px-6">
        <Type role="body" tone="muted-foreground" class="text-center">
          This file is binary and cannot be previewed as text.
        </Type>
        <If when={!!props.openWith}>
          <Action onPress={() => props.openWith?.()}>Open with default app</Action>
        </If>
      </View>
    </If>
    <If when={!error() && !!chunk() && !chunk()!.binary}>
      <Editor testID="large-file-editor"
        ref={(ref) => props.onEditorRef?.(ref)}
        class="min-h-0 flex-1"
        value={chunk()!.text}
        language={splitHostKey(props.id).raw}
        readOnly={true}
        autoFocus={false}
        softWrap={props.softWrap ?? true}
        tabSize={props.tabSize ?? null}
        showWhitespaces={props.showWhitespaces ?? false}
        search={props.find ? props.find.search() : null}
        onSearchChange={props.find ? ({ result }) => props.find!.setResultFor(props.id, result, props.isActive?.() ?? true) : undefined}
        fontFamily={monoFont()}
        fontSize={editorFontSize()}
        lineHeight={editorFontSize() + 8} />
    </If>
  </View>;
}
