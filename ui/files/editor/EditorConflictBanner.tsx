import { token, View } from "nsh";
import { Action, AppDialog, DialogActions, IconButton } from "../../shared/controls";
import { pathBasename } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";

/** Inline banner displayed when saving a dirty buffer fails because the file changed on disk. */
export function EditorConflictBanner(props: {
  saving: boolean;
  onCompare?: () => void;
  onReload: () => void;
  onOverwrite: () => void;
  onDismiss: () => void;
}) {
  return <View testID="editor-disk-conflict-banner"
    class="shrink-0 flex-row items-center gap-2 border-b border-border bg-notification-warning/10 px-3 py-1.5">
    <Icon name="alert" size={14} color={token("notification-warning")} />
    <Type role="caption" tone="foreground" class="min-w-0 flex-1" lines={1} overflow="ellipsis">
      This file changed on disk since it was opened.
    </Type>
    <If when={!!props.onCompare}>
      <Action testID="editor-conflict-compare" disabled={props.saving} onPress={props.onCompare!}>
        Compare with disk
      </Action>
    </If>
    <Action testID="editor-conflict-reload" disabled={props.saving} onPress={props.onReload}>
      Reload from disk
    </Action>
    <Action testID="editor-conflict-overwrite" primary disabled={props.saving} onPress={props.onOverwrite}>
      Overwrite disk
    </Action>
    <IconButton icon="close" label="Dismiss conflict notice" testID="editor-conflict-dismiss"
      onPress={props.onDismiss} />
  </View>;
}

/** Confirmation dialog before discarding unsaved edits via Reload from disk. */
export function ReloadDirtyDialog(props: {
  path: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const name = () => props.path ? pathBasename(props.path, props.path) : "";
  return <AppDialog open={props.path !== null} label="Reload from disk" role="alertdialog" frame="w-[400px]"
    title={`Reload ${name()} from disk?`}
    description="Unsaved edits in this tab will be discarded."
    dismiss={props.onCancel}>
    <DialogActions>
      <Action onPress={props.onCancel}>Cancel</Action>
      <Action destructive testID="editor-reload-confirm" onPress={props.onConfirm}>Reload</Action>
    </DialogActions>
  </AppDialog>;
}
