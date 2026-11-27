import { Action, AppDialog, DialogActions } from "../../shared/controls";
import { pathBasename } from "../../shared/format";

export type PendingEditorLeave =
  | { kind: "close-tab"; path: string }
  | { kind: "hide" }
  | { kind: "close" }
  | { kind: "switch" }
  | { kind: "quit" };

/** Shared unsaved-changes confirmation dialog for single-tab and multi-tab leaves. */
export function LeaveDialog(props: {
  open: () => boolean;
  pending: () => PendingEditorLeave | null;
  dirtyCount: () => number;
  testPrefix: "files" | "standalone";
  onKeepEditing: () => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  const title = () => {
    const req = props.pending();
    if (req?.kind === "quit") return "Quit with unsaved changes?";
    if (req?.kind === "close-tab") return `Save changes to ${pathBasename(req.path, req.path)}?`;
    return "Discard unsaved changes?";
  };

  const description = () => {
    const req = props.pending();
    const count = props.dirtyCount();
    if (req?.kind === "close-tab") {
      return "This file has edits that are not saved.";
    }
    if (req?.kind === "quit") {
      return count > 1
        ? `${count} files have edits that are not saved. Quitting closes the window and discards them unless you save.`
        : "This file has edits that are not saved. Quitting closes the window and discards them unless you save.";
    }
    return count > 1
      ? `${count} files have edits that are not saved.`
      : "This file has edits that are not saved.";
  };

  const multiple = () => props.pending()?.kind !== "close-tab" && props.dirtyCount() > 1;

  return <AppDialog open={props.open()} label="Discard unsaved changes" role="alertdialog" frame="w-[420px]"
    title={title()} description={description()} dismiss={props.onKeepEditing}>
    <DialogActions>
      <Action onPress={props.onKeepEditing}>Keep editing</Action>
      <Action testID={`${props.testPrefix}-discard`} onPress={props.onDiscard}>
        {multiple() ? "Discard all" : "Discard"}
      </Action>
      <Action primary testID={`${props.testPrefix}-save-leave`} onPress={props.onSave}>
        {multiple() ? "Save all" : "Save"}
      </Action>
    </DialogActions>
  </AppDialog>;
}
