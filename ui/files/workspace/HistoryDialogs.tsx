import { token, View } from "nsh";
import { Checkbox, Input } from "nsh/base";
import { Action, AppDialog, DialogActions } from "../../shared/controls";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { HistoryActions } from "../../git/HistoryPanel/actions";
import type { HistoryState } from "../../git/HistoryPanel/state";

/** Shared Git History modal dialogs (branch create/delete and worktree add/remove). */
export function HistoryDialogs(props: { state: HistoryState; actions: HistoryActions }) {
  const {
    branchDialog, deleteDialog, worktreeDialog, removeDialog,
    newBranchName, newBranchCheckout, newWorktreePath, newWorktreeBranch,
    removeTarget, deleteTarget, startLabel, opError, busy,
  } = props.state;
  const { createBranch, deleteBranch, createWorktree, removeWorktree } = props.actions;

  return <>
    <AppDialog open={branchDialog()} label="New branch" title="New branch" frame="w-[380px]"
      dismiss={() => branchDialog.set(false)} closeLabel="Cancel new branch">
      <Type role="caption">{`Created from ${startLabel()}.`}</Type>
      <Input testID="history-new-branch-name" value={newBranchName()}
        onChange={({ value }) => newBranchName.set(value)} placeholder="Branch name"
        accessibilityLabel="Branch name" autoFocus
        class="h-(--height-input) rounded-(--radius-control) border border-sidebar-border bg-sidebar px-3 text-(length:--text-body)" />
      <Checkbox testID="history-new-branch-checkout" checked={newBranchCheckout()}
        onChange={({ checked }) => newBranchCheckout.set(checked)}
        accessibilityLabel="Checkout the new branch"
        class="flex-row items-center gap-2"
        indicatorClass="h-4 w-4 items-center justify-center rounded border border-sidebar-border checked:bg-primary"
        indicator={<If when={newBranchCheckout()}><Icon name="check" size={10} color={token("primary-foreground")} /></If>}>
        <Type role="body">Checkout after creating</Type>
      </Checkbox>
      <If when={!!opError()}><Type role="caption" tone="foreground">{opError()}</Type></If>
      <DialogActions>
        <Action onPress={() => branchDialog.set(false)}>Cancel</Action>
        <Action primary testID="history-create-branch" onPress={createBranch}>{busy() ? "Creating…" : "Create branch"}</Action>
      </DialogActions>
    </AppDialog>

    <AppDialog open={deleteDialog()} label="Delete branch" role="alertdialog"
      title={`Delete ${deleteTarget()}?`}
      description="Git refuses a branch that is not merged. The remote branch is not deleted."
      frame="w-[400px]" dismiss={() => deleteDialog.set(false)}>
      <If when={!!opError()}><Type role="caption" tone="foreground">{opError()}</Type></If>
      <DialogActions>
        <Action onPress={() => deleteDialog.set(false)}>Cancel</Action>
        <Action destructive testID="history-delete-branch-confirm" onPress={deleteBranch}>{busy() ? "Deleting…" : "Delete"}</Action>
      </DialogActions>
    </AppDialog>

    <AppDialog open={worktreeDialog()} label="New worktree" title="New worktree" frame="w-[440px]"
      dismiss={() => worktreeDialog.set(false)} closeLabel="Cancel new worktree">
      <Type role="caption">{`Creates a worktree for ${newWorktreeBranch()}.`}</Type>
      <Input testID="history-new-worktree-path" value={newWorktreePath()}
        onChange={({ value }) => newWorktreePath.set(value)} placeholder="Folder"
        accessibilityLabel="Worktree folder" autoFocus
        class="h-(--height-input) rounded-(--radius-control) border border-sidebar-border bg-sidebar px-3 text-(length:--text-body)" />
      <If when={!!opError()}><Type role="caption" tone="foreground">{opError()}</Type></If>
      <DialogActions>
        <Action onPress={() => worktreeDialog.set(false)}>Cancel</Action>
        <Action primary testID="history-create-worktree" onPress={createWorktree}>{busy() ? "Creating…" : "Create worktree"}</Action>
      </DialogActions>
    </AppDialog>

    <AppDialog open={removeDialog()} label="Remove worktree" role="alertdialog"
      title="Remove this worktree?" description="Git refuses when the worktree has uncommitted changes. Its folder is removed, not the branch. Close any group using this folder first."
      frame="w-[420px]" dismiss={() => removeDialog.set(false)}>
      <Type role="body" family="mono" tone="muted-foreground" lines={2}>{removeTarget()}</Type>
      <If when={!!opError()}><Type role="caption" tone="foreground">{opError()}</Type></If>
      <DialogActions>
        <Action onPress={() => removeDialog.set(false)}>Cancel</Action>
        <Action destructive testID="history-remove-worktree" onPress={removeWorktree}>{busy() ? "Removing…" : "Remove"}</Action>
      </DialogActions>
    </AppDialog>
  </>;
}
