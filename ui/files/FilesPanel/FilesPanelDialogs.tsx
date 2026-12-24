import type { JSX, Signal } from "nsh";
import { pathBasename } from "../../shared/format";
import type { BufferEntry, BufferStore, PendingEditorLeave } from "../editor";
import { GoToLineDialog, jumpEditorToLine, LeaveDialog } from "../editor";
import { CommitPopover, type CommitPopoverState } from "../git";
import { DefinitionPickerDialog, SymbolOutlinePanel, type createEditorNavigation } from "../navigation";
import type { PendingAnchorTracker } from "../preview";
import { FileOpDialogs, TrashConfirmDialog, type createFileOpController } from "./FileOpDialogs";

/** Modal dialogs and floating navigation panels owned by `FilesPanel`. */
export function FilesPanelDialogs(props: {
  buffers: BufferStore;
  activeEntry: () => BufferEntry | undefined;
  activeFilePath: () => string | null;
  pendingAnchors?: PendingAnchorTracker;
  guard: {
    confirmDiscard: Signal<boolean>;
    pending: Signal<PendingEditorLeave | null>;
    keepEditing: () => void;
    discardAndContinue: () => void;
    saveAndContinue: () => Promise<void>;
  };
  confirmTrash: Signal<boolean>;
  trashPath: Signal<string | null>;
  onConfirmTrash: () => void;
  fileOps: ReturnType<typeof createFileOpController>;
  goToLineOpen: Signal<boolean>;
  nav: ReturnType<typeof createEditorNavigation>;
  commitPopover?: () => CommitPopoverState | null;
  onDismissCommitPopover?: () => void;
  extraDialogs?: () => JSX.Element | null;
}) {
  return <>
    <LeaveDialog open={props.guard.confirmDiscard} pending={props.guard.pending}
      dirtyCount={() => props.buffers.dirtyPaths().length} testPrefix="files"
      onKeepEditing={props.guard.keepEditing} onDiscard={props.guard.discardAndContinue}
      onSave={() => { void props.guard.saveAndContinue(); }} />
    <TrashConfirmDialog open={props.confirmTrash()} path={props.trashPath()}
      dirtyCount={props.trashPath() ? props.buffers.matchingDirtyPaths(props.trashPath()!).length : 0}
      onCancel={() => props.confirmTrash.set(false)} onConfirm={props.onConfirmTrash} />
    <FileOpDialogs ctrl={props.fileOps} dirtyCountFor={(target) => props.buffers.matchingDirtyPaths(target).length} />
    <GoToLineDialog open={props.goToLineOpen} onClose={() => props.goToLineOpen.set(false)}
      onJump={(line, column) => {
        const entry = props.activeEntry();
        if (entry) props.nav.jumpWithHistory({ path: entry.path, line, column: column ?? 1 });
        else jumpEditorToLine(entry, line, column);
      }} />
    <SymbolOutlinePanel
      open={props.nav.outlineOpen}
      fileName={() => props.activeFilePath() ? pathBasename(props.activeFilePath()!, props.activeFilePath()!) : ""}
      currentLine={() => props.activeEntry()?.cursor().line ?? 0}
      symbols={props.nav.activeSymbols}
      loading={props.nav.activeSymbolsLoading}
      onSelect={(sym, anchor) => {
        const path = props.activeFilePath();
        const entry = props.activeEntry();
        if (!path) return;
        if (anchor && entry?.previewMode() && props.pendingAnchors) {
          props.pendingAnchors.set(path, anchor);
          return;
        }
        props.nav.jumpWithHistory({ path, line: sym.line, column: 1 });
      }}
      onClose={props.nav.closeOutline} />
    <DefinitionPickerDialog
      word={props.nav.pickerWord}
      candidates={props.nav.pickerCandidates}
      onSelect={(cand) => {
        props.nav.jumpWithHistory({ path: cand.path, line: cand.line, column: cand.column });
      }}
      onClose={props.nav.closePicker} />
    <If when={!!props.commitPopover && !!props.onDismissCommitPopover}>
      <CommitPopover popover={props.commitPopover!} onDismiss={props.onDismissCommitPopover!} />
    </If>
    {props.extraDialogs?.()}
  </>;
}
