import { View } from "nsh";
import { Action, AppDialog, DialogActions } from "../../../shared/controls";
import { Type } from "../../../shared/type";

export interface DiscardConfirmTarget {
  paths: string[];
  trackedCount: number;
  untrackedCount: number;
}

/** Confirmation alert dialog before rolling back working-tree changes or deleting untracked files. */
export function DiscardDialog(props: {
  target: () => DiscardConfirmTarget | null;
  busy: () => boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const current = () => props.target();
  const title = () => {
    const t = current();
    if (!t) return "Rollback Changes";
    if (t.trackedCount === 0 && t.untrackedCount > 0) {
      return t.untrackedCount === 1 ? "Delete Untracked File" : `Delete ${t.untrackedCount} Untracked Files`;
    }
    return t.paths.length === 1 ? "Rollback File Changes" : `Rollback ${t.paths.length} Changed Paths`;
  };
  const description = () => {
    const t = current();
    if (!t) return "";
    if (t.trackedCount > 0 && t.untrackedCount > 0) {
      return `Revert ${t.trackedCount} tracked ${t.trackedCount === 1 ? "file" : "files"} to HEAD and permanently delete ${t.untrackedCount} untracked ${t.untrackedCount === 1 ? "file" : "files"}. This cannot be undone.`;
    }
    if (t.untrackedCount > 0) {
      return `Permanently delete ${t.untrackedCount} untracked ${t.untrackedCount === 1 ? "file" : "files"} from disk. This cannot be undone.`;
    }
    return `Discard staged and unstaged modifications in ${t.trackedCount} ${t.trackedCount === 1 ? "file" : "files"} back to HEAD. This cannot be undone.`;
  };

  return <AppDialog
    testID="git-discard-dialog"
    role="alertdialog"
    open={current() !== null}
    label="Confirm Git rollback"
    title={title()}
    description={description()}
    frame="w-[380px]"
    dismiss={() => { if (!props.busy()) props.onCancel(); }}
  >
    <If when={!!current() && current()!.paths.length > 0}>
      <View class="gap-1 rounded-(--radius-control) border border-border bg-sidebar px-2.5 py-2">
        <Each of={current()?.paths.slice(0, 5) ?? []}>{(p) =>
          <Type role="caption" family="mono" tone="foreground" lines={1} overflow="ellipsis-middle">
            {p()}
          </Type>
        }</Each>
        <If when={(current()?.paths.length ?? 0) > 5}>
          <Type role="caption" tone="muted-foreground">
            {`+${(current()?.paths.length ?? 0) - 5} more`}
          </Type>
        </If>
      </View>
    </If>
    <DialogActions>
      <Action testID="git-discard-cancel" disabled={props.busy()} onPress={props.onCancel}>
        Cancel
      </Action>
      <Action testID="git-discard-confirm" destructive disabled={props.busy()} onPress={props.onConfirm}>
        {props.busy() ? "Rolling back…" : "Rollback"}
      </Action>
    </DialogActions>
  </AppDialog>;
}
