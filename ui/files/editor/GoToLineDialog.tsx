import { signal, untracked } from "nsh";
import { Input } from "nsh/base";
import { Action, AppDialog, DialogActions } from "../../shared/controls";
import { Type } from "../../shared/type";
import type { BufferEntry } from "./buffer-store";

/** Moves the active source editor caret to a 1-based `line` and optional `column`. */
export function jumpEditorToLine(entry: BufferEntry | undefined, line: number, column?: number): boolean {
  if (!entry) return false;
  const ed = untracked(entry.editor);
  if (!ed) return false;
  const zeroLine = Math.max(0, line - 1);
  if (column === undefined) {
    ed.goToLine(zeroLine);
    ed.focus();
    entry.cursor.set({ line: zeroLine + 1, column: 1 });
    return true;
  }
  const pos = { line: zeroLine, column: Math.max(0, column - 1) };
  ed.setSelections([{ anchor: pos, head: pos }]);
  ed.revealPosition(pos, true);
  ed.focus();
  entry.cursor.set({ line: zeroLine + 1, column: pos.column + 1 });
  return true;
}

export function parseLineColumnInput(raw: string): { line: number; column?: number } | null {
  const match = /^\s*(\d+)(?:\s*[: ,]\s*(\d+))?\s*$/.exec(raw);
  if (!match) return null;
  const line = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(line) || line < 1) return null;
  if (match[2] !== undefined) {
    const column = Number.parseInt(match[2], 10);
    if (!Number.isSafeInteger(column) || column < 1) return null;
    return { line, column };
  }
  return { line };
}

/** Modal prompt to jump the active source editor to a 1-based `line` or `line:column`. */
export function GoToLineDialog(props: {
  open: () => boolean;
  onClose: () => void;
  onJump: (line: number, column?: number) => void;
}) {
  const value = signal("");
  const error = signal("");

  const dismiss = () => {
    value.set("");
    error.set("");
    props.onClose();
  };

  const submit = () => {
    const parsed = parseLineColumnInput(value());
    if (!parsed) {
      error.set("Enter a line number, e.g. 42 or 42:10.");
      return;
    }
    value.set("");
    error.set("");
    props.onJump(parsed.line, parsed.column);
    props.onClose();
  };

  return <AppDialog open={props.open()} label="Go to line" title="Go to line" frame="w-[340px]" dismiss={dismiss}>
    <Input testID="editor-goto-line-input" value={value()}
      onChange={({ value: next }) => { value.set(next); if (error()) error.set(""); }}
      onSubmit={submit}
      placeholder="Line or line:column (e.g. 42 or 42:10)"
      accessibilityLabel="Line number"
      autoFocus
      class="h-(--height-input) rounded-(--radius-control) border border-sidebar-border bg-sidebar px-3 text-(length:--text-body)" />
    <If when={!!error()}><Type role="caption" tone="destructive">{error()}</Type></If>
    <DialogActions>
      <Action onPress={dismiss}>Cancel</Action>
      <Action primary testID="editor-goto-line-confirm" onPress={submit}>Go</Action>
    </DialogActions>
  </AppDialog>;
}
