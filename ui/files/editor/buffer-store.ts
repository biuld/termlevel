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
  diskVersion: Signal<number>;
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
  syncFromEditor(value: string): void;
  isLoaded(): boolean;
  ensureLoaded(): void;
  load(options?: { silent?: boolean }): Promise<void>;
  save(): Promise<boolean>;
  markClean(): void;
  dispose(): void;
}

function isToggleablePreview(path: string): boolean {
  return ["markdown", "html", "mermaid"].includes(previewKind(path)) || path.toLowerCase().endsWith(".svg");
}

function clampLineColumn(text: string, rawLine?: number, rawColumn?: number): { line: number; column: number } {
  const targetLine = Math.max((rawLine ?? 1) - 1, 0);
  let line = 0;
  let lineStart = 0;
  let idx = 0;
  while (line < targetLine) {
    const nl = text.indexOf("\n", idx);
    if (nl < 0) break;
    line++;
    lineStart = nl + 1;
    idx = lineStart;
  }
  const nl = text.indexOf("\n", lineStart);
  const lineLen = (nl < 0 ? text.length : nl) - lineStart;
  const column = Math.min(Math.max((rawColumn ?? 1) - 1, 0), lineLen);
  return { line, column };
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function makeBufferEntry(
  path: string,
  io: () => BufferIO,
  notify: (level: "info" | "error", title: string, body: string) => void,
  isDeleted?: (path: string) => boolean,
  initialPreviewMode?: (path: string) => boolean | undefined,
  onPreviewModeChange?: (path: string, enabled: boolean) => void,
): BufferEntry {
  const rawText = signal("");
  const saved = signal("");
  const dirtySignal = signal(false);
  const diskVersion = signal(0);
  const modifiedMs = signal(0);
  const savedBytes = signal(0);
  const loading = signal(false);
  const saving = signal(false);
  const readOnly = signal(true);
  const fileNote = signal("");
  const previewUrl = signal("");
  const rawPreviewMode = signal(false);
  const lineMarks = signal<EditorDecoration[]>([]);
  const cursor = signal<{ line: number; column: number }>({ line: 1, column: 1 });
  const editor = signal<EditorRef | null>(null);
  const loaded = signal(false);
  let generation = 0;
  let disposed = false;

  const isDirtyText = (value: string, baseline: string) =>
    value.length !== baseline.length || value !== baseline;

  function setUserPreviewMode(next: boolean) {
    if (untracked(rawPreviewMode) === next) return;
    rawPreviewMode.set(next);
    if (isToggleablePreview(path)) onPreviewModeChange?.(path, next);
  }

  const previewMode: Signal<boolean> = Object.assign(() => rawPreviewMode(), {
    set(value: boolean) {
      setUserPreviewMode(value);
    },
    update(fn: (value: boolean) => boolean) {
      setUserPreviewMode(fn(untracked(rawPreviewMode)));
    },
  });

  // Keep dirty in a plain signal (not a computed created inside an effect scope)
  // so it survives openTabs effect re-runs and short-circuits on repeated edits.
  // Programmatic writes (`text.set` / `markClean`) push into a mounted
  // uncontrolled Editor, while user typing uses `syncFromEditor` to avoid a
  // full-buffer JS -> Rust round-trip on every keystroke.
  function syncFromEditor(value: string) {
    rawText.set(value);
    dirtySignal.set(isDirtyText(value, untracked(saved)));
  }

  function setProgrammaticText(value: string) {
    rawText.set(value);
    dirtySignal.set(isDirtyText(value, untracked(saved)));
    untracked(editor)?.setValue(value);
  }

  const text: Signal<string> = Object.assign(() => rawText(), {
    set(value: string) {
      setProgrammaticText(value);
    },
    update(fn: (value: string) => string) {
      setProgrammaticText(fn(untracked(rawText)));
    },
  });
  const dirty = () => dirtySignal();

  function setSavedAndText(nextText: string, nextSaved: string) {
    rawText.set(nextText);
    saved.set(nextSaved);
    dirtySignal.set(isDirtyText(nextText, nextSaved));
    untracked(editor)?.setValue(nextText);
  }

  function applyFile(file: FileText, skipIfUnchanged = false) {
    const blocked = file.binary || file.truncated || file.lossy;
    const content = blocked ? "" : file.text;
    const note = file.binary
      ? "This file is binary. Open it with the default app."
      : file.truncated
        ? "This file is larger than 2 MiB."
        : file.lossy
          ? "This file is not valid UTF-8."
          : "";
    if (
      skipIfUnchanged
      && !untracked(dirtySignal)
      && content === untracked(saved)
      && file.modifiedMs === untracked(modifiedMs)
      && file.bytes === untracked(savedBytes)
      && blocked === untracked(readOnly)
      && note === untracked(fileNote)
    ) {
      return;
    }
    setSavedAndText(content, content);
    modifiedMs.set(file.modifiedMs);
    savedBytes.set(file.bytes);
    diskVersion.update((v) => v + 1);
    readOnly.set(blocked);
    fileNote.set(note);
  }

  async function load(options?: { silent?: boolean }) {
    const silent = options?.silent === true && untracked(loaded) && !untracked(loading);
    if (silent && untracked(dirtySignal)) return;
    loaded.set(true);
    if (isDeleted?.(path)) {
      generation++;
      loading.set(false);
      previewUrl.set("");
      rawPreviewMode.set(false);
      setSavedAndText("", "");
      readOnly.set(true);
      fileNote.set("This file was deleted.");
      return;
    }
    const tokenId = ++generation;
    const isCurrent = () => !disposed && tokenId === generation;
    const wasBlocked = untracked(readOnly);
    if (!silent) {
      loading.set(true);
      fileNote.set("");
      previewUrl.set("");
      rawPreviewMode.set(false);
    }
    const kind = previewKind(path);
    const adapter = io();
    try {
      if ((kind === "image" || kind === "video" || kind === "audio") && adapter.previewUrl) {
        const isSvg = kind === "image" && path.toLowerCase().endsWith(".svg");
        const [url, svg] = isSvg
          ? await Promise.all([adapter.previewUrl(path), adapter.read(path)])
          : [await adapter.previewUrl(path), null];
        if (!isCurrent() || (silent && untracked(dirtySignal))) return;
        if (svg) {
          applyFile(svg, silent);
          fileNote.set("");
          previewUrl.set(url);
          if (!silent || wasBlocked) {
            rawPreviewMode.set(untracked(readOnly) ? true : (initialPreviewMode?.(path) ?? true));
          } else if (untracked(readOnly)) {
            rawPreviewMode.set(true);
          }
        } else {
          if (!silent) { setSavedAndText("", ""); readOnly.set(true); }
          fileNote.set("");
          previewUrl.set(url);
          rawPreviewMode.set(true);
        }
        return;
      }
      const file = await adapter.read(path);
      if (!isCurrent() || (silent && untracked(dirtySignal))) return;
      applyFile(file, silent);
      if (untracked(readOnly)) {
        rawPreviewMode.set(false);
      } else if (!silent || wasBlocked) {
        rawPreviewMode.set(isToggleablePreview(path) && initialPreviewMode?.(path) === true);
      }
    } catch (error) {
      if (!isCurrent() || (silent && untracked(dirtySignal))) return;
      setSavedAndText("", "");
      readOnly.set(true);
      rawPreviewMode.set(false);
      fileNote.set(errorMessage(error, "The file cannot be read."));
    } finally {
      if (isCurrent() && !silent) loading.set(false);
    }
  }

  function ensureLoaded() {
    if (!untracked(loaded) && !disposed) void load();
  }

  async function save(): Promise<boolean> {
    if (readOnly() || saving() || !dirty()) return !dirty();
    const sent = untracked(rawText);
    const seenModified = untracked(modifiedMs);
    const seenBytes = untracked(savedBytes);
    saving.set(true);
    try {
      const file = await io().save(path, sent, seenModified, seenBytes);
      if (disposed) return false;
      // Preserve any edits typed while the save I/O was in flight instead of
      // overwriting `rawText` with the older saved snapshot.
      saved.set(sent);
      modifiedMs.set(file.modifiedMs);
      savedBytes.set(file.bytes);
      diskVersion.update((v) => v + 1);
      dirtySignal.set(isDirtyText(untracked(rawText), sent));
      return !dirty();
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
    path, text, saved, dirty, diskVersion, modifiedMs, savedBytes, loading, saving,
    readOnly, fileNote, previewUrl, previewMode, lineMarks, cursor, editor,
    syncFromEditor,
    isLoaded: loaded,
    ensureLoaded,
    load,
    save,
    // Discard only resets JS buffer state (always immediately followed by tab
    // or view close) so we do not trigger a native Editor setValue right before unmount.
    markClean: () => {
      rawText.set(untracked(saved));
      dirtySignal.set(false);
    },
    dispose: () => { disposed = true; generation++; },
  };
}

/**
 * Multi-tab file buffer store shared by group Files and StandaloneEditor.
 * Keeps one independent buffer per open tab path so switching tabs never drops
 * edits, while external reloads touch only clean buffers. Inactive tabs load
 * lazily when `activePath` is provided so workspace restore does not flood I/O.
 */
export function createBufferStore(input: {
  scopeKey: () => string;
  openTabs: () => readonly string[];
  activePath?: () => string | null;
  reveal: () => EditorRevealRequest | null | undefined;
  onRevealed?: () => void;
  io: () => BufferIO;
  notify: (level: "info" | "error", title: string, body: string) => void;
  isDeleted?: (path: string) => boolean;
  initialPreviewMode?: (path: string) => boolean | undefined;
  onPreviewModeChange?: (path: string, enabled: boolean) => void;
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
          const item = makeBufferEntry(
            path,
            input.io,
            input.notify,
            input.isDeleted,
            input.initialPreviewMode,
            input.onPreviewModeChange,
          );
          next.set(path, item);
          created.push(item);
        }
      }
      if (scopeChanged || next.size !== current.size || created.length > 0) {
        entries.set(next);
        if (!input.activePath) {
          for (const item of created) item.ensureLoaded();
        } else {
          const active = input.activePath();
          const revealPath = input.reveal()?.path;
          for (const item of created) {
            if (item.path === active || item.path === revealPath) item.ensureLoaded();
          }
        }
      }
    });
  });

  // Lazily load the active tab (and any reveal target) on first activation.
  effect(() => {
    const active = input.activePath?.();
    const revealPath = input.reveal()?.path;
    const map = entries();
    untracked(() => {
      if (active) map.get(active)?.ensureLoaded();
      if (revealPath) map.get(revealPath)?.ensureLoaded();
    });
  });

  // One-shot line/column reveal waits until the tab buffer finishes loading
  // and its native Editor mounts.
  effect(() => {
    const request = input.reveal();
    if (!request || request.nonce === consumedReveal) return;
    const item = entries().get(request.path);
    if (!item) return;
    if (!item.isLoaded()) {
      untracked(() => item.ensureLoaded());
      return;
    }
    if (item.loading()) return;
    if (item.fileNote() || item.readOnly()) {
      consumedReveal = request.nonce;
      input.onRevealed?.();
      return;
    }
    if (item.previewMode()) {
      if (request.line == null && request.column == null) {
        consumedReveal = request.nonce;
        input.onRevealed?.();
        return;
      }
      item.previewMode.set(false);
      return;
    }
    const ed = item.editor();
    if (!ed) return;
    const position = clampLineColumn(untracked(() => item.text()), request.line, request.column);
    ed.setSelections([{ anchor: position, head: position }]);
    ed.revealPosition(position, true);
    ed.focus();
    item.cursor.set({ line: position.line + 1, column: position.column + 1 });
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
  }, { equals: sameStringArray });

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
    if (item && !item.dirty()) void item.load({ silent: true });
  }

  function invalidatePaths(paths: readonly string[]) {
    const map = untracked(entries);
    for (const path of paths) {
      const item = map.get(path);
      if (item && item.isLoaded() && !item.dirty()) void item.load({ silent: true });
    }
  }

  function invalidateDirectories(directories: readonly string[]) {
    const changed = new Set(directories);
    for (const [path, item] of untracked(entries)) {
      if (item.isLoaded() && changed.has(pathDirname(path)) && !item.dirty()) void item.load({ silent: true });
    }
  }

  function invalidateAll() {
    for (const item of untracked(entries).values()) {
      if (item.isLoaded() && !item.dirty()) void item.load({ silent: true });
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
    invalidatePaths,
    invalidateDirectories,
    invalidateAll,
    resolvePreviewUrl: (path: string) => input.io().previewUrl?.(path),
  };
}

export type BufferStore = ReturnType<typeof createBufferStore>;
