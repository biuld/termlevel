import { View } from "nsh";
import { Action, AppDialog, DialogActions } from "../shared/controls";
import { Type } from "../shared/type";
import type { TransferStore } from "./store";
import { formatBytes } from "./TransfersOverlay";

/** Confirmation dialog for large transfers (>500 files / >200 MiB) and file conflicts. */
export function TransferPromptDialog(props: { store: TransferStore }) {
  const store = props.store;
  const task = () => store.pendingPromptTask();
  const prompt = () => task()?.pendingPrompt ?? null;
  const isConflict = () => prompt()?.kind === "conflict";
  const resolve = (decision: string) => {
    const current = task();
    if (current) store.resolvePrompt(current.id, decision);
  };

  const title = () => {
    const p = prompt();
    if (!p) return undefined;
    if (p.kind === "conflict") {
      return p.conflictCount === 1
        ? "File already exists"
        : `${p.conflictCount} files already exist`;
    }
    return `Transfer ${p.filesCount} files (${formatBytes(p.totalBytes)})?`;
  };

  const description = () => {
    const t = task();
    const p = prompt();
    if (!t || !p) return undefined;
    if (p.kind === "conflict") {
      const unchangedNote = p.unchangedCount > 0
        ? ` ${p.unchangedCount} appear unchanged (same size and modified time).`
        : "";
      return `Choose how to handle existing files in ${t.targetLabel}.${unchangedNote}`;
    }
    return `This ${t.direction} includes ${p.filesCount} files totaling ${formatBytes(p.totalBytes)}. Confirm to continue.`;
  };

  return <AppDialog
    open={!!task() && !!prompt()}
    role="alertdialog"
    label="Transfer confirmation"
    title={title()}
    description={description()}
    frame="w-[440px]"
    dismiss={() => resolve("cancel")}>
    <If when={isConflict() && (prompt()?.samplePaths.length ?? 0) > 0}>
      <View class="mb-3 flex-col gap-0.5 rounded-(--radius-control) border border-border bg-sidebar px-2.5 py-2">
        <Each of={prompt()?.samplePaths ?? []}>{(rel) =>
          <Type role="caption" family="mono" tone="foreground" lines={1} overflow="ellipsis-middle">
            {rel()}
          </Type>
        }</Each>
        <If when={(prompt()?.conflictCount ?? 0) > (prompt()?.samplePaths.length ?? 0)}>
          <Type role="caption" tone="muted-foreground">
            {`…and ${(prompt()?.conflictCount ?? 0) - (prompt()?.samplePaths.length ?? 0)} more`}
          </Type>
        </If>
      </View>
    </If>

    <DialogActions>
      <Action testID="transfer-prompt-cancel" onPress={() => resolve("cancel")}>Cancel</Action>
      <If when={!isConflict()}>
        <Action primary testID="transfer-prompt-confirm" onPress={() => resolve("confirm")}>Continue</Action>
      </If>
      <If when={isConflict()}>
        <Action testID="transfer-prompt-skip" onPress={() => resolve("skip")}>Skip existing</Action>
        <If when={(prompt()?.unchangedCount ?? 0) > 0}>
          <Action testID="transfer-prompt-skip-unchanged" onPress={() => resolve("skip_unchanged")}>Skip unchanged</Action>
        </If>
        <Action testID="transfer-prompt-keep-both" onPress={() => resolve("keep_both")}>Keep both</Action>
        <Action primary testID="transfer-prompt-overwrite" onPress={() => resolve("overwrite")}>Overwrite</Action>
      </If>
    </DialogActions>
  </AppDialog>;
}
