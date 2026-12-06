import { signal, type Signal } from "nsh";
import { Input } from "nsh/base";
import { Action, AppDialog, DialogActions } from "../../shared/controls";
import { errorMessage, pathDirname } from "../../shared/format";
import { Type } from "../../shared/type";
import type { FilesTransport } from "../types";

export type FileOpKind = "new-file" | "new-folder" | "rename" | "duplicate" | "delete";

export function suggestDuplicateName(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  if (dot > 0 && dot < fileName.length - 1) {
    return `${fileName.slice(0, dot)} copy${fileName.slice(dot)}`;
  }
  return `${fileName} copy`;
}

export interface FileOpRequest {
  kind: FileOpKind;
  /** Target entry path (or parent directory for new-file / new-folder). */
  target: string;
  isDir: boolean;
}

/**
 * Coordinates modal dialogs for root-confined file operations (New file,
 * New folder, Rename, and remote-host Delete) inside `FilesPanel`.
 */
export function createFileOpController(input: {
  root: () => string;
  transport: () => FilesTransport | undefined;
  onCreatedFile: (path: string, parent: string) => void;
  onCreatedDir: (parent: string) => void;
  onRenamed: (from: string, to: string) => void;
  onDeleted: (path: string) => void;
}) {
  const active: Signal<FileOpRequest | null> = signal(null);
  const value = signal("");
  const error = signal("");
  const busy = signal(false);

  function open(req: FileOpRequest) {
    active.set(req);
    error.set("");
    busy.set(false);
    if (req.kind === "rename" || req.kind === "duplicate") {
      const cut = req.target.lastIndexOf("/");
      const base = cut >= 0 ? req.target.slice(cut + 1) : req.target;
      value.set(req.kind === "duplicate" ? suggestDuplicateName(base) : base);
    } else {
      value.set("");
    }
  }

  function close() {
    if (busy()) return;
    active.set(null);
    error.set("");
  }

  async function submit() {
    const req = active();
    const transport = input.transport();
    if (!req || !transport || busy()) return;
    const root = input.root();
    error.set("");
    busy.set(true);
    try {
      if (req.kind === "new-file") {
        const name = value().trim();
        if (!name) { error.set("Enter a file name."); return; }
        const rel = req.target ? `${req.target}/${name}` : name;
        if (!transport.createFile) throw new Error("Creating files is unavailable.");
        await transport.createFile(root, rel, "");
        active.set(null);
        input.onCreatedFile(rel, req.target);
      } else if (req.kind === "new-folder") {
        const name = value().trim();
        if (!name) { error.set("Enter a folder name."); return; }
        const rel = req.target ? `${req.target}/${name}` : name;
        if (!transport.createDir) throw new Error("Creating folders is unavailable.");
        await transport.createDir(root, rel);
        active.set(null);
        input.onCreatedDir(req.target);
      } else if (req.kind === "rename") {
        const name = value().trim();
        if (!name) { error.set("Enter a new name."); return; }
        const parent = pathDirname(req.target);
        const dest = parent ? `${parent}/${name}` : name;
        if (!transport.rename) throw new Error("Renaming is unavailable.");
        const next = await transport.rename(root, req.target, dest);
        active.set(null);
        input.onRenamed(req.target, next);
      } else if (req.kind === "duplicate") {
        const name = value().trim();
        if (!name) { error.set("Enter a file name."); return; }
        const parent = pathDirname(req.target);
        const dest = parent ? `${parent}/${name}` : name;
        if (!transport.createFile) throw new Error("Duplicating files is unavailable.");
        const source = await transport.read(root, req.target);
        if (source.binary || source.truncated || source.lossy) {
          throw new Error("Only UTF-8 text files up to 2 MiB can be duplicated here.");
        }
        await transport.createFile(root, dest, source.text);
        active.set(null);
        input.onCreatedFile(dest, parent);
      } else if (req.kind === "delete") {
        if (!transport.deleteEntry) throw new Error("Deleting is unavailable.");
        await transport.deleteEntry(root, req.target, req.isDir);
        active.set(null);
        input.onDeleted(req.target);
      }
    } catch (failure) {
      error.set(errorMessage(failure, "The file operation failed."));
    } finally {
      busy.set(false);
    }
  }

  return { active, value, error, busy, open, close, submit };
}

export function TrashConfirmDialog(props: {
  open: boolean;
  path: string | null;
  dirtyCount: number;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const description = () => {
    const path = props.path ?? "";
    if (props.dirtyCount <= 0) return path;
    const note = props.dirtyCount === 1
      ? "Unsaved edits in 1 open file will be discarded."
      : `Unsaved edits in ${props.dirtyCount} open files will be discarded.`;
    return path ? `${path}\n${note}` : note;
  };
  return <AppDialog open={props.open} label="Move to Trash" role="alertdialog" frame="w-[380px]"
    title="Move this to the Trash?" description={description()} dismiss={props.onCancel}>
    <DialogActions>
      <Action onPress={props.onCancel}>Cancel</Action>
      <Action testID="files-trash" destructive onPress={props.onConfirm}>Move to Trash</Action>
    </DialogActions>
  </AppDialog>;
}

export function FileOpDialogs(props: {
  ctrl: ReturnType<typeof createFileOpController>;
  dirtyCountFor?: (target: string) => number;
}) {
  const { active, value, error, busy, close, submit } = props.ctrl;
  const req = () => active();
  const deleteDescription = () => {
    const target = req()?.target ?? "";
    const dirty = target ? (props.dirtyCountFor?.(target) ?? 0) : 0;
    if (dirty <= 0) return target;
    const suffix = dirty === 1 ? "Unsaved edits in 1 open file will be discarded." : `Unsaved edits in ${dirty} open files will be discarded.`;
    return target ? `${target}\n${suffix}` : suffix;
  };
  const isPrompt = () => {
    const k = req()?.kind;
    return k === "new-file" || k === "new-folder" || k === "rename" || k === "duplicate";
  };
  const title = () => {
    switch (req()?.kind) {
      case "new-file": return "New file";
      case "new-folder": return "New folder";
      case "rename": return "Rename";
      case "duplicate": return "Duplicate file";
      default: return "";
    }
  };
  const placeholder = () => {
    switch (req()?.kind) {
      case "new-file": return "File name";
      case "new-folder": return "Folder name";
      case "duplicate": return "Copy name";
      default: return "New name";
    }
  };
  const confirmLabel = () => {
    if (busy()) return "Working…";
    switch (req()?.kind) {
      case "new-file": return "Create file";
      case "new-folder": return "Create folder";
      case "duplicate": return "Duplicate";
      default: return "Rename";
    }
  };

  return <>
    <AppDialog open={isPrompt()} label={title()} title={title()} frame="w-[380px]" dismiss={close}>
      <If when={!!req()?.target && req()?.kind !== "rename" && req()?.kind !== "duplicate"}>
        <Type role="caption">{`Inside ${req()!.target}`}</Type>
      </If>
      <Input testID="files-op-input" value={value()}
        onChange={({ value: next }) => value.set(next)}
        onSubmit={() => { void submit(); }}
        placeholder={placeholder()} accessibilityLabel={placeholder()} autoFocus
        class="h-(--height-input) rounded-(--radius-control) border border-sidebar-border bg-sidebar px-3 text-(length:--text-body)" />
      <If when={!!error()}><Type role="caption" tone="destructive">{error()}</Type></If>
      <DialogActions>
        <Action onPress={close}>Cancel</Action>
        <Action primary testID="files-op-confirm" onPress={() => { void submit(); }}>{confirmLabel()}</Action>
      </DialogActions>
    </AppDialog>

    <AppDialog open={req()?.kind === "delete"} label="Delete entry" role="alertdialog" frame="w-[380px]"
      title={req()?.isDir ? "Delete this folder permanently?" : "Delete this file permanently?"}
      description={deleteDescription()} dismiss={close}>
      <If when={!!error()}><Type role="caption" tone="destructive">{error()}</Type></If>
      <DialogActions>
        <Action onPress={close}>Cancel</Action>
        <Action destructive testID="files-delete-confirm" onPress={() => { void submit(); }}>
          {busy() ? "Deleting…" : "Delete"}
        </Action>
      </DialogActions>
    </AppDialog>
  </>;
}
