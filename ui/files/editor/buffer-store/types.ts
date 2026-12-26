import type { Signal } from "nsh";
import type { EditorDecoration, EditorFoldRange, EditorRef } from "nsh/base";
import type { ParsedHunk } from "../../git";
import type { FileRangeText, FileText } from "../../types";
import type { LineEnding } from "./eol";

export interface BufferIO {
  read(path: string): Promise<FileText>;
  save(path: string, text: string, modifiedMs: number, bytes: number): Promise<FileText>;
  readRange?(path: string, offset: number, maxBytes?: number): Promise<FileRangeText>;
  previewUrl?(path: string): Promise<string>;
}

export interface EditorRevealRequest {
  path: string;
  line?: number;
  column?: number;
  nonce: number;
}

export interface EditorSelectionStats {
  selectionCount: number;
  selectedChars: number;
  selectedLines: number;
}

export interface BufferEntry {
  path: string;
  text: Signal<string>;
  saved: Signal<string>;
  eol: Signal<LineEnding>;
  dirty: () => boolean;
  diskConflict: Signal<boolean>;
  diskVersion: Signal<number>;
  modifiedMs: Signal<number>;
  savedBytes: Signal<number>;
  loading: Signal<boolean>;
  saving: Signal<boolean>;
  readOnly: Signal<boolean>;
  isOversized: Signal<boolean>;
  fileNote: Signal<string>;
  previewUrl: Signal<string>;
  previewMode: Signal<boolean>;
  lineMarks: Signal<EditorDecoration[]>;
  hunks: Signal<ParsedHunk[]>;
  activeHunkIndex: Signal<number | null>;
  cursor: Signal<{ line: number; column: number }>;
  folds: Signal<readonly EditorFoldRange[]>;
  selectionStats: Signal<EditorSelectionStats>;
  selectedText: Signal<string>;
  editor: Signal<EditorRef | null>;
  setLineEnding(next: LineEnding): void;
  syncFromEditor(value: string): void;
  isLoaded(): boolean;
  ensureLoaded(): void;
  load(options?: { silent?: boolean; force?: boolean }): Promise<void>;
  checkDiskConflict(): Promise<boolean>;
  readDiskSnapshot(): Promise<{ text: string | null; error?: string }>;
  save(): Promise<boolean>;
  overwriteDisk(): Promise<boolean>;
  renamePath(nextPath: string): void;
  markClean(): void;
  dispose(): void;
}
