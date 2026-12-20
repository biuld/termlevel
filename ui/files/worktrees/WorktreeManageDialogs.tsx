import { Input } from "nsh/base";
import { Action, AppDialog, DialogActions } from "../../shared/controls";
import { Type } from "../../shared/type";

/** Modal dialogs for creating or removing a worktree from the Editor worktree switcher. */
export function WorktreeManageDialogs(props: {
  createOpen: () => boolean;
  removeOpen: () => boolean;
  newPath: () => string;
  newBranch: () => string;
  removeTarget: () => string;
  removeGroupHint: () => string;
  error: () => string;
  busy: () => boolean;
  onNewPath: (value: string) => void;
  onNewBranch: (value: string) => void;
  onCloseCreate: () => void;
  onCloseRemove: () => void;
  onCreate: () => void;
  onRemove: () => void;
}) {
  return <>
    <AppDialog open={props.createOpen()} label="New worktree" title="New worktree" frame="w-[440px]"
      dismiss={props.onCloseCreate} closeLabel="Cancel new worktree">
      <Type role="caption" tone="muted-foreground">Branch name (existing local branch not checked out in another worktree)</Type>
      <Input testID="worktree-new-branch" value={props.newBranch()}
        onChange={({ value }) => props.onNewBranch(value)} placeholder="Branch name"
        accessibilityLabel="Worktree branch" autoFocus
        class="h-(--height-input) rounded-(--radius-control) border border-sidebar-border bg-sidebar px-3 text-(length:--text-body)" />
      <Type role="caption" tone="muted-foreground">Folder</Type>
      <Input testID="worktree-new-path" value={props.newPath()}
        onChange={({ value }) => props.onNewPath(value)} placeholder="Folder"
        accessibilityLabel="Worktree folder"
        class="h-(--height-input) rounded-(--radius-control) border border-sidebar-border bg-sidebar px-3 text-(length:--text-body)" />
      <If when={!!props.error()}><Type role="caption" tone="destructive">{props.error()}</Type></If>
      <DialogActions>
        <Action onPress={props.onCloseCreate}>Cancel</Action>
        <Action primary testID="worktree-create-confirm" disabled={props.busy()} onPress={props.onCreate}>
          {props.busy() ? "Creating…" : "Create worktree"}
        </Action>
      </DialogActions>
    </AppDialog>

    <AppDialog open={props.removeOpen()} label="Remove worktree" role="alertdialog"
      title="Remove this worktree?"
      description="Git refuses when the worktree has uncommitted changes. Its folder is removed, not the branch."
      frame="w-[420px]" dismiss={props.onCloseRemove}>
      <Type role="body" family="mono" tone="muted-foreground" lines={2}>{props.removeTarget()}</Type>
      <If when={!!props.removeGroupHint()}>
        <Type role="caption" tone="git-modified">{props.removeGroupHint()}</Type>
      </If>
      <If when={!!props.error()}><Type role="caption" tone="destructive">{props.error()}</Type></If>
      <DialogActions>
        <Action onPress={props.onCloseRemove}>Cancel</Action>
        <Action destructive testID="worktree-remove-confirm" disabled={props.busy()} onPress={props.onRemove}>
          {props.busy() ? "Removing…" : "Remove"}
        </Action>
      </DialogActions>
    </AppDialog>
  </>;
}
