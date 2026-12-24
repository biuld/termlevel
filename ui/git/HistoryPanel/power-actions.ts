import { batch } from "nsh";
import { errorMessage } from "./common";
import type { HistoryData } from "./data";
import type { HistoryState } from "./state";

/** Branch rename, tag management, smart checkout, and commit cherry-pick / revert actions for History. */
export function createHistoryPowerActions(
  state: HistoryState,
  data: HistoryData,
  runOp: (action: () => Promise<void>) => Promise<void>,
) {
  const {
    props, cwd, scope, selectedBranch, opError, busy,
    renameDialog, renameTarget, renameBranchName,
    tagDialog, newTagName, newTagTarget, newTagMessage,
    smartCheckoutTarget,
  } = state;
  const { load } = data;

  function openRenameBranchDialog(name: string) {
    if (props.preview || !props.git.renameBranch) return;
    renameTarget.set(name);
    renameBranchName.set(name);
    opError.set("");
    renameDialog.set(true);
  }

  function renameBranch() {
    const oldName = renameTarget().trim();
    const newName = renameBranchName().trim();
    if (!oldName || !newName) {
      opError.set("Enter a branch name.");
      return;
    }
    if (!props.git.renameBranch) return;
    void runOp(async () => {
      const msg = await props.git.renameBranch!(cwd(), oldName, newName);
      renameDialog.set(false);
      const oldFull = `refs/heads/${oldName}`;
      const newFull = `refs/heads/${newName}`;
      batch(() => {
        if (scope() === oldFull) scope.set(newFull);
        if (selectedBranch() === oldFull) selectedBranch.set(newFull);
      });
      props.notify("success", "Renamed branch", msg);
      await load();
    });
  }

  function openTagDialog(target = "") {
    if (props.preview || !props.git.createTag) return;
    newTagName.set("");
    newTagTarget.set(target);
    newTagMessage.set("");
    opError.set("");
    tagDialog.set(true);
  }

  function createTag() {
    const name = newTagName().trim();
    if (!name) {
      opError.set("Enter a tag name.");
      return;
    }
    if (!props.git.createTag) return;
    const target = newTagTarget().trim() || scope() || "HEAD";
    const message = newTagMessage().trim();
    void runOp(async () => {
      const msg = await props.git.createTag!(cwd(), name, target, message);
      tagDialog.set(false);
      selectedBranch.set(`refs/tags/${name}`);
      props.notify("success", "Created tag", msg);
      await load();
    });
  }

  function deleteTag(name: string) {
    if (props.preview || !props.git.deleteTag) return;
    void runOp(async () => {
      const msg = await props.git.deleteTag!(cwd(), name);
      const full = `refs/tags/${name}`;
      batch(() => {
        if (scope() === full) scope.set("");
        if (selectedBranch() === full) selectedBranch.set(null);
      });
      props.notify("success", "Deleted tag", msg);
      await load();
    });
  }

  function pushTag(name: string) {
    if (props.preview || !props.git.pushTag) return;
    void runOp(async () => {
      const msg = await props.git.pushTag!(cwd(), name);
      props.notify("success", "Pushed tag", msg);
    });
  }

  function cherryPickCommit(oid: string) {
    if (props.preview || !props.git.cherryPick) return;
    void runOp(async () => {
      const msg = await props.git.cherryPick!(cwd(), oid);
      props.notify("success", "Cherry-pick complete", msg);
      await load();
    });
  }

  function revertCommit(oid: string) {
    if (props.preview || !props.git.revertCommit) return;
    void runOp(async () => {
      const msg = await props.git.revertCommit!(cwd(), oid);
      props.notify("success", "Revert complete", msg);
      await load();
    });
  }

  function confirmSmartCheckout() {
    const branchName = smartCheckoutTarget();
    if (!branchName || props.preview || !props.git.smartCheckout || busy()) return;
    busy.set(true);
    opError.set("");
    void props.git.smartCheckout(cwd(), branchName).then(async (msg) => {
      smartCheckoutTarget.set(null);
      props.notify("success", "Smart checkout complete", msg);
      await load();
      props.onMutated?.();
    }).catch((err) => {
      opError.set(errorMessage(err));
    }).finally(() => {
      busy.set(false);
    });
  }

  return {
    openRenameBranchDialog,
    renameBranch,
    openTagDialog,
    createTag,
    deleteTag,
    pushTag,
    cherryPickCommit,
    revertCommit,
    confirmSmartCheckout,
  };
}
