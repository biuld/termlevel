import { token } from "nsh";
import { Checkbox, Input } from "nsh/base";
import { Action, AppDialog, DialogActions } from "../../../shared/controls";
import { Icon } from "../../../shared/icons";
import { Type } from "../../../shared/type";
import type { HistoryActions, HistoryState } from "../../../git/HistoryPanel";

/** Shared Git History modal dialogs (branch create/rename/delete, tag creation, smart checkout, and worktree creation). */
export function HistoryDialogs(props: { state: HistoryState; actions: HistoryActions }) {
  const {
    branchDialog, deleteDialog, deleteForce, renameDialog, renameTarget, renameBranchName,
    tagDialog, newTagName, newTagTarget, newTagMessage, smartCheckoutTarget,
    worktreeDialog, newBranchName, newBranchCheckout, newWorktreePath, newWorktreeBranch,
    deleteTarget, startLabel, status, scopeLabel, opError, busy,
  } = props.state;
  const {
    createBranch, renameBranch, deleteBranch, createTag, confirmSmartCheckout, createWorktree,
  } = props.actions;

  const tagTargetLabel = () => {
    const t = newTagTarget().trim();
    if (t) return /^[0-9a-f]{7,64}$/i.test(t) ? t.slice(0, 7) : t;
    return status()?.branch ?? scopeLabel() ?? "HEAD";
  };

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

    <AppDialog testID="history-rename-dialog" open={renameDialog()} label="Rename branch"
      title={`Rename ${renameTarget()}`} frame="w-[380px]"
      dismiss={() => renameDialog.set(false)} closeLabel="Cancel rename branch">
      <Input testID="history-rename-branch-name" value={renameBranchName()}
        onChange={({ value }) => renameBranchName.set(value)} placeholder="New branch name"
        accessibilityLabel="New branch name" autoFocus
        class="h-(--height-input) rounded-(--radius-control) border border-sidebar-border bg-sidebar px-3 text-(length:--text-body)" />
      <If when={!!opError()}><Type role="caption" tone="foreground">{opError()}</Type></If>
      <DialogActions>
        <Action onPress={() => renameDialog.set(false)}>Cancel</Action>
        <Action primary testID="history-rename-branch-confirm" onPress={renameBranch}>{busy() ? "Renaming…" : "Rename"}</Action>
      </DialogActions>
    </AppDialog>

    <AppDialog open={deleteDialog()} label="Delete branch" role="alertdialog"
      title={`Delete ${deleteTarget()}?`}
      description="By default Git refuses an unmerged branch. The remote branch is not deleted."
      frame="w-[400px]" dismiss={() => deleteDialog.set(false)}>
      <Checkbox testID="history-delete-branch-force" checked={deleteForce()}
        onChange={({ checked }) => deleteForce.set(checked)}
        accessibilityLabel="Force delete unmerged branch"
        class="flex-row items-center gap-2"
        indicatorClass="h-4 w-4 items-center justify-center rounded border border-sidebar-border checked:bg-destructive"
        indicator={<If when={deleteForce()}><Icon name="check" size={10} color={token("destructive-foreground")} /></If>}>
        <Type role="body">Force delete even if not merged (-D)</Type>
      </Checkbox>
      <If when={!!opError()}><Type role="caption" tone="foreground">{opError()}</Type></If>
      <DialogActions>
        <Action onPress={() => deleteDialog.set(false)}>Cancel</Action>
        <Action destructive testID="history-delete-branch-confirm" onPress={deleteBranch}>{busy() ? "Deleting…" : "Delete"}</Action>
      </DialogActions>
    </AppDialog>

    <AppDialog testID="history-tag-dialog" open={tagDialog()} label="New tag" title="New tag" frame="w-[380px]"
      dismiss={() => tagDialog.set(false)} closeLabel="Cancel new tag">
      <Type role="caption">{`Tagged at ${tagTargetLabel()}.`}</Type>
      <Input testID="history-new-tag-name" value={newTagName()}
        onChange={({ value }) => newTagName.set(value)} placeholder="Tag name (e.g. v1.0.0)"
        accessibilityLabel="Tag name" autoFocus
        class="h-(--height-input) rounded-(--radius-control) border border-sidebar-border bg-sidebar px-3 text-(length:--text-body)" />
      <Input testID="history-new-tag-message" value={newTagMessage()}
        onChange={({ value }) => newTagMessage.set(value)} placeholder="Annotation message (optional)"
        accessibilityLabel="Annotation message"
        class="h-(--height-input) rounded-(--radius-control) border border-sidebar-border bg-sidebar px-3 text-(length:--text-body)" />
      <If when={!!opError()}><Type role="caption" tone="foreground">{opError()}</Type></If>
      <DialogActions>
        <Action onPress={() => tagDialog.set(false)}>Cancel</Action>
        <Action primary testID="history-create-tag" onPress={createTag}>{busy() ? "Creating…" : "Create tag"}</Action>
      </DialogActions>
    </AppDialog>

    <AppDialog testID="history-smart-checkout-dialog" open={smartCheckoutTarget() !== null}
      label="Smart checkout" role="alertdialog"
      title={`Smart Checkout ${smartCheckoutTarget() ?? ""}?`}
      description="Your local changes would be overwritten by checkout. Smart Checkout stashes your changes, switches branches, and reapplies them."
      frame="w-[400px]" dismiss={() => { if (!busy()) { opError.set(""); smartCheckoutTarget.set(null); } }}>
      <If when={!!opError()}><Type role="caption" tone="foreground">{opError()}</Type></If>
      <DialogActions>
        <Action onPress={() => { opError.set(""); smartCheckoutTarget.set(null); }}>Cancel</Action>
        <Action primary testID="history-smart-checkout-confirm" onPress={confirmSmartCheckout}>
          {busy() ? "Switching…" : "Stash & Checkout"}
        </Action>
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
  </>;
}
