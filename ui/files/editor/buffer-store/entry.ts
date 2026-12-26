import { signal, untracked, type Signal } from "nsh";
import type { EditorDecoration, EditorFoldRange, EditorRef } from "nsh/base";
import { errorMessage } from "../../../shared/format";
import { previewKind } from "../../preview";
import type { ParsedHunk } from "../../git";
import type { FileText } from "../../types";
import { applyLineEnding, detectLineEnding, normalizeToLf, trimTrailingWhitespace, type LineEnding } from "./eol";
import type { BufferEntry, BufferIO, EditorSelectionStats } from "./types";
import type { EditorAutoSave } from "../../../state";

const AUTO_SAVE_DELAY_MS = 1000;

function isToggleablePreview(path: string): boolean {
  return ["markdown", "html", "mermaid"].includes(previewKind(path)) || path.toLowerCase().endsWith(".svg");
}

function isDiskConflictError(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes("changed on disk") || lower.includes("reload it before saving");
}

export function makeBufferEntry(
  initialPath: string,
  io: () => BufferIO,
  notify: (level: "info" | "error", title: string, body: string) => void,
  isDeleted?: (path: string) => boolean,
  initialPreviewMode?: (path: string) => boolean | undefined,
  onPreviewModeChange?: (path: string, enabled: boolean) => void,
  options?: {
    autoSave?: () => EditorAutoSave;
    trimTrailingWhitespace?: () => boolean;
    autoSaveDelayMs?: number;
  },
): BufferEntry {
  let currentPath = initialPath;
  const rawText = signal("");
  const saved = signal("");
  const eol = signal<LineEnding>("\n");
  const savedEol = signal<LineEnding>("\n");
  const dirtySignal = signal(false);
  const diskConflict = signal(false);
  const diskVersion = signal(0);
  const modifiedMs = signal(0);
  const savedBytes = signal(0);
  const loading = signal(false);
  const saving = signal(false);
  const readOnly = signal(true);
  const isOversized = signal(false);
  const fileNote = signal("");
  const previewUrl = signal("");
  const rawPreviewMode = signal(false);
  const lineMarks = signal<EditorDecoration[]>([]);
  const hunks = signal<ParsedHunk[]>([]);
  const activeHunkIndex = signal<number | null>(null);
  const cursor = signal<{ line: number; column: number }>({ line: 1, column: 1 });
  const folds = signal<readonly EditorFoldRange[]>([]);
  const selectionStats = signal<EditorSelectionStats>({ selectionCount: 1, selectedChars: 0, selectedLines: 0 });
  const selectedText = signal("");
  const editor = signal<EditorRef | null>(null);
  const loaded = signal(false);
  let generation = 0;
  let disposed = false;
  let pendingSilentReload = false;
  let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;

  const cancelAutoSave = () => {
    if (autoSaveTimer !== null) {
      clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
    }
  };

  const scheduleAutoSave = () => {
    cancelAutoSave();
    if (disposed || options?.autoSave?.() !== "afterDelay") return;
    if (untracked(readOnly) || untracked(saving) || untracked(diskConflict) || !untracked(dirtySignal)) return;
    const delay = options?.autoSaveDelayMs ?? AUTO_SAVE_DELAY_MS;
    autoSaveTimer = setTimeout(() => {
      autoSaveTimer = null;
      if (disposed || options?.autoSave?.() !== "afterDelay") return;
      if (!untracked(dirtySignal) || untracked(saving) || untracked(diskConflict) || untracked(readOnly)) return;
      void save();
    }, delay);
  };

  const isDirtyState = (value: string, baseline: string, curEol = untracked(eol), baseEol = untracked(savedEol)) =>
    curEol !== baseEol || value.length !== baseline.length || value !== baseline;

  function setUserPreviewMode(next: boolean) {
    if (untracked(rawPreviewMode) === next) return;
    rawPreviewMode.set(next);
    if (isToggleablePreview(currentPath)) onPreviewModeChange?.(currentPath, next);
  }

  const previewMode: Signal<boolean> = Object.assign(() => rawPreviewMode(), {
    set(value: boolean) {
      setUserPreviewMode(value);
    },
    update(fn: (value: boolean) => boolean) {
      setUserPreviewMode(fn(untracked(rawPreviewMode)));
    },
  });

  function syncFromEditor(value: string) {
    if (value === untracked(rawText)) return;
    rawText.set(value);
    const nextDirty = isDirtyState(value, untracked(saved));
    if (untracked(dirtySignal) !== nextDirty) dirtySignal.set(nextDirty);
    if (!nextDirty && untracked(diskConflict)) diskConflict.set(false);
    if (nextDirty) scheduleAutoSave();
    else cancelAutoSave();
  }

  function setLineEnding(next: LineEnding) {
    if (untracked(readOnly) || untracked(eol) === next) return;
    eol.set(next);
    const nextDirty = isDirtyState(untracked(rawText), untracked(saved), next, untracked(savedEol));
    if (untracked(dirtySignal) !== nextDirty) dirtySignal.set(nextDirty);
    if (nextDirty) scheduleAutoSave();
    else cancelAutoSave();
  }

  function setProgrammaticText(value: string) {
    const normalized = normalizeToLf(value);
    const prev = untracked(rawText);
    rawText.set(normalized);
    dirtySignal.set(isDirtyState(normalized, untracked(saved)));
    if (normalized !== prev) untracked(editor)?.setValue(normalized);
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
    const prev = untracked(rawText);
    rawText.set(nextText);
    saved.set(nextSaved);
    dirtySignal.set(isDirtyState(nextText, nextSaved));
    if (nextText !== prev) untracked(editor)?.setValue(nextText);
  }

  function applyFile(file: FileText, skipIfUnchanged = false) {
    const blocked = file.binary || file.truncated || file.lossy;
    const nextEol: LineEnding = blocked ? "\n" : detectLineEnding(file.text);
    const content = blocked ? "" : normalizeToLf(file.text);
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
      && nextEol === untracked(eol)
      && file.modifiedMs === untracked(modifiedMs)
      && file.bytes === untracked(savedBytes)
      && blocked === untracked(readOnly)
      && note === untracked(fileNote)
    ) {
      return;
    }
    eol.set(nextEol);
    savedEol.set(nextEol);
    selectedText.set("");
    setSavedAndText(content, content);
    modifiedMs.set(file.modifiedMs);
    savedBytes.set(file.bytes);
    diskConflict.set(false);
    diskVersion.update((v) => v + 1);
    readOnly.set(blocked);
    isOversized.set(file.truncated && !file.binary && !file.lossy);
    fileNote.set(note);
  }

  async function load(options?: { silent?: boolean; force?: boolean }) {
    const force = options?.force === true;
    const requestedSilent = !force && options?.silent === true;
    if (requestedSilent) {
      if (untracked(saving) || untracked(loading)) {
        pendingSilentReload = true;
        return;
      }
      if (untracked(dirtySignal)) return;
    }
    const silent = requestedSilent && untracked(loaded);
    if (silent && (untracked(dirtySignal) || untracked(saving))) return;
    pendingSilentReload = false;
    loaded.set(true);
    const path = currentPath;
    if (!silent && isDeleted?.(path)) {
      generation++;
      loading.set(false);
      previewUrl.set("");
      rawPreviewMode.set(false);
      diskConflict.set(false);
      setSavedAndText("", "");
      readOnly.set(true);
      isOversized.set(false);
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
        if (!isCurrent() || (!force && silent && untracked(dirtySignal))) return;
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
      if (!isCurrent() || (!force && silent && untracked(dirtySignal))) return;
      applyFile(file, silent);
      if (untracked(readOnly)) {
        rawPreviewMode.set(false);
      } else if (!silent || wasBlocked) {
        rawPreviewMode.set(isToggleablePreview(path) && initialPreviewMode?.(path) === true);
      }
    } catch (error) {
      if (!isCurrent() || (!force && silent && untracked(dirtySignal))) return;
      setSavedAndText("", "");
      readOnly.set(true);
      isOversized.set(false);
      rawPreviewMode.set(false);
      diskConflict.set(false);
      fileNote.set(isDeleted?.(path) ? "This file was deleted." : errorMessage(error, "The file cannot be read."));
    } finally {
      if (isCurrent() && !silent) loading.set(false);
      if (isCurrent() && pendingSilentReload && !untracked(dirtySignal) && !untracked(saving)) {
        pendingSilentReload = false;
        void load({ silent: true });
      }
    }
  }

  function ensureLoaded() {
    if (!untracked(loaded) && !disposed) void load();
  }

  let conflictCheckGen = 0;
  async function checkDiskConflict(): Promise<boolean> {
    if (disposed || !untracked(loaded) || untracked(readOnly) || untracked(saving) || !untracked(dirtySignal)) {
      return false;
    }
    const checkId = ++conflictCheckGen;
    try {
      const fresh = await io().read(currentPath);
      if (disposed || checkId !== conflictCheckGen || untracked(saving) || !untracked(dirtySignal)) return false;
      const changed = fresh.binary
        || fresh.truncated
        || fresh.lossy
        || fresh.modifiedMs !== untracked(modifiedMs)
        || fresh.bytes !== untracked(savedBytes);
      diskConflict.set(changed);
      return changed;
    } catch {
      if (disposed || checkId !== conflictCheckGen || untracked(saving) || !untracked(dirtySignal)) return false;
      diskConflict.set(true);
      return true;
    }
  }

  async function readDiskSnapshot(): Promise<{ text: string | null; error?: string }> {
    try {
      const fresh = await io().read(currentPath);
      if (fresh.binary) return { text: null, error: "The file on disk is binary and cannot be compared as text." };
      if (fresh.truncated) return { text: null, error: "The file on disk exceeds the 2 MiB text limit." };
      if (fresh.lossy) return { text: null, error: "The file on disk is not valid UTF-8." };
      return { text: normalizeToLf(fresh.text) };
    } catch (error) {
      return { text: null, error: errorMessage(error, "Could not read the current file from disk.") };
    }
  }

  async function writeWithMeta(rawSent: string, seenModified: number, seenBytes: number): Promise<boolean> {
    cancelAutoSave();
    const sent = options?.trimTrailingWhitespace?.() ? trimTrailingWhitespace(rawSent) : rawSent;
    const payload = applyLineEnding(sent, untracked(eol));
    saving.set(true);
    try {
      const file = await io().save(currentPath, payload, seenModified, seenBytes);
      if (disposed) return false;
      if (sent !== rawSent && untracked(rawText) === rawSent) {
        rawText.set(sent);
        untracked(editor)?.setValue(sent);
      }
      saved.set(sent);
      savedEol.set(untracked(eol));
      modifiedMs.set(file.modifiedMs);
      savedBytes.set(file.bytes);
      diskConflict.set(false);
      diskVersion.update((v) => v + 1);
      dirtySignal.set(isDirtyState(untracked(rawText), sent));
      return !dirty();
    } catch (error) {
      if (!disposed) {
        const message = errorMessage(error, "The file cannot be saved.");
        if (isDiskConflictError(message)) diskConflict.set(true);
        notify("error", "Could not save file", message);
      }
      return false;
    } finally {
      saving.set(false);
      if (!disposed && pendingSilentReload && !untracked(dirtySignal)) {
        pendingSilentReload = false;
        void load({ silent: true });
      }
    }
  }

  async function save(): Promise<boolean> {
    if (readOnly() || saving() || !dirty()) return !dirty();
    return writeWithMeta(untracked(rawText), untracked(modifiedMs), untracked(savedBytes));
  }

  async function overwriteDisk(): Promise<boolean> {
    if (readOnly() || saving()) return false;
    const sent = untracked(rawText);
    saving.set(true);
    let fresh: FileText;
    try {
      fresh = await io().read(currentPath);
    } catch (error) {
      saving.set(false);
      if (!disposed) {
        notify("error", "Could not overwrite file", errorMessage(error, "The file cannot be read."));
      }
      return false;
    }
    if (disposed) {
      saving.set(false);
      return false;
    }
    if (fresh.binary || fresh.truncated || fresh.lossy) {
      saving.set(false);
      notify("error", "Could not overwrite file", "The file on disk is no longer a valid UTF-8 text file.");
      return false;
    }
    return writeWithMeta(sent, fresh.modifiedMs, fresh.bytes);
  }

  const entry: BufferEntry = {
    get path() { return currentPath; },
    set path(next: string) { currentPath = next; },
    text, saved, eol, dirty, diskConflict, diskVersion, modifiedMs, savedBytes, loading, saving,
    readOnly, isOversized, fileNote, previewUrl, previewMode, lineMarks, hunks, activeHunkIndex, cursor, folds, selectionStats, selectedText, editor,
    setLineEnding,
    syncFromEditor,
    isLoaded: loaded,
    ensureLoaded,
    load,
    checkDiskConflict,
    readDiskSnapshot,
    save,
    overwriteDisk,
    renamePath(nextPath: string) {
      currentPath = nextPath;
    },
    markClean: () => {
      cancelAutoSave();
      eol.set(untracked(savedEol));
      rawText.set(untracked(saved));
      selectedText.set("");
      dirtySignal.set(false);
      diskConflict.set(false);
    },
    dispose: () => { disposed = true; pendingSilentReload = false; cancelAutoSave(); generation++; },
  };

  return entry;
}
