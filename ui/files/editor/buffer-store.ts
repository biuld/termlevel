import { cleanup, computed, effect, signal, untracked, type Signal } from "nsh";
import type { EditorDecoration, EditorRef } from "nsh/base";
import { errorMessage, pathDirname } from "../../shared/format";
import { previewKind } from "../FilePreview";
import type { FileText } from "../types";

export interface BufferIO {
  read(path: string): Promise<FileText>;
  save(path: string, text: string, modifiedMs: number, bytes: number): Promise<FileText>;
  previewUrl?(path: string): Promise<string>;
}

export interface EditorRevealRequest {
  path: string;
  line?: number;
  column?: number;
  nonce: number;
}

export interface BufferEntry {
  path: string;
  text: Signal<string>;
  saved: Signal<string>;
  dirty: () => boolean;
  modifiedMs: Signal<number>;
  savedBytes: Signal<number>;
  loading: Signal<boolean>;
  saving: Signal<boolean>;
  readOnly: Signal<boolean>;
  fileNote: Signal<string>;
  previewUrl: Signal<string>;
  previewMode: Signal<boolean>;
  lineMarks: Signal<EditorDecoration[]>;
  cursor: Signal<{ line: number; column: number }>;
  editor: Signal<EditorRef | null>;
  load(): Promise<void>;
  save(): Promise<boolean>;
  markClean(): void;
  dispose(): void;
}

function makeBufferEntry(
  path: string,
  io: () => BufferIO,
  notify: (level: "info" | "error", title: string, body: string) => void,
  isDeleted?: (path: string) => boolean,
): BufferEntry {
  const text = signal("");
  const saved = signal("");
  const modifiedMs = signal(0);
  const savedBytes = signal(0);
  const loading = signal(false);
  const saving = signal(false);
  const readOnly = signal(true);
  const fileNote = signal("");
  const previewUrl = signal("");
  const previewMode = signal(false);
  const lineMarks = signal<EditorDecoration[]>([]);
  const cursor = signal<{ line: number; column: number }>({ line: 1, column: 1 });
  const editor = signal<EditorRef | null>(null);
  let generation = 0;
  let disposed = false;
  const dirty = () => text() !== saved();

  function applyFile(file: FileText) {
    const blocked = file.binary || file.truncated || file.lossy;
    text.set(blocked ? "" : file.text);
    saved.set(blocked ? "" : file.text);
    modifiedMs.set(file.modifiedMs);
    savedBytes.set(file.bytes);
    readOnly.set(blocked);
    fileNote.set(file.binary
      ? "This file is binary. Open it with the default app."
      : file.truncated
        ? "This file is larger than 512 KiB."
        : file.lossy
          ? "This file is not valid UTF-8."
          : "");
  }

  async function load() {
    if (isDeleted?.(path)) {
      generation++;
      loading.set(false);
      previewUrl.set("");
      previewMode.set(false);
      text.set("");
      saved.set("");
      readOnly.set(true);
      fileNote.set("This file was deleted.");
      return;
    }
    const tokenId = ++generation;
    const isCurrent = () => !disposed && tokenId === generation;
    loading.set(true);
    fileNote.set("");
    previewUrl.set("");
    previewMode.set(false);
    const kind = previewKind(path);
    const adapter = io();
    try {
      if ((kind === "image" || kind === "video" || kind === "audio") && adapter.previewUrl) {
        const url = await adapter.previewUrl(path);
        const svg = kind === "image" && path.toLowerCase().endsWith(".svg")
          ? await adapter.read(path) : null;
        if (!isCurrent()) return;
        if (svg) { applyFile(svg); fileNote.set(""); }
        else { text.set(""); saved.set(""); readOnly.set(true); }
        previewUrl.set(url);
        previewMode.set(true);
        return;
      }
      const file = await adapter.read(path);
      if (!isCurrent()) return;
      applyFile(file);
    } catch (error) {
      if (!isCurrent()) return;
      text.set("");
      saved.set("");
      readOnly.set(true);
      fileNote.set(errorMessage(error, "The file cannot be read."));
    } finally {
      if (isCurrent()) loading.set(false);
    }
  }

  async function save(): Promise<boolean> {
    if (readOnly() || saving() || text() === saved()) return text() === saved();
    saving.set(true);
    try {
      const file = await io().save(path, text(), modifiedMs(), savedBytes());
      if (disposed) return false;
      applyFile(file);
      return text() === saved();
    } catch (error) {
      if (!disposed) {
        notify("error", "Could not save file", errorMessage(error, "The file cannot be saved."));
      }
      return false;
    } finally {
      saving.set(false);
    }
  }

  return {
    path, text, saved, dirty, modifiedMs, savedBytes, loading, saving,
    readOnly, fileNote, previewUrl, previewMode, lineMarks, cursor, editor,
    load,
    save,
    markClean: () => { text.set(saved()); },
    dispose: () => { disposed = true; generation++; },
  };
}

/**
 * Multi-tab file buffer store shared by group Files and StandaloneEditor.
 * Keeps one independent buffer per open tab path so switching tabs never drops
 * edits, while external reloads touch only clean buffers.
 */
export function createBufferStore(input: {
  scopeKey: () => string;
  openTabs: () => readonly string[];
  reveal: () => EditorRevealRequest | null | undefined;
  onRevealed?: () => void;
  io: () => BufferIO;
  notify: (level: "info" | "error", title: string, body: string) => void;
  isDeleted?: (path: string) => boolean;
}) {
  const entries = signal<Map<string, BufferEntry>>(new Map());
  let seenScope = "";
  let consumedReveal = 0;

  cleanup(() => {
    for (const item of untracked(entries).values()) item.dispose();
  });

  effect(() => {
    const scope = input.scopeKey();
    const tabs = input.openTabs();
    untracked(() => {
      const current = entries();
      const scopeChanged = scope !== seenScope;
      seenScope = scope;
      const next = new Map<string, BufferEntry>();
      const wanted = new Set(tabs);
      if (scopeChanged) {
        for (const item of current.values()) item.dispose();
      } else {
        for (const [path, item] of current) {
          if (wanted.has(path)) next.set(path, item);
          else item.dispose();
        }
      }
      const created: BufferEntry[] = [];
      for (const path of tabs) {
        if (!next.has(path)) {
          const item = makeBufferEntry(path, input.io, input.notify, input.isDeleted);
          next.set(path, item);
          created.push(item);
        }
      }
      if (scopeChanged || next.size !== current.size || created.length > 0) {
        entries.set(next);
        for (const item of created) void item.load();
      }
    });
  });

  // One-shot line/column reveal waits until the tab buffer finishes loading
  // and its native Editor mounts.
  effect(() => {
    const request = input.reveal();
    if (!request || request.nonce === consumedReveal) return;
    const item = entries().get(request.path);
    if (!item || item.loading()) return;
    if (item.fileNote() || item.readOnly()) {
      consumedReveal = request.nonce;
      input.onRevealed?.();
      return;
    }
    if (item.previewMode()) {
      item.previewMode.set(false);
      return;
    }
    const ed = item.editor();
    if (!ed) return;
    const lines = item.text().split("\n");
    const line = Math.min(Math.max((request.line ?? 1) - 1, 0), Math.max(lines.length - 1, 0));
    const column = Math.min(Math.max((request.column ?? 1) - 1, 0), lines[line]?.length ?? 0);
    const position = { line, column };
    ed.setSelections([{ anchor: position, head: position }]);
    ed.revealPosition(position, true);
    ed.focus();
    item.cursor.set({ line: line + 1, column: column + 1 });
    consumedReveal = request.nonce;
    input.onRevealed?.();
  });

  const entry = (path: string | null | undefined): BufferEntry | undefined =>
    path ? entries().get(path) : undefined;

  const dirtyPaths = computed(() => {
    const list: string[] = [];
    for (const [path, item] of entries()) {
      if (item.dirty()) list.push(path);
    }
    return list;
  });

  const hasDirty = computed(() => dirtyPaths().length > 0);

  async function save(path: string): Promise<boolean> {
    const item = untracked(entries).get(path);
    return item ? item.save() : true;
  }

  async function saveAll(): Promise<boolean> {
    let ok = true;
    for (const path of untracked(dirtyPaths)) {
      if (!(await save(path))) ok = false;
    }
    return ok && !untracked(hasDirty);
  }

  function discard(path: string) {
    untracked(entries).get(path)?.markClean();
  }

  function discardAll() {
    for (const item of untracked(entries).values()) item.markClean();
  }

  function reload(path: string) {
    const item = untracked(entries).get(path);
    if (item && !item.dirty()) void item.load();
  }

  function invalidateDirectories(directories: readonly string[]) {
    const changed = new Set(directories);
    for (const [path, item] of untracked(entries)) {
      if (changed.has(pathDirname(path)) && !item.dirty()) void item.load();
    }
  }

  function invalidateAll() {
    for (const item of untracked(entries).values()) {
      if (!item.dirty()) void item.load();
    }
  }

  return {
    entries,
    entry,
    dirtyPaths,
    hasDirty,
    isDirty: (path: string) => !!entries().get(path)?.dirty(),
    save,
    saveAll,
    discard,
    discardAll,
    reload,
    invalidateDirectories,
    invalidateAll,
  };
}

export type BufferStore = ReturnType<typeof createBufferStore>;
