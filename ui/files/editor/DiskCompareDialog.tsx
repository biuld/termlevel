import { computed, signal, token, View } from "nsh";
import { Button, DiffView, type DiffLayout } from "nsh/base";
import { Action, AppDialog, DialogActions } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { pathBasename } from "../../shared/format";
import { Type } from "../../shared/type";
import { buildUnifiedDiff } from "./disk-diff";

/**
 * Modal diff dialog comparing the current on-disk file against the unsaved in-memory buffer.
 * Works for local, remote SSH, and non-Git files alike.
 */
export function DiskCompareDialog(props: {
  open: boolean;
  path: string;
  loading: boolean;
  error: string;
  diskText: string | null;
  localText: string;
  saving: boolean;
  onReload: () => void;
  onOverwrite: () => void;
  onClose: () => void;
}) {
  const layout = signal<DiffLayout>("split");
  const patch = computed(() => {
    if (!props.open || props.loading || props.error || props.diskText === null) return "";
    return buildUnifiedDiff(props.path, props.diskText, props.localText);
  });
  const stats = computed(() => {
    if (!props.open || props.loading || props.error || props.diskText === null) return null;
    return DiffView.stats(props.diskText, props.localText);
  });

  const name = () => pathBasename(props.path, props.path);

  return <AppDialog open={props.open} label="Compare with disk"
    title={`Compare ${name()} with disk`}
    frame="w-[820px] max-w-[92%]"
    dismiss={props.onClose}>
    <View class="flex-row items-center justify-between gap-2">
      <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1" lines={1}>
        Disk version (−) compared with your unsaved edits (+)
      </Type>
      <If when={!!stats() && (stats()!.added > 0 || stats()!.deleted > 0)}>
        <View testID="disk-compare-stats" class="shrink-0 flex-row items-center gap-1.5">
          <If when={stats()!.added > 0}>
            <Type role="caption" family="mono" tone="git-added" class="tabular-nums">{`+${stats()!.added}`}</Type>
          </If>
          <If when={stats()!.deleted > 0}>
            <Type role="caption" family="mono" tone="git-deleted" class="tabular-nums">{`−${stats()!.deleted}`}</Type>
          </If>
        </View>
      </If>
      <View class="flex-row rounded-(--radius-tab) bg-chrome p-0.5">
        <Each of={["split", "unified"] as const}>{(mode) =>
          <Button testID={`disk-compare-layout-${mode()}`} selected={layout() === mode()} onPress={() => layout.set(mode())}
            class="h-5 items-center justify-center rounded-(--radius-control) px-2"
            classList={{ "bg-sidebar": layout() === mode() }}>
            <Type role="caption" tone={layout() === mode() ? "foreground" : "muted-foreground"}>
              {mode() === "split" ? "Side by side" : "Unified"}
            </Type>
          </Button>
        }</Each>
      </View>
    </View>
    <View testID="disk-compare-body" class="h-[400px] overflow-hidden rounded-(--radius-control) border border-border bg-terminal-background">
      <If when={props.loading}>
        <View class="flex-1 items-center justify-center">
          <Type role="body" tone="muted-foreground">Reading disk version…</Type>
        </View>
      </If>
      <If when={!props.loading && !!props.error}>
        <View class="flex-1 items-center justify-center px-6">
          <Type role="body" tone="muted-foreground" class="text-center">{props.error}</Type>
        </View>
      </If>
      <If when={!props.loading && !props.error && props.diskText !== null && !patch()}>
        <View class="flex-1 items-center justify-center px-6">
          <Type role="body" tone="muted-foreground" class="text-center">
            The disk file content matches your unsaved buffer.
          </Type>
        </View>
      </If>
      <If when={!props.loading && !props.error && !!patch()}>
        <Each of={[layout()]} key={(v) => v}>{() =>
          <DiffView testID="disk-compare-diff"
            patch={patch()}
            layout={layout()}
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
      <Action onPress={props.onClose}>Close</Action>
      <Action testID="disk-compare-reload" disabled={props.saving} onPress={props.onReload}>
        Reload from disk
      </Action>
      <Action testID="disk-compare-overwrite" primary disabled={props.saving} onPress={props.onOverwrite}>
        Overwrite disk
      </Action>
    </DialogActions>
  </AppDialog>;
}
