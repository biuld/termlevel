import { computed, signal, token, View } from "nsh";
import { Button, DiffView, type DiffLayout, type DiffViewRef } from "nsh/base";
import { Action, AppDialog, DialogActions, IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { pathBasename } from "../../shared/format";
import { Type } from "../../shared/type";

/**
 * Modal diff dialog comparing the system Clipboard text against the active editor
 * buffer (or primary selection). Works across local, remote, and non-Git files.
 */
export function ClipboardCompareDialog(props: {
  open: boolean;
  path: string;
  selectionOnly: boolean;
  loading: boolean;
  error: string;
  clipboardText: string | null;
  editorText: string;
  onClose: () => void;
}) {
  const layout = signal<DiffLayout>("split");
  const expandAll = signal(false);
  let diffRef: DiffViewRef | null = null;
  const stats = computed(() => {
    if (!props.open || props.loading || props.error || props.clipboardText === null) return null;
    return DiffView.stats(props.clipboardText, props.editorText);
  });
  const identical = computed(() =>
    !props.loading && !props.error && props.clipboardText !== null && props.clipboardText === props.editorText,
  );
  const name = () => pathBasename(props.path, props.path);

  return <AppDialog open={props.open} label="Compare with clipboard"
    title={props.selectionOnly ? `Compare selection in ${name()} with clipboard` : `Compare ${name()} with clipboard`}
    frame="w-[860px] max-w-[94%]"
    dismiss={props.onClose}>
    <View class="flex-row items-center justify-between gap-2">
      <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1" lines={1}>
        {props.selectionOnly
          ? "Clipboard (−) compared with current editor selection (+)"
          : "Clipboard (−) compared with current editor buffer (+)"}
      </Type>
      <If when={!!stats() && (stats()!.added > 0 || stats()!.deleted > 0)}>
        <View testID="clipboard-compare-stats" class="shrink-0 flex-row items-center gap-1.5">
          <If when={stats()!.added > 0}>
            <Type role="caption" family="mono" tone="git-added" class="tabular-nums">{`+${stats()!.added}`}</Type>
          </If>
          <If when={stats()!.deleted > 0}>
            <Type role="caption" family="mono" tone="git-deleted" class="tabular-nums">{`−${stats()!.deleted}`}</Type>
          </If>
        </View>
      </If>
      <IconButton compact icon="up" label="Previous change" testID="clipboard-compare-prev"
        disabled={identical() || props.loading}
        onPress={() => { void diffRef?.previousHunk(); }} />
      <IconButton compact icon="down" label="Next change" testID="clipboard-compare-next"
        disabled={identical() || props.loading}
        onPress={() => { void diffRef?.nextHunk(); }} />
      <IconButton compact icon={expandAll() ? "restore" : "maximize"}
        label={expandAll() ? "Collapse unchanged lines" : "Expand all lines"}
        selected={expandAll()}
        disabled={identical() || props.loading}
        onPress={() => {
          const next = !expandAll();
          expandAll.set(next);
          if (next) diffRef?.expandAll();
          else diffRef?.collapseAll();
        }} />
      <View class="flex-row rounded-(--radius-tab) bg-chrome p-0.5">
        <Each of={["split", "unified"] as const}>{(mode) =>
          <Button testID={`clipboard-compare-layout-${mode()}`} selected={layout() === mode()} onPress={() => layout.set(mode())}
            class="h-5 items-center justify-center rounded-(--radius-control) px-2"
            classList={{ "bg-sidebar": layout() === mode() }}>
            <Type role="caption" tone={layout() === mode() ? "foreground" : "muted-foreground"}>
              {mode() === "split" ? "Side by side" : "Unified"}
            </Type>
          </Button>
        }</Each>
      </View>
    </View>
    <View testID="clipboard-compare-body" class="h-[440px] overflow-hidden rounded-(--radius-control) border border-border bg-terminal-background">
      <If when={props.loading}>
        <View class="flex-1 items-center justify-center">
          <Type role="body" tone="muted-foreground">Reading clipboard…</Type>
        </View>
      </If>
      <If when={!props.loading && !!props.error}>
        <View class="flex-1 items-center justify-center px-6">
          <Type role="body" tone="muted-foreground" class="text-center">{props.error}</Type>
        </View>
      </If>
      <If when={identical()}>
        <View class="flex-1 items-center justify-center px-6">
          <Type role="body" tone="muted-foreground" class="text-center">
            Clipboard content is identical to {props.selectionOnly ? "the current selection" : "this file"}.
          </Type>
        </View>
      </If>
      <If when={!props.loading && !props.error && props.clipboardText !== null && !identical()}>
        <Each of={[layout()]} key={(v) => v}>{() =>
          <DiffView testID="clipboard-compare-diff"
            ref={(node) => { diffRef = node; }}
            oldValue={props.clipboardText!}
            newValue={props.editorText}
            language={props.path}
            layout={layout()}
            expandAll={expandAll()}
            softWrap
            contextLines={3}
            fontFamily={monoFont()}
            fontSize={token("text-body")}
            lineHeight={token("leading-body") + 4}
            class="min-h-0 flex-1" />
        }</Each>
      </If>
    </View>
    <DialogActions>
      <Action primary testID="clipboard-compare-close" onPress={props.onClose}>Close</Action>
    </DialogActions>
  </AppDialog>;
}
